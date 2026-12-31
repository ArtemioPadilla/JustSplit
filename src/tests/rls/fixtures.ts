import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createClient, type PostgrestError, type SupabaseClient } from '@supabase/supabase-js';
import { expect } from 'vitest';

/**
 * Plan B2b fixtures. Runs ONLY against `supabase start` (never a hosted
 * project). The service-role key is used here for setup/teardown alone; every
 * actor client signs in with a real password session, so each request carries
 * a real JWT and RLS applies.
 *
 * No key is committed: they come from SUPABASE_URL / SUPABASE_ANON_KEY /
 * SUPABASE_SERVICE_ROLE_KEY (or the `supabase status` names API_URL /
 * ANON_KEY / SERVICE_ROLE_KEY), and otherwise from `supabase status -o json`
 * run in the repository root. DATABASE_URL overrides the catalog connection.
 */
function stackStatus(): Record<string, string> {
  const env = process.env;
  if (
    (env.SUPABASE_ANON_KEY ?? env.ANON_KEY) &&
    (env.SUPABASE_SERVICE_ROLE_KEY ?? env.SERVICE_ROLE_KEY)
  )
    return {};
  try {
    return JSON.parse(
      execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8' }),
    ) as Record<string, string>;
  } catch (cause) {
    throw new Error(
      'RLS suite: no local Supabase keys. Run `npm run db:start && npm run db:migrate`, ' +
        'or export SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY.',
      { cause },
    );
  }
}

const status = stackStatus();
const pick = (...names: string[]) =>
  names.map((n) => process.env[n] ?? status[n]).find(Boolean) ?? '';

export const LOCAL = {
  url: pick('SUPABASE_URL', 'API_URL') || 'http://127.0.0.1:54321',
  anonKey: pick('SUPABASE_ANON_KEY', 'ANON_KEY'),
  serviceKey: pick('SUPABASE_SERVICE_ROLE_KEY', 'SERVICE_ROLE_KEY'),
  dbUrl:
    pick('DATABASE_URL', 'DB_URL') || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
};

if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(LOCAL.url)) {
  throw new Error(`RLS fixtures refuse to run against a non-local Supabase (${LOCAL.url}).`);
}

const noSession = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
};

/** Service-role client: bypasses RLS. Setup, teardown and ground truth only. */
export const admin: SupabaseClient = createClient(LOCAL.url, LOCAL.serviceKey, noSession);

/** A client with no session (the `anon` role). */
export const anon = (): SupabaseClient => createClient(LOCAL.url, LOCAL.anonKey, noSession);

export interface Actor {
  id: string;
  email: string;
  name: string;
  db: SupabaseClient;
}

const PASSWORD = 'rls-suite-password';
const created: string[] = [];

