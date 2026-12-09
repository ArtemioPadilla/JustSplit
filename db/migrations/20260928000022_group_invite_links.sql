-- migrate:up
-- ============================================================================
-- F2a (ADR 0023, spec F2 as amended 2026-12-09): invite to a group by link.
--
-- A group invite link is an app_invites row with a group_id. The same code is a
-- sign-up pass through the invite-only gate (ADR 0032; the hook is unchanged) and
-- a ticket into the group:
--
--   * a newcomer signs up with it (the hook spends one use), and the first
--     claim_app_invite() adds them to the group;
--   * a signed-in person calls join_group_with_invite(code).
--
-- Either way the join is invite_add_member(): it appends the caller to
-- member_ids and members[] as a plain member (invitedBy = the link's creator),
-- under a transaction-local flag that guard_expense_groups accepts for exactly
-- that change. It creates no friendship, no admin role, and shares no past rows
-- (spec D9 and the D5 re-share stay admin actions).
--
-- Only a group admin mints, sees or turns off a group link. A group link counts
-- against its creator's invitation quota like any other (ADR 0032), may be used
-- up to 50 times, and is never locked to one address.
-- ============================================================================

-- ── Columns ─────────────────────────────────────────────────────────────────
alter table public.app_invites
  add column group_id text references public.expense_groups (id) on delete cascade;
create index app_invites_group_id_idx on public.app_invites (group_id) where group_id is not null;

-- ── Per-caller failure counter for join_group_with_invite (ADR 0013 §E) ─────
create table public.group_join_attempts (
  user_id uuid        not null references auth.users (id) on delete cascade,
  at      timestamptz not null default now()
);
create index group_join_attempts_user_at_idx on public.group_join_attempts (user_id, at);
alter table public.group_join_attempts enable row level security;
revoke all on table public.group_join_attempts from anon, authenticated;

-- ── is_group_admin(gid) ─────────────────────────────────────────────────────
create function public.is_group_admin(gid text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.expense_groups g
     where g.id = gid
       and (select auth.uid())::text = any (g.admin_ids)
  );
$$;

revoke execute on function public.is_group_admin(text) from public, anon;
grant  execute on function public.is_group_admin(text) to authenticated, service_role;

-- ── Policies: a group link is the group admins' ─────────────────────────────
drop policy app_invites_select on public.app_invites;
create policy app_invites_select on public.app_invites
  for select to authenticated
  using (
    created_by = (select auth.uid())
    or (group_id is not null and public.is_group_admin(group_id))
  );

drop policy app_invites_insert on public.app_invites;
create policy app_invites_insert on public.app_invites
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and uses = 0
    and revoked_at is null
    and expires_at <= now() + interval '30 days'
    and (
      (group_id is null and max_uses = 1)
      or (group_id is not null
          and max_uses between 1 and 50
          and locked_email is null
          and public.is_group_admin(group_id))
    )
  );

drop policy app_invites_update on public.app_invites;
create policy app_invites_update on public.app_invites
  for update to authenticated
  using (
    created_by = (select auth.uid())
    or (group_id is not null and public.is_group_admin(group_id))
  )
  with check (
    created_by = (select auth.uid())
    or (group_id is not null and public.is_group_admin(group_id))
  );

-- ── guard_app_invites: group_id is immutable too ────────────────────────────
create or replace function public.guard_app_invites()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  -- F2a: join_group_with_invite() spends one use under the caller's JWT. It sets this transaction-local flag to
  -- the row's id, and the guard then accepts exactly that: uses + 1, nothing else.
  if coalesce(current_setting('justsplit.invite_redeem', true), '') = old.id then
    if new.uses = old.uses + 1
       and (to_jsonb(new) - 'uses') = (to_jsonb(old) - 'uses') then
      return new;
    end if;
    raise exception 'app_invites: an invitation join may only spend one use'
      using errcode = 'insufficient_privilege';
  end if;

  if new.id           is distinct from old.id
     or new.code_hash    is distinct from old.code_hash
     or new.created_by   is distinct from old.created_by
     or new.group_id     is distinct from old.group_id
     or new.locked_email is distinct from old.locked_email
     or new.expires_at   is distinct from old.expires_at
     or new.max_uses     is distinct from old.max_uses
     or new.uses         is distinct from old.uses
     or new.created_at   is distinct from old.created_at then
    raise exception 'app_invites: only revoked_at and label can change'
      using errcode = 'insufficient_privilege';
  end if;

  if new.revoked_at is distinct from old.revoked_at then
    if old.revoked_at is not null or new.revoked_at is null then
      raise exception 'app_invites.revoked_at can only be set once'
        using errcode = 'insufficient_privilege';
    end if;
    -- The server stamps the time: a client cannot backdate or invent it.
    new.revoked_at := now();
  end if;

  return new;
