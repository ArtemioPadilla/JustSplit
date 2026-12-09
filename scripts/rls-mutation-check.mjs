#!/usr/bin/env node
// Plan B2b acceptance: the RLS suite must go RED when any single policy or any
// guard_<table> trigger is dropped. For each one this script drops it, runs
// the behavioural test files for that table (never the catalog coverage guard,
// which would catch every drop trivially), restores it, and reports.
//
// Plan B2d adds the mutations the membership lifecycle introduced: each
// membership helper function is replaced by `select false`, each ON DELETE
// SET NULL foreign key is dropped, and the lookup-attempts table has RLS
// disabled / is granted to `authenticated`. The B2d review adds clause-level
// mutations: the event_id check of settlements_insert, and both halves of the
// "leaving a group/event" guard (the check itself, and the pg_trigger_depth()
// cascade exemption). A mutation is killed when ANY of its files goes red.
//
// F10a (ADR 0032) adds the invite-only gate: the app_invites policies and
// triggers (auto-discovered below), the quota trigger, the four closed owner
// tables, and clause-level mutations of the Before User Created hook body (the
// gate itself), claim_app_invite and preview_app_invite.
//
// Local stack only (DATABASE_URL defaults to `supabase start`). Usage:
//   npm run test:rls:mutation
import { execFileSync, spawnSync } from 'node:child_process';

const DB = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
if (!/@(127\.0\.0\.1|localhost):/.test(DB)) {
  console.error(`refusing to mutate a non-local database: ${DB}`);
  process.exit(2);
}

const dir = 'src/tests/rls/';
const FILES = {
  expense_groups: [
    `${dir}expense-groups.test.ts`,
    `${dir}fk-lifecycle.test.ts`,
    `${dir}member-roles.test.ts`,
    `${dir}admin-labels.test.ts`,
  ],
  expenses: [`${dir}expenses.test.ts`, `${dir}visibility.test.ts`, `${dir}membership-edit.test.ts`],
  settlements: [
    `${dir}settlements.test.ts`,
    `${dir}settlements-event-counterparty.test.ts`,
    `${dir}visibility.test.ts`,
  ],
  events: [`${dir}events.test.ts`, `${dir}membership-edit.test.ts`, `${dir}fk-lifecycle.test.ts`],
  friendships: [`${dir}friendships.test.ts`],
  profiles: [`${dir}profiles.test.ts`, `${dir}db-integrity.test.ts`],
  objects: [`${dir}storage.test.ts`, `${dir}visibility.test.ts`],
  profile_lookup_attempts: [`${dir}lookup-rate-limit.test.ts`],
  ungroup: [`${dir}ungroup-guard.test.ts`, `${dir}fk-lifecycle.test.ts`],
  // F10a: the invite-only gate.
  app_invites: [
    `${dir}invites.test.ts`,
    `${dir}invite-hook.test.ts`,
    `${dir}group-invite-links.test.ts`,
  ],
  invite_hook: [`${dir}invite-hook.test.ts`],
  invite_functions: [`${dir}invite-claim-preview.test.ts`],
  // F10b: what an inviter sees of their own invitations.
  invite_views: [`${dir}invite-owner-views.test.ts`],
  // F2a: group invite links on app_invites (ADR 0023).
  group_links: [`${dir}group-invite-links.test.ts`],
};

const psql = (sql) =>
  execFileSync('psql', [DB, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  });
/** Runs a query and returns its rows as objects (one json_agg round trip). */
const rows = (sql) => JSON.parse(psql(`select coalesce(json_agg(r), '[]') from (${sql}) r`).trim());
const q = (id) => `"${id.replaceAll('"', '""')}"`;

const policies = rows(`
  select schemaname as schema, tablename as table, policyname as name, permissive, cmd,
         array_to_string(roles, ',') as roles, qual as using, with_check as check
    from pg_policies
   where schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects' and policyname like 'receipts_%')
   order by 1, 2, 3`).map(({ schema, table, name, permissive, cmd, roles, using, check }) => {
  const target = `${q(schema)}.${q(table)}`;
  return {
    label: `policy ${schema}.${table}.${name}`,
    table,
    drop: `drop policy ${q(name)} on ${target}`,
    restore:
      `create policy ${q(name)} on ${target} as ${permissive} for ${cmd} to ${roles}` +
      (using ? ` using (${using})` : '') +
      (check ? ` with check (${check})` : ''),
  };
});

