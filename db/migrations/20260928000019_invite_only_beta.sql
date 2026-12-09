-- migrate:up
-- ============================================================================
-- F10a (ADR 0032, spec docs/superpowers/specs/2026-12-08-f10-invite-only-beta-design.md)
-- Invite-only beta: the sign-up gate lives in the database.
--
-- The Supabase sign-up endpoint is public (anon key), so a UI-only gate would be
-- decoration. GoTrue's "Before User Created" auth hook calls
-- public.hook_before_user_created(event) inside every sign-up that creates a
-- user (password, OTP, OAuth, admin invite) and rejects it with the message
-- `invite_required` unless the address is allowlisted or carries a valid,
-- unspent invitation code. `auth.admin.createUser` does NOT go through the hook
-- (observed, ADR 0032), so the service role and the test fixtures create users
-- as before.
--
-- Nothing here is readable through the Data API except a member's own
-- `app_invites` rows. The four owner tables have RLS on, NO policy and no grant
-- to anon/authenticated (the profile_lookup_attempts pattern, ADR 0013).
-- The code itself is never stored: only sha256(normalised code) as hex.
-- ============================================================================

-- ── Code normalisation and hashing (shared by the hook, preview and the client) ─
-- Crockford base32: upper case, no spaces or dashes, O -> 0, I and L -> 1.
-- The client (F10b, src/domain/inviteCode.ts) must produce the same hash.
create function public.normalize_invite_code(p_code text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select translate(regexp_replace(upper(coalesce(p_code, '')), '[\s-]', '', 'g'), 'OIL', '011');
$$;

create function public.invite_code_hash(p_code text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select encode(sha256(convert_to(public.normalize_invite_code(p_code), 'UTF8')), 'hex');
$$;

revoke execute on function public.normalize_invite_code(text) from public, anon, authenticated, service_role;
revoke execute on function public.invite_code_hash(text)      from public, anon, authenticated, service_role;

-- ── Tables ──────────────────────────────────────────────────────────────────
create table public.app_invites (
  id           text        primary key,                -- generateId(); not secret
  code_hash    text        not null unique,            -- sha256 hex of the normalised code
  created_by   uuid        references auth.users (id) on delete cascade, -- null = issued by the owner
  label        text        check (char_length(label) <= 60),             -- seen only by its creator
  locked_email text        check (locked_email is null or locked_email = lower(locked_email)),
  expires_at   timestamptz not null default now() + interval '14 days',
  max_uses     integer     not null default 1 check (max_uses between 1 and 50),
  uses         integer     not null default 0 check (uses >= 0),
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  -- Defence in depth: the hook's row lock serialises redemptions, and this makes over-admission
  -- impossible even if a writer ever skips the lock (a racing redemption then fails, never admits).
  constraint app_invites_uses_within_max check (uses <= max_uses)
);
create index app_invites_created_by_idx on public.app_invites (created_by);

create table public.app_invite_redemptions (
  invite_id text        not null references public.app_invites (id) on delete cascade,
  email     text        not null,                      -- lower(email) at sign-up time
  user_id   uuid,                                      -- filled by claim_app_invite()
  at        timestamptz not null default now(),
  primary key (invite_id, email)
);
create index app_invite_redemptions_email_idx on public.app_invite_redemptions (email);

create table public.signup_allowlist (
  email    text        primary key check (email = lower(email)),
  note     text,
  added_at timestamptz not null default now()
);

create table public.invite_quotas (
  user_id uuid    primary key references auth.users (id) on delete cascade,
  quota   integer not null check (quota between 0 and 1000)
);

-- A global (not per-caller: the caller is anonymous) counter of failed previews.
create table public.invite_preview_attempts (
  hash_prefix text        not null,
  at          timestamptz not null default now()
);
create index invite_preview_attempts_at_idx on public.invite_preview_attempts (at);

alter table public.app_invites             enable row level security;
alter table public.app_invite_redemptions  enable row level security;
alter table public.signup_allowlist        enable row level security;
alter table public.invite_quotas           enable row level security;
alter table public.invite_preview_attempts enable row level security;

-- Supabase's default privileges grant ALL on new public tables to anon and
-- authenticated: close them all, then open exactly what a member needs.
revoke all on table public.app_invites             from anon, authenticated;
revoke all on table public.app_invite_redemptions  from anon, authenticated;
revoke all on table public.signup_allowlist        from anon, authenticated;
revoke all on table public.invite_quotas           from anon, authenticated;
revoke all on table public.invite_preview_attempts from anon, authenticated;
grant select, insert, update on table public.app_invites to authenticated;

-- ── app_invites: own rows only ──────────────────────────────────────────────
create policy app_invites_select on public.app_invites
  for select to authenticated
  using (created_by = (select auth.uid()));

-- A member can only mint a fresh, single-use, unrevoked invitation of their own.
create policy app_invites_insert on public.app_invites
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and uses = 0
    and revoked_at is null
    and max_uses = 1
    and expires_at <= now() + interval '30 days'
  );

create policy app_invites_update on public.app_invites
  for update to authenticated
  using (created_by = (select auth.uid()))
  with check (created_by = (select auth.uid()));

-- ── guard_app_invites: the creator may change only revoked_at (null -> now) and label ─
-- The hook and the owner (service role / postgres) have no auth.uid() and are
-- not held to this: the hook bumps `uses`, the owner edits expiry by SQL.
create function public.guard_app_invites()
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

revoke execute on function public.guard_app_invites() from public, anon, authenticated, service_role;

create trigger guard_app_invites before update on public.app_invites
  for each row execute function public.guard_app_invites();

-- ── Quota: live invitations per creator (default 5, invite_quotas overrides) ─
-- Live = used (uses > 0), or unrevoked and unexpired. SECURITY DEFINER because
-- invite_quotas is closed to clients. A per-creator advisory lock serialises
-- two parallel inserts so neither can slip past the limit.
create function public.app_invites_quota()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  quota integer;
  live  integer;
begin
  if new.created_by is null
     or not (new.uses > 0 or (new.revoked_at is null and new.expires_at > now())) then
    return new; -- owner invitations and rows born dead are outside the quota
  end if;

  perform pg_advisory_xact_lock(hashtextextended('app_invites_quota:' || new.created_by::text, 0));

  select coalesce((select q.quota from public.invite_quotas q where q.user_id = new.created_by), 5)
    into quota;
  select count(*) into live
    from public.app_invites i
   where i.created_by = new.created_by
     and (i.uses > 0 or (i.revoked_at is null and i.expires_at > now()));

  if live >= quota then
    raise exception 'invite_quota_exceeded' using errcode = 'P0403';
  end if;
  return new;
end;
$$;

revoke execute on function public.app_invites_quota() from public, anon, authenticated, service_role;

create trigger app_invites_quota before insert on public.app_invites
  for each row execute function public.app_invites_quota();

-- ── The gate: Before User Created hook ──────────────────────────────────────
-- Event (observed, ADR 0032): { "user": { email, user_metadata: {...}, ... },
-- "metadata": { name, time, uuid, ip_address } }. Allow = `{}`; reject =
-- {"error": {"http_code": 403, "message": "invite_required"}}.
--
-- SECURITY DEFINER (owner postgres, search_path pinned) instead of granting the
-- tables to supabase_auth_admin: GoTrue's role gets EXECUTE on this one function
-- and nothing else, so a bug or injection in GoTrue cannot read the allowlist or
-- the redemptions. Allowed when the address is allowlisted, or the code in
-- user_metadata.invite_code is valid; the code is consumed atomically (row
-- lock) in the same transaction as the redemption insert.
create function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email  text := lower(btrim(coalesce(event #>> '{user,email}', '')));
  v_code   text := event #>> '{user,user_metadata,invite_code}';
  v_reject constant jsonb :=
    jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'invite_required'));
  v_invite public.app_invites%rowtype;
begin
  if v_email = '' then
    return v_reject;
  end if;

  if exists (select 1 from public.signup_allowlist a where a.email = v_email) then
    return '{}'::jsonb;
  end if;

  if btrim(coalesce(v_code, '')) = '' then
    return v_reject;
  end if;

  select * into v_invite
    from public.app_invites i
   where i.code_hash = public.invite_code_hash(v_code)
     for update;
  if not found
     or v_invite.revoked_at is not null
     or now() >= v_invite.expires_at
     or (v_invite.locked_email is not null and v_invite.locked_email <> v_email) then
    return v_reject;
  end if;

  -- The same address trying again (a retried sign-up) does not spend a second use.
  if exists (
    select 1 from public.app_invite_redemptions r
     where r.invite_id = v_invite.id and r.email = v_email
  ) then
    return '{}'::jsonb;
  end if;

  if v_invite.uses >= v_invite.max_uses then
    return v_reject;
  end if;

  update public.app_invites set uses = uses + 1 where id = v_invite.id;
  insert into public.app_invite_redemptions (invite_id, email) values (v_invite.id, v_email);
  return '{}'::jsonb;
end;
$$;

revoke execute on function public.hook_before_user_created(jsonb)
  from public, anon, authenticated, service_role;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

-- ── claim_app_invite(): the accepted friendship with the inviter ────────────
-- The hook runs before the user row exists, so it cannot create the friendship.
-- The island calls this once after the first session (idempotent). Identity
-- comes from the session and the CONFIRMED auth.users e-mail, never from the
-- user-writable profiles.email. Returns null when there is nothing to claim.
-- (Spec D10 amendment, ADR 0032: a definer function creates an accepted
-- friendship without request-then-accept. The inviter created the invitation,
-- the invitee used it. Nothing else is created.)
create function public.claim_app_invite()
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

revoke execute on function public.claim_app_invite() from public, anon;
grant  execute on function public.claim_app_invite() to authenticated, service_role;

-- ── preview_app_invite(p_code): what the sign-up page shows ─────────────────
-- Callable by anon (the visitor has no account yet). Unknown and wrong codes
-- both return a bare {"status": "invalid"}; a real code returns the status
-- (ok | expired | used_up | revoked), the inviter's display name, whether it is
-- locked to one address (masked) and its expiry. 80-bit codes make guessing
-- hopeless; on top of that failures are counted globally: past 60 failed
-- previews in a minute every call is `invalid` until the window slides. A
-- limited call is not recorded, so hammering does not extend the block.
create function public.preview_app_invite(p_code text)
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

revoke execute on function public.preview_app_invite(text) from public;
grant  execute on function public.preview_app_invite(text) to anon, authenticated, service_role;

-- ── issue_owner_invite(label, locked_email): the owner's own invitations ─────
-- For family with no inviter in the app. Service role / SQL editor only. Returns
-- the code ONCE, as XXXX-XXXX-XXXX-XXXX (80 random bits, Crockford base32); only
-- its hash is stored. Randomness is gen_random_uuid() (CSPRNG): the version and
-- variant nibbles are skipped so all 80 bits are random.
create function public.issue_owner_invite(label text, locked_email text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_variable
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  h    text := replace(gen_random_uuid()::text, '-', '');
  bits bit(80);
  raw  text := '';
  i    integer;
begin
  bits := ('x' || substr(h, 1, 12) || substr(h, 19, 8))::bit(80);
  for i in 0..15 loop
    raw := raw || substr(alphabet, substring(bits from i * 5 + 1 for 5)::integer + 1, 1);
  end loop;

  insert into public.app_invites (id, code_hash, created_by, label, locked_email)
  values (gen_random_uuid()::text, public.invite_code_hash(raw), null, label,
          nullif(lower(btrim(locked_email)), ''));

  return substr(raw, 1, 4) || '-' || substr(raw, 5, 4) || '-' || substr(raw, 9, 4) || '-' || substr(raw, 13, 4);
end;
$$;

revoke execute on function public.issue_owner_invite(text, text) from public, anon, authenticated;
grant  execute on function public.issue_owner_invite(text, text) to service_role;

-- migrate:down
drop function if exists public.issue_owner_invite(text, text);
drop function if exists public.preview_app_invite(text);
drop function if exists public.claim_app_invite();
drop function if exists public.hook_before_user_created(jsonb);
drop trigger  if exists app_invites_quota on public.app_invites;
drop function if exists public.app_invites_quota();
drop trigger  if exists guard_app_invites on public.app_invites;
drop function if exists public.guard_app_invites();
drop table if exists public.invite_preview_attempts;
drop table if exists public.invite_quotas;
drop table if exists public.signup_allowlist;
drop table if exists public.app_invite_redemptions;
drop table if exists public.app_invites;
drop function if exists public.invite_code_hash(text);
drop function if exists public.normalize_invite_code(text);