end;
$$;

-- ── guard_expense_groups: the invitation exception ──────────────────────────
create or replace function public.guard_expense_groups()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  actor text := (select auth.uid())::text;
  added text;
begin
  -- F2a (ADR 0023): the one change a non-admin may make, and only inside invite_add_member(), which sets this
  -- transaction-local flag to '<group id>:<caller>' after checking an admin-minted invitation. It allows exactly
  -- "the caller appended to member_ids, with one matching plain-member entry at the end of members[]" and
  -- nothing else on the row. PostgREST offers no way to set a GUC, and the check below holds even if one could:
  -- the only id it ever admits is the caller's own.
  if actor is not null
     and coalesce(current_setting('justsplit.invite_join', true), '') = old.id || ':' || actor then
    if new.member_ids = old.member_ids || actor
       and not (actor = any (old.member_ids))
       and jsonb_typeof(new.members) = 'array'
       and new.members = old.members || jsonb_build_array(new.members -> -1)
       and new.members -> -1 ->> 'userId' = actor
       and new.members -> -1 ->> 'role' = 'member'
       and new.admin_ids = old.admin_ids
       and new.created_by = old.created_by
       and new.name = old.name
       and new.description is not distinct from old.description
       and new.type = old.type
       and new.currency = old.currency
       and new.settings = old.settings
       and new.total_expenses = old.total_expenses
       and new.extra = old.extra then
      return new;
    end if;
    raise exception 'an invitation may only add the caller as a plain member'
      using errcode = 'insufficient_privilege';
  end if;

  if new.created_by is distinct from old.created_by then
    raise exception 'expense_groups.created_by is immutable'
      using errcode = 'insufficient_privilege';
  end if;

  -- Only an admin edits the group itself. A plain member may read it and sit in it;
  -- delete was already admin-only, so edit rights now match.
  if actor is not null and actor <> all (old.admin_ids) then
    if new.name           is distinct from old.name
       or new.description is distinct from old.description
       or new.type        is distinct from old.type
       or new.currency    is distinct from old.currency
       or new.settings    is distinct from old.settings
       or new.total_expenses is distinct from old.total_expenses
       or new.extra       is distinct from old.extra
       or new.members     is distinct from old.members then
      raise exception 'only a group admin can change the group''s name, description, type, currency, settings, totals or member list'
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  -- A currency flip would reinterpret every stored amount. Applies to every writer.
  if new.currency is distinct from old.currency and public.group_has_rows(old.id) then
    raise exception 'the currency of a group with expenses or settlements cannot change'
      using errcode = 'check_violation';
  end if;

  if actor is not null
     and (new.member_ids is distinct from old.member_ids
          or new.admin_ids is distinct from old.admin_ids) then
    if actor <> all (old.admin_ids) then
      raise exception 'only a group admin can change member_ids or admin_ids'
        using errcode = 'insufficient_privilege';
    end if;

    for added in
      select unnest(new.member_ids) except select unnest(old.member_ids)
    loop
      if added <> actor and not exists (
        select 1 from public.friendships f
        where f.status = 'accepted' and f.users @> array[actor, added]
      ) then
        raise exception 'a new group member must be an accepted friend of the admin adding them'
          using errcode = 'insufficient_privilege';
      end if;
    end loop;
  end if;

  return new;
end;
$$;