const triggers = rows(`
  select c.relname as table, t.tgname as name, p.proname as fn, pg_get_triggerdef(t.oid) as def
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
   where c.relnamespace = 'public'::regnamespace and t.tgname like 'guard_%' and not t.tgisinternal
   order by 1`).map(({ table, name, def }) => {
  return {
    label: `trigger ${table}.${name}`,
    table,
    drop: `drop trigger ${q(name)} on public.${q(table)}`,
    // The original definition: guard_profiles fires on insert too, which a hand-written `before update` lost.
    restore: def,
  };
});

// B2d: the membership helpers. Each is replaced by `select false` (same
// signature and attributes, restored from pg_get_functiondef afterwards), so a
// policy that stops honouring group/event membership goes red.
const HELPERS = [
  'is_group_member(text)',
  'is_event_member(text)',
  'can_see_shared_row(text[], text, text)',
  'can_see_expense(text)',
];
const helperMutations = HELPERS.map((signature) => {
  const original = psql(`select pg_get_functiondef('public.${signature}'::regprocedure)`).trim();
  const neutered = original.replace(
    /AS \$function\$[\s\S]*\$function\$/,
    'AS $function$ select false $function$',
  );
  const table = signature.startsWith('can_see_expense') ? 'objects' : 'expenses';
  return {
    label: `function public.${signature} -> select false`,
    table,
    // The helper is shared by expenses, settlements and storage policies.
    files: [...FILES.expenses, ...FILES.settlements, ...FILES.objects],
    drop: neutered,
    restore: original,
  };
});

// B2d: the ON DELETE SET NULL foreign keys (migration B).
const fkMutations = rows(`
  select c.conrelid::regclass::text as table, c.conname as name, pg_get_constraintdef(c.oid) as def
    from pg_constraint c
   where c.contype = 'f' and c.connamespace = 'public'::regnamespace and c.confdeltype = 'n'
   order by 1, 2`).map(({ table, name, def }) => ({
  label: `foreign key ${table}.${name}`,
  table: 'expense_groups',
  files: [`${dir}fk-lifecycle.test.ts`],
  drop: `alter table public.${q(table)} drop constraint ${q(name)}`,
  restore: `alter table public.${q(table)} add constraint ${q(name)} ${def}`,
}));

// B19b (migration 016): the members[].role check. Dropped outright, and with its
// helper neutered so the constraint is still there but accepts everything.
// F10a (#93): a 1-use invitation can never admit two people, whatever the hook does.
const usesConstraint = rows(`
  select conname as name, pg_get_constraintdef(oid) as def
    from pg_constraint
   where conrelid = 'public.app_invites'::regclass and conname = 'app_invites_uses_within_max'`)[0];
if (!usesConstraint)
  throw new Error('app_invites_uses_within_max is missing: apply migration 019 first');
const usesMutations = [
  {
    label: `constraint app_invites.${usesConstraint.name} dropped`,
    table: 'app_invites',
    files: [`${dir}invite-hook.test.ts`],
    drop: `alter table public.app_invites drop constraint ${q(usesConstraint.name)}`,
    restore: `alter table public.app_invites add constraint ${q(usesConstraint.name)} ${usesConstraint.def}`,
  },
];

const roleConstraint = rows(`
  select conname as name, pg_get_constraintdef(oid) as def
    from pg_constraint
   where conrelid = 'public.expense_groups'::regclass and contype = 'c' and conname = 'expense_groups_member_roles_valid'`)[0];
if (!roleConstraint)
  throw new Error('expense_groups_member_roles_valid is missing: apply migration 016 first');