export async function createActor(
  label: string,
  opts: { confirmed?: boolean } = {},
): Promise<Actor> {
  const email = `${label.toLowerCase()}-${randomUUID().slice(0, 8)}@rls.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: opts.confirmed ?? true,
    user_metadata: { name: label },
  });
  if (error || !data.user) throw error ?? new Error('createUser returned no user');
  const id = data.user.id;
  created.push(id);

  const { error: pErr } = await admin.from('profiles').insert({ id, name: label, email });
  if (pErr) throw pErr;

  const db = createClient(LOCAL.url, LOCAL.anonKey, noSession);
  if (opts.confirmed ?? true) {
    const { error: sErr } = await db.auth.signInWithPassword({ email, password: PASSWORD });
    if (sErr) throw sErr;
  }
  return { id, email, name: label, db };
}

/** An accepted friendship written with the service role (setup, not under test). */
export async function befriend(a: Actor, b: Actor): Promise<string> {
  const id = randomUUID();
  const { error } = await admin
    .from('friendships')
    .insert({ id, users: [a.id, b.id], status: 'accepted', requested_by: a.id });
  if (error) throw error;
  return id;
}

/**
 * The standard cast: A (member), B (non-member stranger), C (A's accepted
 * friend). Call from beforeAll; `cleanup` from afterAll.
 */
export async function cast() {
  const A = await createActor('A');
  const B = await createActor('B');
  const C = await createActor('C');
  await befriend(A, C);
  return { A, B, C, anon: anon(), cleanup };
}

export async function cleanup(): Promise<void> {
  // F10a: owner invitations (created_by null) and allowlist rows do not cascade from a user.
  const invites = ownerInvites.splice(0);
  if (invites.length > 0) await admin.from('app_invites').delete().in('id', invites);
  const mails = allowlisted.splice(0);
  if (mails.length > 0) await admin.from('signup_allowlist').delete().in('email', mails);
  const ids = created.splice(0);
  if (ids.length === 0) return;
  const overlap = `{${ids.join(',')}}`;
  for (const table of ['expenses', 'settlements', 'events', 'expense_groups']) {
    await admin.from(table).delete().filter('member_ids', 'ov', overlap);
  }
  await admin.from('friendships').delete().filter('users', 'ov', overlap);
  for (const id of ids) await admin.auth.admin.deleteUser(id);
}

// ── F10a: invite-only beta (spec F10 §4, ADR 0032) ─────────────────────────
//
// `auth.admin.createUser` does NOT go through the Before User Created hook
// (observed, ADR 0032), so `createActor` needs no allowlisting. Everything
// below drives the hook through the real GoTrue `signUp` endpoint.

const ownerInvites: string[] = [];
const allowlisted: string[] = [];
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Mirrors `public.normalize_invite_code`: upper case, no spaces or dashes, O -> 0, I and L -> 1. */
export const normalizeInviteCode = (raw: string): string =>
  raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

/** What the client stores: sha256 hex of the normalised code. */
export const hashInviteCode = (raw: string): string =>
  createHash('sha256').update(normalizeInviteCode(raw)).digest('hex');

/** 80 random bits as 16 Crockford base32 characters, shown as XXXX-XXXX-XXXX-XXXX. */
export function newInviteCode(): string {
  const bits = [...randomBytes(10)].map((b) => b.toString(2).padStart(8, '0')).join('');
  let out = '';
  for (let i = 0; i < 80; i += 5) out += CROCKFORD[parseInt(bits.slice(i, i + 5), 2)];
  return out.replace(/(.{4})(?=.)/g, '$1-');
}

export interface Invite {
  id: string;
  code: string;
}

/**
 * Creates an invitation. With an actor it goes through that actor's own session
 * (RLS and the quota trigger apply); with `null` it is an owner invitation
 * written with the service role (created_by null). `over` is merged into the row.
 */
export async function makeInvite(
  creator: Actor | null,
  over: Record<string, unknown> = {},
): Promise<Invite> {
  const code = newInviteCode();
  const id = randomUUID();
  const row = {
    id,
    code_hash: hashInviteCode(code),
    created_by: creator?.id ?? null,
    ...over,
  };
  const { error } = await (creator ? creator.db : admin).from('app_invites').insert(row);
  if (error) throw error;
  if (!creator) ownerInvites.push(id);
  return { id, code };
}

/** Lets one e-mail through the gate (service role; the owner does this in the SQL editor). */
export async function allowlist(email: string): Promise<void> {
  const { error } = await admin.from('signup_allowlist').insert({ email: email.toLowerCase() });
  if (error) throw error;
  allowlisted.push(email.toLowerCase());
}

export const inviteEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@rls.test`;

/** The real public sign-up call (anon key, GoTrue, the Before User Created hook). */
export async function signUpWith(email: string, code?: string) {
  const res = await anon().auth.signUp({
    email,
    password: PASSWORD,
    options: {
      data: code === undefined ? { name: 'Newbie' } : { name: 'Newbie', invite_code: code },
    },
  });
  if (res.data.user) created.push(res.data.user.id);
  return res;
}

/** Confirms an e-mail (what the Mailpit link does) and returns a signed-in client. */
export async function confirmAndSignIn(userId: string, email: string): Promise<SupabaseClient> {
  const { error } = await admin.auth.admin.updateUserById(userId, { email_confirm: true });
  if (error) throw error;
  const db = createClient(LOCAL.url, LOCAL.anonKey, noSession);
  const { error: sErr } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (sErr) throw sErr;
  return db;
}

/** How many auth users exist for this e-mail (a rejected sign-up must leave none). */
export function authUsersWith(email: string): number {
  return Number(
    sql(`select count(*) from auth.users where lower(email) = '${email.toLowerCase()}'`)[0],
  );
}

/** The SchemaMap tables (spec D10); `profiles` and `schema_migrations` are not in the map. */
export const SCHEMA_MAP_TABLES = [
  'expense_groups',
  'expenses',
  'settlements',
  'events',
  'friendships',
];

export const uuid = () => randomUUID();
export const today = () => new Date().toISOString().slice(0, 10);

// ── Row builders (row shape = snake_case columns, what the adapter writes) ──

/** A row as the adapter writes it: snake_case columns keyed by name. */
export type Row = { id: string } & Record<string, unknown>;

export function groupRow(
  creator: Actor,
  members: Actor[],
  over: Record<string, unknown> = {},
): Row {
  const all = [creator, ...members.filter((m) => m.id !== creator.id)];
  return {
    id: uuid(),
    name: 'Group',
    currency: 'MXN',
    members: all.map((m) => ({
      userId: m.id,
      displayName: m.name,
      role: m.id === creator.id ? 'admin' : 'member',
      joinedAt: new Date().toISOString(),
    })),
    member_ids: all.map((m) => m.id),
    admin_ids: [creator.id],
    created_by: creator.id,
    ...over,
  };
}

/** A members[] list that agrees with member_ids (migration 018): `actors[0]` is the admin, the rest plain members. */
export function membersFor(...actors: Actor[]): unknown[] {
  return actors.map((m, i) => ({
    userId: m.id,
    displayName: m.name,
    role: i === 0 ? 'admin' : 'member',
    joinedAt: new Date().toISOString(),
  }));
}

export function expenseRow(
  creator: Actor,
  members: Actor[],
  over: Record<string, unknown> = {},
): Row {
  const ids = [creator, ...members.filter((m) => m.id !== creator.id)].map((m) => m.id);
  return {
    id: uuid(),
    group_id: null,
    description: 'Tacos',
    amount: 100,
    currency: 'MXN',
    paid_by: creator.id,
    split_type: 'equal',
    splits: ids.map((userId) => ({ userId, amount: +(100 / ids.length).toFixed(2) })),
    date: today(),
    member_ids: ids,
    created_by: creator.id,
    ...over,
  };
}

export function settlementRow(
  creator: Actor,
  from: Actor,
  to: Actor,
  over: Record<string, unknown> = {},
): Row {
  return {
    id: uuid(),
    group_id: null,
    from_user_id: from.id,
    to_user_id: to.id,
    amount: 50,
    currency: 'MXN',
    date: today(),
    member_ids: [from.id, to.id],
    created_by: creator.id,
    ...over,
  };
}

export function eventRow(
  creator: Actor,
  members: Actor[],
  over: Record<string, unknown> = {},
): Row {
  const ids = [creator, ...members.filter((m) => m.id !== creator.id)].map((m) => m.id);
  return {
    id: uuid(),
    name: 'Viaje',
    kind: 'trip',
    member_ids: ids,
    created_by: creator.id,
    ...over,
  };
}

// ── Ground truth + assertions ───────────────────────────────────────────────

/** Inserts with the service role (setup of rows that exist before the test). */
export async function seed(
  table: string,
  row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await admin.from(table).insert(row).select().single();
  if (error) throw error;
  return data as Record<string, unknown>;
}

export async function truth(table: string, id: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await admin.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data as Record<string, unknown> | null;
}

type Result = { data: unknown; error: PostgrestError | null };

/** The write was accepted. */
export function allowed(res: Result): void {
  expect(res.error, JSON.stringify(res.error)).toBeNull();
}

/**
 * The write was rejected: RLS (42501), a guard trigger (42501), a check or
 * unique constraint (23xxx) or a missing grant. `code` narrows it.
 */
export function denied(res: Result, code?: string | RegExp): void {
  expect(res.error, 'expected the database to reject the write').not.toBeNull();
  if (code) expect(res.error!.code).toMatch(code);
}

/** An update/delete that matched no visible row (RLS `using` filtered it). */
export function noRows(res: Result): void {
  expect(res.error, JSON.stringify(res.error)).toBeNull();
  expect(res.data).toEqual([]);
}

/** Runs read-only SQL as postgres through psql (catalog checks). */
export function sql(query: string): string[] {
  const out = execFileSync(
    'psql',
    [LOCAL.dbUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query],
    {
      encoding: 'utf8',
    },
  );
  return out.split('\n').filter((l) => l.length > 0);
}