-- ── invite_add_member(): the only writer of an invitation join ──────────────
-- Not callable by any client: claim_app_invite() and join_group_with_invite()
-- call it after checking the invitation. Locks the group row so two joins cannot
-- both pass the size check.
create function public.invite_add_member(p_group text, p_user uuid, p_invited_by uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- The app's MAX_GROUP_MEMBERS (src/domain/groups.ts).
  max_members constant integer := 50;
  v_group public.expense_groups%rowtype;
  v_name  text;
begin
  select * into v_group from public.expense_groups g where g.id = p_group for update;
  if not found then
    return 'invalid';
  end if;
  if p_user::text = any (v_group.member_ids) then
    return 'already_member';
  end if;
  if cardinality(v_group.member_ids) >= max_members then
    return 'group_full';
  end if;

  select coalesce(nullif(btrim(p.name), ''), 'Member') into v_name
    from public.profiles p where p.id = p_user;

  perform set_config('justsplit.invite_join', p_group || ':' || p_user::text, true);
  update public.expense_groups g
     set member_ids = g.member_ids || p_user::text,
         members    = g.members || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                        'userId',      p_user::text,
                        'displayName', coalesce(v_name, 'Member'),
                        'role',        'member',
                        'joinedAt',    to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'invitedBy',   p_invited_by::text)))
   where g.id = p_group;
  perform set_config('justsplit.invite_join', '', true);
  return 'joined';
end;
$$;

revoke execute on function public.invite_add_member(text, uuid, uuid) from public, anon, authenticated, service_role;

-- ── join_group_with_invite(code): a signed-in person joins by link ──────────
-- Statuses: joined | already_member | expired | revoked | used_up | group_full |
-- invalid | rate_limited. An unknown code, a plain (non-group) code and an
-- unconfirmed caller are all `invalid` and count as a failure; past 30 failures
-- in an hour the caller gets `rate_limited` until the window slides. A code the
-- caller already redeemed at sign-up joins without spending a second use.
create function public.join_group_with_invite(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- Failed joins allowed per caller per rolling hour. Raise it here and in ADR 0023.
  join_limit constant integer := 30;
  caller     uuid := (select auth.uid());
  v_email    text;
  v_invite   public.app_invites%rowtype;
  v_gname    text;
  v_redeemed boolean;
  v_status   text;
begin
  if caller is null then
    raise exception 'sign in to join a group' using errcode = 'insufficient_privilege';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('join_group_with_invite:' || caller::text, 0));

  if (select count(*) from public.group_join_attempts a
       where a.user_id = caller and a.at > now() - interval '1 hour') >= join_limit then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  select lower(u.email) into v_email
    from auth.users u where u.id = caller and u.email_confirmed_at is not null;

  select * into v_invite
    from public.app_invites i
   where i.code_hash = public.invite_code_hash(p_code) and i.group_id is not null
     for update;
  if not found or v_email is null then
    insert into public.group_join_attempts (user_id) values (caller);
    delete from public.group_join_attempts a where a.at < now() - interval '1 hour';
    return jsonb_build_object('status', 'invalid');
  end if;

  select g.name into v_gname from public.expense_groups g
   where g.id = v_invite.group_id and caller::text = any (g.member_ids);
  if v_gname is not null then
    return jsonb_build_object('status', 'already_member', 'group_id', v_invite.group_id, 'group_name', v_gname);
  end if;

  v_redeemed := exists (
    select 1 from public.app_invite_redemptions r
     where r.invite_id = v_invite.id and r.email = v_email
  );
  if not v_redeemed then
    v_status := case
      when v_invite.revoked_at is not null then 'revoked'
      when now() >= v_invite.expires_at then 'expired'
      when v_invite.uses >= v_invite.max_uses then 'used_up'
    end;
    if v_status is not null then
      return jsonb_build_object('status', v_status);
    end if;
  end if;

  v_status := public.invite_add_member(v_invite.group_id, caller, v_invite.created_by);
  if v_status <> 'joined' then
    return jsonb_build_object('status', v_status);
  end if;

  if v_redeemed then
    update public.app_invite_redemptions r set user_id = caller
     where r.invite_id = v_invite.id and r.email = v_email and r.user_id is null;
  else
    perform set_config('justsplit.invite_redeem', v_invite.id, true);
    update public.app_invites i set uses = i.uses + 1 where i.id = v_invite.id;
    perform set_config('justsplit.invite_redeem', '', true);
    insert into public.app_invite_redemptions (invite_id, email, user_id)
    values (v_invite.id, v_email, caller);
  end if;

  select g.name into v_gname from public.expense_groups g where g.id = v_invite.group_id;
  return jsonb_build_object('status', 'joined', 'group_id', v_invite.group_id, 'group_name', v_gname);