const roleHelper = psql(
  `select pg_get_functiondef('public.group_members_roles_valid(jsonb)'::regprocedure)`,
).trim();
const roleMutations = [
  {
    label: `constraint expense_groups.${roleConstraint.name} dropped`,
    table: 'expense_groups',
    files: [`${dir}member-roles.test.ts`],
    drop: `alter table public.expense_groups drop constraint ${q(roleConstraint.name)}`,
    restore: `alter table public.expense_groups add constraint ${q(roleConstraint.name)} ${roleConstraint.def}`,
  },
  {
    label: 'function public.group_members_roles_valid(jsonb) -> select true',
    table: 'expense_groups',
    files: [`${dir}member-roles.test.ts`],
    drop: roleHelper.replace(
      /AS \$function\$[\s\S]*\$function\$/,
      'AS $function$ select true $function$',
    ),
    restore: roleHelper,
  },
];

// B19c (migration 017): the stored admin/owner labels must agree with admin_ids. Dropped
// outright, and with its helper neutered so the constraint is still there but accepts everything.
const labelConstraint = rows(`
  select conname as name, pg_get_constraintdef(oid) as def
    from pg_constraint
   where conrelid = 'public.expense_groups'::regclass and contype = 'c' and conname = 'expense_groups_admin_labels_consistent'`)[0];
if (!labelConstraint)
  throw new Error('expense_groups_admin_labels_consistent is missing: apply migration 017 first');
const labelHelper = psql(
  `select pg_get_functiondef('public.group_admin_labels_consistent(jsonb, text[])'::regprocedure)`,
).trim();
const labelMutations = [
  {
    label: `constraint expense_groups.${labelConstraint.name} dropped`,
    table: 'expense_groups',
    files: [`${dir}admin-labels.test.ts`],
    drop: `alter table public.expense_groups drop constraint ${q(labelConstraint.name)}`,
    restore: `alter table public.expense_groups add constraint ${q(labelConstraint.name)} ${labelConstraint.def}`,
  },
  {
    label: 'function public.group_admin_labels_consistent(jsonb, text[]) -> select true',
    table: 'expense_groups',
    files: [`${dir}admin-labels.test.ts`],
    drop: labelHelper.replace(
      /AS \$function\$[\s\S]*\$function\$/,
      'AS $function$ select true $function$',
    ),
    restore: labelHelper,
  },
];

// B2d: the lookup-attempts table must stay closed to clients.
const attemptsMutations = [
  {
    label: 'table profile_lookup_attempts row level security disabled',
    table: 'profile_lookup_attempts',
    drop: 'alter table public.profile_lookup_attempts disable row level security',
    restore: 'alter table public.profile_lookup_attempts enable row level security',
  },
  {
    label: 'table profile_lookup_attempts granted to authenticated',
    table: 'profile_lookup_attempts',
    drop: 'grant select, insert, delete on table public.profile_lookup_attempts to authenticated',
    restore: 'revoke all on table public.profile_lookup_attempts from authenticated',
  },
];

// F10a: the four invite owner tables must stay closed to clients, and app_invites to anon.
const inviteClosed = [
  'app_invite_redemptions',
  'signup_allowlist',
  'invite_quotas',
  'invite_preview_attempts',
];
const inviteTableMutations = [
  ...inviteClosed.flatMap((table) => [
    {
      label: `table ${table} row level security disabled`,
      table: 'app_invites',
      drop: `alter table public.${table} disable row level security`,
      restore: `alter table public.${table} enable row level security`,
    },
    {
      label: `table ${table} granted to authenticated`,
      table: 'app_invites',
      drop: `grant select, insert, update, delete on table public.${table} to authenticated`,
      restore: `revoke all on table public.${table} from authenticated`,
    },
  ]),
  {
    label: 'table app_invites row level security disabled',
    table: 'app_invites',
    drop: 'alter table public.app_invites disable row level security',
    restore: 'alter table public.app_invites enable row level security',
  },
  {
    label: 'table app_invites granted to anon',
    table: 'app_invites',
    drop: 'grant select, insert, update on table public.app_invites to anon',
    restore: 'revoke all on table public.app_invites from anon',
  },
  {
    label: 'table app_invites: delete granted to authenticated',
    table: 'app_invites',
    drop: 'grant delete on table public.app_invites to authenticated',
    restore: 'revoke delete on table public.app_invites from authenticated',
  },
  {
    label: 'trigger app_invites.app_invites_quota dropped',
    table: 'app_invites',
    drop: 'drop trigger app_invites_quota on public.app_invites',
    restore:
      'create trigger app_invites_quota before insert on public.app_invites for each row execute function public.app_invites_quota()',
  },
  {
    label: 'hook function executable by authenticated',
    table: 'invite_hook',
    drop: 'grant execute on function public.hook_before_user_created(jsonb) to authenticated',
    restore: 'revoke execute on function public.hook_before_user_created(jsonb) from authenticated',
  },
];

