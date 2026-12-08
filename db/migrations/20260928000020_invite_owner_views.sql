-- migrate:up
-- ============================================================================
-- F10b (ADR 0032): what an inviter may see about their own invitations.
--
-- `app_invite_redemptions` is closed to every client (a redemption carries the
-- redeemer's e-mail), so the creator of an invitation could not tell "someone
-- signed up and has not confirmed yet" from "they joined", nor name the friend,
-- nor read their own quota. Two definer functions expose exactly that, and no
-- more:
--
--   my_invites()       the caller's own app_invites rows plus `joined`: the
--                      redeemers who CLAIMED (user_id set, so their e-mail is
--                      confirmed) AND are the caller's accepted friend right now,
--                      as {user_id, name}. A removed friend is not named again.
--                      The redemption e-mail is never returned.
--   my_invite_quota()  {quota, live, left} for auth.uid().
--
-- The quota trigger and my_invite_quota() share the same two helpers
-- (invite_live_count, invite_quota_of), so "how many are live" and "what is the
-- limit" cannot drift between what is enforced and what is shown.
-- ============================================================================

create function public.invite_live_count(p_uid uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Live = used (uses > 0), or unrevoked and unexpired (spec F10 §3.3).
  select count(*)::integer
    from public.app_invites i
   where i.created_by = p_uid
     and (i.uses > 0 or (i.revoked_at is null and i.expires_at > now()));
$$;

create function public.invite_quota_of(p_uid uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select q.quota from public.invite_quotas q where q.user_id = p_uid), 5);
$$;

revoke execute on function public.invite_live_count(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.invite_quota_of(uuid)   from public, anon, authenticated, service_role;

-- The quota trigger, now on the shared helpers (same behaviour as F10a).
create or replace function public.app_invites_quota()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.created_by is null
     or not (new.uses > 0 or (new.revoked_at is null and new.expires_at > now())) then
    return new; -- owner invitations and rows born dead are outside the quota
  end if;

  perform pg_advisory_xact_lock(hashtextextended('app_invites_quota:' || new.created_by::text, 0));

  if public.invite_live_count(new.created_by) >= public.invite_quota_of(new.created_by) then
    raise exception 'invite_quota_exceeded' using errcode = 'P0403';
  end if;
  return new;
end;
$$;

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

create function public.my_invite_quota()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'quota', public.invite_quota_of((select auth.uid())),
    'live',  public.invite_live_count((select auth.uid())),
    'left',  greatest(0, public.invite_quota_of((select auth.uid())) - public.invite_live_count((select auth.uid())))
  );
$$;

revoke execute on function public.my_invites()      from public, anon, service_role;
revoke execute on function public.my_invite_quota() from public, anon, service_role;
grant  execute on function public.my_invites()      to authenticated;
grant  execute on function public.my_invite_quota() to authenticated;

-- migrate:down
drop function if exists public.my_invite_quota();
drop function if exists public.my_invites();
-- Back to the F10a trigger body (counts inline).
create or replace function public.app_invites_quota()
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
drop function if exists public.invite_quota_of(uuid);
drop function if exists public.invite_live_count(uuid);