end;
$$;

revoke execute on function public.join_group_with_invite(text) from public, anon;
grant  execute on function public.join_group_with_invite(text) to authenticated, service_role;

-- ── preview_app_invite: a group link names the group and its size ───────────
create or replace function public.preview_app_invite(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- Failed previews allowed per rolling minute, overall. Raise it here and in ADR 0032.
  preview_limit constant integer := 60;
  v_hash    text := public.invite_code_hash(p_code);
  v_invalid constant jsonb := jsonb_build_object('status', 'invalid');
  v_invite  public.app_invites%rowtype;
  v_recent  integer;
  v_name    text;
  v_status  text;
  v_gname   text;
  v_count   integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('preview_app_invite', 0));

  select count(*) into v_recent
    from public.invite_preview_attempts a
   where a.at > now() - interval '1 minute';
  if v_recent >= preview_limit then
    return v_invalid;
  end if;

  select * into v_invite from public.app_invites i where i.code_hash = v_hash;
  if not found then
    insert into public.invite_preview_attempts (hash_prefix) values (left(v_hash, 8));
    delete from public.invite_preview_attempts a where a.at < now() - interval '1 hour';
    return v_invalid;
  end if;

  v_status := case
    when v_invite.revoked_at is not null then 'revoked'
    when now() >= v_invite.expires_at then 'expired'
    when v_invite.uses >= v_invite.max_uses then 'used_up'
    else 'ok'
  end;

  if v_invite.created_by is not null then
    select nullif(btrim(p.name), '') into v_name from public.profiles p where p.id = v_invite.created_by;
  end if;

  if v_invite.group_id is not null then
    select g.name, cardinality(g.member_ids) into v_gname, v_count
      from public.expense_groups g where g.id = v_invite.group_id;
  end if;

  return jsonb_build_object(
    'status', v_status,
    'kind', case when v_invite.group_id is null then 'app' else 'group' end,
    'group_name', v_gname,
    'member_count', v_count,
    'inviter_name', coalesce(v_name, 'A JustSplit member'),
    'locked', v_invite.locked_email is not null,
    'masked_email', case when v_invite.locked_email is null then null
                         else left(split_part(v_invite.locked_email, '@', 1), 1) || '***@'
                              || split_part(v_invite.locked_email, '@', 2) end,
    'expires_at', v_invite.expires_at
  );
end;
$$;

-- ── claim_app_invite: a group link joins the group instead of befriending ───
create or replace function public.claim_app_invite()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller    uuid := (select auth.uid());
  v_email   text;
  r         record;
  v_friended boolean := false;
  v_rows    integer;
  v_inviter uuid;
  v_ids     text[];
  v_name    text;
  v_group   text;
  v_gname   text;
  v_result  jsonb;