// F10a: clause-level mutations of the gate (a function body is stored verbatim,
// so a snippet of the source is found in pg_get_functiondef). Each snippet must
// still exist, or the mutation (and so this script) fails loudly.
function bodyMutations(signature, table, edits) {
  const original = psql(`select pg_get_functiondef('public.${signature}'::regprocedure)`).trim();
  return edits.map(([what, snippet, replacement]) => {
    if (!original.includes(snippet))
      throw new Error(`${signature} has no \`${snippet}\` to mutate (${what})`);
    return {
      label: `function public.${signature}: ${what}`,
      table,
      drop: original.replace(snippet, replacement),
      restore: original,
    };
  });
}
const inviteBodyMutations = [
  ...bodyMutations('hook_before_user_created(jsonb)', 'invite_hook', [
    [
      'allowlist ignored',
      'exists (select 1 from public.signup_allowlist a where a.email = v_email)',
      'false',
    ],
    [
      'everyone allowlisted',
      'exists (select 1 from public.signup_allowlist a where a.email = v_email)',
      'true',
    ],
    ['revoked codes accepted', 'v_invite.revoked_at is not null', 'false'],
    ['expired codes accepted', 'now() >= v_invite.expires_at', 'false'],
    [
      'locked address ignored',
      '(v_invite.locked_email is not null and v_invite.locked_email <> v_email)',
      'false',
    ],
    ['spent codes accepted', 'v_invite.uses >= v_invite.max_uses', 'false'],
    ['code never consumed', 'set uses = uses + 1', 'set uses = uses'],
    // No "drop the `for update`" mutant: two sign-ups cannot be raced deterministically through
    // GoTrue, so that mutant survives by chance, and since the app_invites_uses_within_max CHECK
    // (#93) over-admission is impossible with or without the lock (the loser fails instead of
    // getting the clean 403). The safety property is the CHECK, mutated below in usesMutations.
    [
      'redemption not recorded',
      'insert into public.app_invite_redemptions (invite_id, email) values (v_invite.id, v_email);',
      'null;',
    ],
    ['unknown code accepted', 'if not found\n', 'if false\n'],
  ]),
  ...bodyMutations('claim_app_invite()', 'invite_functions', [
    ['unconfirmed address accepted', 'u.email_confirmed_at is not null', 'true'],
    ['redemption never bound to the user', 'set user_id = caller', 'set user_id = null'],
    ['no friendship created', "'accepted', r.created_by::text)", "'rejected', r.created_by::text)"],
    // B21s: the spent code is removed from the caller's metadata, and nobody else's.
    ['spent code left in metadata', "u.raw_user_meta_data - 'invite_code'", 'u.raw_user_meta_data'],
    ['every user scrubbed', 'where u.id = caller\n', 'where true\n'],
  ]),
  // F2a (ADR 0023): group invite links. No mutants for the guard exception's role/admin_ids/other-column
  // checks: a client cannot reach that branch (RLS hides the row from a non-member, and PostgREST cannot set
  // the flag), and invite_add_member writes a fixed plain-member entry, so they are defence in depth only.
  ...bodyMutations('guard_expense_groups()', 'group_links', [
    [
      'invitation flag admits anyone',
      "new.member_ids = old.member_ids || actor\n       and not (actor = any (old.member_ids))\n       and jsonb_typeof(new.members) = 'array'\n       and new.members = old.members || jsonb_build_array(new.members -> -1)\n       and new.members -> -1 ->> 'userId' = actor",
      'true',
    ],
  ]),
  {
    label: 'function public.is_group_admin(text) -> select false',
    table: 'group_links',
    drop: psql(`select pg_get_functiondef('public.is_group_admin(text)'::regprocedure)`)
      .trim()
      .replace(/AS \$function\$[\s\S]*\$function\$/, 'AS $function$ select false $function$'),
    restore: psql(`select pg_get_functiondef('public.is_group_admin(text)'::regprocedure)`).trim(),
  },
  ...bodyMutations('guard_app_invites()', 'group_links', [
    ['a join spends nothing', 'if new.uses = old.uses + 1', 'if new.uses = old.uses'],
  ]),
  ...bodyMutations('invite_add_member(text, uuid, uuid)', 'group_links', [
    ['group size unchecked', '>= max_members then', '>= max_members + 1000 then'],
    ['joiner made admin', "'role',        'member'", "'role',        'admin'"],
  ]),
  ...bodyMutations('join_group_with_invite(text)', 'group_links', [
    ['rate limit removed', '>= join_limit then', '>= join_limit + 1000 then'],
    [
      'failures not recorded',
      'insert into public.group_join_attempts (user_id) values (caller);',
      'null;',
    ],
    ['revoked links accepted', 'when v_invite.revoked_at is not null then', 'when false then'],
    ['expired links accepted', 'when now() >= v_invite.expires_at then', 'when false then'],
    ['used-up links accepted', 'when v_invite.uses >= v_invite.max_uses then', 'when false then'],
    ['use never spent', 'set uses = i.uses + 1', 'set uses = i.uses'],
  ]),
  ...bodyMutations('claim_app_invite()', 'group_links', [
    [
      'a group link befriends instead of joining',
      'if r.group_id is not null then',
      'if false then',
    ],
  ]),
  ...bodyMutations('preview_app_invite(text)', 'group_links', [
    ['group not named', "'group_name', v_gname,", "'group_name', null,"],
  ]),
  ...bodyMutations('my_invites()', 'group_links', [
    ['group joiners not listed', 'else red.user_id::text = any (g.member_ids)', 'else false'],
  ]),
  ...bodyMutations('my_invites()', 'invite_views', [
    ['other people invitations listed', 'where i.created_by = (select auth.uid())', 'where true'],
    [
      'an ex-friend still named (friendship not required)',
      'and f.users @> array[(select auth.uid())::text, red.user_id::text]',
      'and true',
    ],
  ]),
  ...bodyMutations('my_invite_quota()', 'invite_views', [
    ['left can go negative', 'greatest(0,', '(0 +'],
  ]),
  ...bodyMutations('preview_app_invite(text)', 'invite_functions', [
    ['rate limit removed', 'v_recent >= preview_limit', 'false'],
    [
      'failures not recorded',
      'insert into public.invite_preview_attempts (hash_prefix) values (left(v_hash, 8));',
      'null;',
    ],
    [
      'revoked reported as ok',
      "when v_invite.revoked_at is not null then 'revoked'",
      "when false then 'revoked'",
    ],
  ]),
];