begin
  if caller is null then
    return null;
  end if;

  -- B21s: the sign-up code rode in user_metadata.invite_code for the Before User Created hook. Once the
  -- account exists it opens nothing (the use is spent and bound to this address), but it is a credential-shaped
  -- string the user can read back and that every new session's JWT carries. Remove it at the first claim. The
  -- caller's own row only; any other metadata is left alone; a no-op when there is nothing to remove.
  update auth.users u
     set raw_user_meta_data = u.raw_user_meta_data - 'invite_code'
   where u.id = caller
     and u.raw_user_meta_data ? 'invite_code';

  select lower(u.email) into v_email
    from auth.users u
   where u.id = caller and u.email_confirmed_at is not null;
  if v_email is null then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('claim_app_invite:' || caller::text, 0));

  -- A data-modifying CTE cannot sit inside a FOR-loop cursor, hence the array.
  with newly as (
    update public.app_invite_redemptions red
       set user_id = caller
     where red.email = v_email and red.user_id is null
 returning red.invite_id
  )
  select coalesce(array_agg(n.invite_id), '{}') into v_ids from newly n;

  for r in
    select i.created_by, i.group_id from public.app_invites i where i.id = any (v_ids)
  loop
    if r.group_id is not null then
      -- F2a: a group link adds the newcomer to its group (co-members, not friends). A full or deleted group
      -- simply leaves them out; the /join/ page reports it.
      perform public.invite_add_member(r.group_id, caller, r.created_by);
    elsif r.created_by is not null and r.created_by <> caller then
      insert into public.friendships (id, users, status, requested_by)
      values (gen_random_uuid()::text, array[r.created_by::text, caller::text], 'accepted', r.created_by::text)
      on conflict do nothing; -- friendships_pair_uniq: any existing row for the pair wins
      get diagnostics v_rows = row_count;
      if v_rows > 0 then
        v_friended := true;
      end if;
    end if;
  end loop;

  select i.created_by, i.group_id into v_inviter, v_group
    from public.app_invite_redemptions red
    join public.app_invites i on i.id = red.invite_id
   where red.user_id = caller
   order by red.at desc
   limit 1;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return null;
  end if;

  if v_inviter is not null then
    select coalesce(nullif(btrim(p.name), ''), 'A JustSplit member') into v_name
      from public.profiles p where p.id = v_inviter;
    v_name := coalesce(v_name, 'A JustSplit member');
  end if;

  v_result := jsonb_build_object('inviter_id', v_inviter, 'inviter_name', v_name, 'friended', v_friended);
  if v_group is not null then
    select g.name into v_gname
      from public.expense_groups g
     where g.id = v_group and caller::text = any (g.member_ids);
    if v_gname is not null then
      v_result := v_result || jsonb_build_object('group_id', v_group, 'group_name', v_gname);
    end if;
  end if;
  return v_result;
end;
$$;

-- ── my_invites: group links, and who joined through them ────────────────────
drop function public.my_invites();
create function public.my_invites()
returns table (
  id           text,
  label        text,
  locked_email text,
  expires_at   timestamptz,
  max_uses     integer,
  uses         integer,
  revoked_at   timestamptz,
  created_at   timestamptz,
  joined       jsonb,
  group_id     text,
  group_name   text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select i.id, i.label, i.locked_email, i.expires_at, i.max_uses, i.uses, i.revoked_at, i.created_at,
         coalesce((
           select jsonb_agg(
                    jsonb_build_object(
                      'user_id', red.user_id,
                      'name', coalesce(nullif(btrim(p.name), ''), 'A JustSplit member')
                    )
                    order by red.at
                  )
             from public.app_invite_redemptions red
             left join public.expense_groups g on g.id = i.group_id
             left join public.profiles p on p.id = red.user_id
            where red.invite_id = i.id
              and red.user_id is not null
              -- A plain invitation names its redeemer while they are still the caller's accepted friend; a group
              -- link names them while they are still a member of that group (F2a: co-members, not friends).
              and case
                    when i.group_id is null then exists (
                      select 1 from public.friendships f
                       where f.status = 'accepted'
                         and f.users @> array[(select auth.uid())::text, red.user_id::text])
                    else red.user_id::text = any (g.member_ids)
                  end
         ), '[]'::jsonb) as joined,
         i.group_id,
         (select g2.name from public.expense_groups g2 where g2.id = i.group_id) as group_name
    from public.app_invites i
   where i.created_by = (select auth.uid())
   order by i.created_at desc;
$$;

revoke execute on function public.my_invites() from public, anon, service_role;
grant  execute on function public.my_invites() to authenticated;

-- migrate:down
drop function public.my_invites();
create function public.my_invites()
returns table (
  id           text,
  label        text,
  locked_email text,
  expires_at   timestamptz,
  max_uses     integer,
  uses         integer,
  revoked_at   timestamptz,
  created_at   timestamptz,
  joined       jsonb
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select i.id, i.label, i.locked_email, i.expires_at, i.max_uses, i.uses, i.revoked_at, i.created_at,
         coalesce((
           select jsonb_agg(
                    jsonb_build_object(
                      'user_id', red.user_id,
                      'name', coalesce(nullif(btrim(p.name), ''), 'A JustSplit member')
                    )
                    order by red.at
                  )
             from public.app_invite_redemptions red
             join public.friendships f
               on f.status = 'accepted'
              and f.users @> array[(select auth.uid())::text, red.user_id::text]
             left join public.profiles p on p.id = red.user_id
            where red.invite_id = i.id
              and red.user_id is not null
         ), '[]'::jsonb) as joined
    from public.app_invites i
   where i.created_by = (select auth.uid())
   order by i.created_at desc;
$$;

revoke execute on function public.my_invites() from public, anon, service_role;
grant  execute on function public.my_invites() to authenticated;

create or replace function public.claim_app_invite()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller    uuid := (select auth.uid());
  v_email   text;
  r         record;
  v_friended boolean := false;
  v_rows    integer;
  v_inviter uuid;
  v_ids     text[];
  v_name    text;
begin
  if caller is null then
    return null;
  end if;

  -- B21s: the sign-up code rode in user_metadata.invite_code for the Before User Created hook. Once the
  -- account exists it opens nothing (the use is spent and bound to this address), but it is a credential-shaped
  -- string the user can read back and that every new session's JWT carries. Remove it at the first claim. The
  -- caller's own row only; any other metadata is left alone; a no-op when there is nothing to remove.
  update auth.users u
     set raw_user_meta_data = u.raw_user_meta_data - 'invite_code'
   where u.id = caller
     and u.raw_user_meta_data ? 'invite_code';

  select lower(u.email) into v_email
    from auth.users u
   where u.id = caller and u.email_confirmed_at is not null;
  if v_email is null then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('claim_app_invite:' || caller::text, 0));

  -- A data-modifying CTE cannot sit inside a FOR-loop cursor, hence the array.
  with newly as (
    update public.app_invite_redemptions red
       set user_id = caller
     where red.email = v_email and red.user_id is null
 returning red.invite_id
  )
  select coalesce(array_agg(n.invite_id), '{}') into v_ids from newly n;

  for r in
    select i.created_by from public.app_invites i where i.id = any (v_ids)
  loop
    if r.created_by is not null and r.created_by <> caller then
      insert into public.friendships (id, users, status, requested_by)
      values (gen_random_uuid()::text, array[r.created_by::text, caller::text], 'accepted', r.created_by::text)
      on conflict do nothing; -- friendships_pair_uniq: any existing row for the pair wins
      get diagnostics v_rows = row_count;
      if v_rows > 0 then
        v_friended := true;
      end if;
    end if;
  end loop;

  select i.created_by into v_inviter
    from public.app_invite_redemptions red
    join public.app_invites i on i.id = red.invite_id
   where red.user_id = caller
   order by red.at desc
   limit 1;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return null;
  end if;

  if v_inviter is not null then
    select coalesce(nullif(btrim(p.name), ''), 'A JustSplit member') into v_name
      from public.profiles p where p.id = v_inviter;
    v_name := coalesce(v_name, 'A JustSplit member');
  end if;

  return jsonb_build_object('inviter_id', v_inviter, 'inviter_name', v_name, 'friended', v_friended);
end;
$$;

create or replace function public.preview_app_invite(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- Failed previews allowed per rolling minute, overall. Raise it here and in ADR 0032.
  preview_limit constant integer := 60;
  v_hash    text := public.invite_code_hash(p_code);
  v_invalid constant jsonb := jsonb_build_object('status', 'invalid');
  v_invite  public.app_invites%rowtype;
  v_recent  integer;
  v_name    text;
  v_status  text;
begin
  perform pg_advisory_xact_lock(hashtextextended('preview_app_invite', 0));

  select count(*) into v_recent
    from public.invite_preview_attempts a
   where a.at > now() - interval '1 minute';
  if v_recent >= preview_limit then
    return v_invalid;
  end if;

  select * into v_invite from public.app_invites i where i.code_hash = v_hash;
  if not found then
    insert into public.invite_preview_attempts (hash_prefix) values (left(v_hash, 8));
    delete from public.invite_preview_attempts a where a.at < now() - interval '1 hour';
    return v_invalid;
  end if;

  v_status := case
    when v_invite.revoked_at is not null then 'revoked'
    when now() >= v_invite.expires_at then 'expired'
    when v_invite.uses >= v_invite.max_uses then 'used_up'
    else 'ok'
  end;

  if v_invite.created_by is not null then
    select nullif(btrim(p.name), '') into v_name from public.profiles p where p.id = v_invite.created_by;
  end if;

  return jsonb_build_object(
    'status', v_status,
    'inviter_name', coalesce(v_name, 'A JustSplit member'),
    'locked', v_invite.locked_email is not null,
    'masked_email', case when v_invite.locked_email is null then null
                         else left(split_part(v_invite.locked_email, '@', 1), 1) || '***@'
                              || split_part(v_invite.locked_email, '@', 2) end,
    'expires_at', v_invite.expires_at
  );
end;
$$;

drop function if exists public.join_group_with_invite(text);
drop function if exists public.invite_add_member(text, uuid, uuid);
create or replace function public.guard_expense_groups()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  actor text := (select auth.uid())::text;
  added text;
begin
  if new.created_by is distinct from old.created_by then
    raise exception 'expense_groups.created_by is immutable'
      using errcode = 'insufficient_privilege';
  end if;

  -- Only an admin edits the group itself. A plain member may read it and sit in it;
  -- delete was already admin-only, so edit rights now match.
  if actor is not null and actor <> all (old.admin_ids) then
    if new.name           is distinct from old.name
       or new.description is distinct from old.description
       or new.type        is distinct from old.type
       or new.currency    is distinct from old.currency
       or new.settings    is distinct from old.settings
       or new.total_expenses is distinct from old.total_expenses
       or new.extra       is distinct from old.extra
       or new.members     is distinct from old.members then
      raise exception 'only a group admin can change the group''s name, description, type, currency, settings, totals or member list'
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  -- A currency flip would reinterpret every stored amount. Applies to every writer.
  if new.currency is distinct from old.currency and public.group_has_rows(old.id) then
    raise exception 'the currency of a group with expenses or settlements cannot change'
      using errcode = 'check_violation';
  end if;

  if actor is not null
     and (new.member_ids is distinct from old.member_ids
          or new.admin_ids is distinct from old.admin_ids) then
    if actor <> all (old.admin_ids) then
      raise exception 'only a group admin can change member_ids or admin_ids'
        using errcode = 'insufficient_privilege';
    end if;

    for added in
      select unnest(new.member_ids) except select unnest(old.member_ids)
    loop
      if added <> actor and not exists (
        select 1 from public.friendships f
        where f.status = 'accepted' and f.users @> array[actor, added]
      ) then
        raise exception 'a new group member must be an accepted friend of the admin adding them'
          using errcode = 'insufficient_privilege';
      end if;
    end loop;
  end if;

  return new;
end;
$$;

create or replace function public.guard_app_invites()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if new.id           is distinct from old.id
     or new.code_hash    is distinct from old.code_hash
     or new.created_by   is distinct from old.created_by
     or new.locked_email is distinct from old.locked_email
     or new.expires_at   is distinct from old.expires_at
     or new.max_uses     is distinct from old.max_uses
     or new.uses         is distinct from old.uses
     or new.created_at   is distinct from old.created_at then
    raise exception 'app_invites: only revoked_at and label can change'
      using errcode = 'insufficient_privilege';
  end if;

  if new.revoked_at is distinct from old.revoked_at then
    if old.revoked_at is not null or new.revoked_at is null then
      raise exception 'app_invites.revoked_at can only be set once'
        using errcode = 'insufficient_privilege';
    end if;
    -- The server stamps the time: a client cannot backdate or invent it.
    new.revoked_at := now();
  end if;

  return new;
end;
$$;

delete from public.app_invites where group_id is not null;
drop policy app_invites_update on public.app_invites;
create policy app_invites_update on public.app_invites
  for update to authenticated
  using (created_by = (select auth.uid()))
  with check (created_by = (select auth.uid()));
drop policy app_invites_insert on public.app_invites;
create policy app_invites_insert on public.app_invites
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and uses = 0
    and revoked_at is null
    and max_uses = 1
    and expires_at <= now() + interval '30 days'
  );
drop policy app_invites_select on public.app_invites;
create policy app_invites_select on public.app_invites
  for select to authenticated
  using (created_by = (select auth.uid()));
drop function if exists public.is_group_admin(text);
drop table if exists public.group_join_attempts;
drop index if exists public.app_invites_group_id_idx;
alter table public.app_invites drop column group_id;