// B2d review: clause-level mutations (the whole policy/trigger still exists).
const settlementInsert = rows(
  `select with_check as check from pg_policies where policyname = 'settlements_insert'`,
)[0].check;
const EVENT_CLAUSE = '((event_id IS NULL) OR is_event_member(event_id))';
if (!settlementInsert.includes(EVENT_CLAUSE))
  throw new Error('settlements_insert has no event_id clause to mutate');
const clauseMutations = [
  {
    label: 'policy settlements_insert without its event_id membership clause',
    table: 'settlements',
    files: FILES.settlements,
    drop: `alter policy settlements_insert on public.settlements with check (${settlementInsert.replace(EVENT_CLAUSE, 'true')})`,
    restore: `alter policy settlements_insert on public.settlements with check (${settlementInsert})`,
  },
];
// B14a (migration 015): the event branch of settlements_insert, removed and widened.
const EVENT_BRANCH_START = '((group_id IS NULL) AND (event_id IS NOT NULL) AND ';
const branchStart = settlementInsert.indexOf(EVENT_BRANCH_START);
if (branchStart < 0)
  throw new Error('settlements_insert has no event branch to mutate (migration 015)');
let depth = 0;
let branchEnd = branchStart;
for (; branchEnd < settlementInsert.length; branchEnd += 1) {
  if (settlementInsert[branchEnd] === '(') depth += 1;
  else if (settlementInsert[branchEnd] === ')' && (depth -= 1) === 0) break;
}
const EVENT_MEMBER_CHECK = 'm.uid = ANY (ev.member_ids)';
if (!settlementInsert.includes(EVENT_MEMBER_CHECK))
  throw new Error('settlements_insert event branch has no co-member check to mutate');
clauseMutations.push(
  {
    label: 'policy settlements_insert without its event co-member branch',
    table: 'settlements',
    files: FILES.settlements,
    drop: `alter policy settlements_insert on public.settlements with check (${settlementInsert.slice(0, branchStart)}false${settlementInsert.slice(branchEnd + 1)})`,
    restore: `alter policy settlements_insert on public.settlements with check (${settlementInsert})`,
  },
  {
    label:
      'policy settlements_insert event branch accepting a counterparty who is not in the event',
    table: 'settlements',
    files: FILES.settlements,
    drop: `alter policy settlements_insert on public.settlements with check (${settlementInsert.replace(EVENT_MEMBER_CHECK, 'true')})`,
    restore: `alter policy settlements_insert on public.settlements with check (${settlementInsert})`,
  },
);
for (const fn of ['guard_expenses', 'guard_events']) {
  const original = psql(`select pg_get_functiondef('public.${fn}'::regproc)`).trim();
  if (!original.includes('pg_trigger_depth() <= 1'))
    throw new Error(`${fn} has no pg_trigger_depth() check to mutate`);
  for (const [what, replacement] of [
    ['leave check removed', 'false'],
    ['cascade exemption removed (the check also runs for ON DELETE SET NULL)', 'true'],
  ]) {
    clauseMutations.push({
      label: `function ${fn}: ${what}`,
      table: 'ungroup',
      files: FILES.ungroup,
      drop: original.replaceAll('pg_trigger_depth() <= 1', replacement),
      restore: original,
    });
  }
}

const runFile = (file) =>
  spawnSync('npx', ['vitest', 'run', '--config', 'vitest.rls.config.ts', file], {
    stdio: 'ignore',
    env: process.env,
  }).status;
const filesOf = (m) => m.files ?? FILES[m.table];

// Baseline: every file must be green unmutated, otherwise a "killed" result
// could just be a broken setup (missing keys, stack down).
for (const file of new Set(Object.values(FILES).flat())) {
  if (runFile(file) !== 0) {
    console.error(`baseline failed: ${file} is red without any mutation; fix the setup first.`);
    process.exit(2);
  }
}
console.log('baseline green for every table file.');

const results = [];
for (const m of [
  ...policies,
  ...triggers,
  ...helperMutations,
  ...fkMutations,
  ...attemptsMutations,
  ...inviteTableMutations,
  ...inviteBodyMutations,
  ...roleMutations,
  ...usesMutations,
  ...labelMutations,
  ...clauseMutations,
]) {
  const files = filesOf(m);
  if (!files) {
    results.push({ ...m, outcome: 'NO TEST FILE' });
    continue;
  }
  psql(m.drop);
  let killed = false;
  try {
    // Stops at the first red file: one is enough to kill the mutation.
    killed = files.some((file) => runFile(file) !== 0);
  } finally {
    psql(m.restore);
  }
  results.push({ ...m, outcome: killed ? 'killed' : 'SURVIVED' });
  console.log(`${killed ? '✓ killed  ' : '✗ SURVIVED'}  ${m.label}`);
}

const survived = results.filter((r) => r.outcome !== 'killed');
console.log(`\n${results.length - survived.length}/${results.length} mutations killed.`);
if (survived.length) {
  console.log('Not caught by the suite:');
  for (const r of survived) console.log(`  - ${r.label} (${r.outcome})`);
  process.exit(1);
}
