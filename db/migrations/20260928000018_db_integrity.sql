-- migrate:up
-- ============================================================================
-- Plan B21a (risk:high; ADR 0018) — database integrity.
--
-- RLS decides WHO may write a row; nothing decided WHAT a row may say, so the
-- app's zod validation was the only guard on the numbers. Five holes, one
-- migration (each reproduced against the local stack before this was written):
--
--  1. Group settings. `expense_groups_update` lets any member update the row and
--     `guard_expense_groups` gated only member_ids / admin_ids / created_by, so a
--     plain member could rename the group, flip its currency (which silently
--     reinterprets every amount) or rewrite members[]. DELETE was already
--     admin-only. Now only an admin may change name, description, type, currency,
--     settings, total_expenses, extra and members[] (42501). Nothing in the app lets
--     a non-admin change any of them (MembersSection is admin-only; total_expenses is
--     written as 0 on create and ignored). The currency is also frozen, for every
--     writer, once the group has an expense or a settlement (23514).
--  2. members[] vs member_ids. Nothing tied the display list to the authority, so a
--     member could show a phantom or hide the admin. A CHECK now requires members[] to
--     name exactly the people in member_ids, once each. A trigger cannot hold the
--     OLD-vs-NEW part, which is item 1.
--  3. Amounts and sizes. expenses.amount > 0; splits are numbers >= 0 that sum to the
--     amount within 0.01 (the app's splitter always sums exactly; the tolerance is
--     for rounding in other clients); settlements.amount > 0; text and array sizes are
--     bounded so one row cannot be megabytes.
--  4. profiles. `isAdmin` and `permissions` were client-writable by the row's owner.
--     Nothing reads them for authorization today; a BEFORE trigger now forces the
--     defaults (insert) or the old values (update) whenever there is a JWT. Without one
--     (postgres, service_role) the columns stay writable, which is how an admin is
--     made. name/email/avatarUrl are length-bounded.
--  5. Storage. The `receipts` bucket accepted any image/* including SVG, which runs
--     script on the storage origin when its signed URL is opened. Now jpeg, png, webp
--     and avif only. An expense holds at most 10 receipt objects (the form allows 5;
--     the slack is for a replace-then-delete). Avatars were listable by every signed-in
--     user, a directory of everyone with an avatar; now a user's avatar is readable by
--     that user and by people the reader shares a group, event, accepted friendship,
--     received request or visible expense with.
--
-- Rollout, in this one transaction: (1) normalise rows written before it (members[]
-- rebuilt from member_ids, over-long text cut, arrays truncated); (2) add every
-- constraint NOT VALID (no scan under the ACCESS EXCLUSIVE lock); (3) VALIDATE it. A
-- row that cannot be normalised without inventing money (a non-positive amount or
-- splits that do not sum) aborts the whole migration naming the constraint, rather
-- than being rewritten silently.
--
-- Not changed on purpose: `find_profiles_by_ids` still counts a pending friendship the
-- caller SENT, because the Sent requests list needs the recipient's name (ADR 0006).
-- ============================================================================

-- ── helpers (IMMUTABLE, read no table: a constraint may call them) ──────────
create or replace function public.group_members_match_ids(members jsonb, member_ids text[])
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $$
  select case
    when jsonb_typeof(members) = 'array' then
      (select count(*) from jsonb_array_elements(members)) = (select count(distinct u.x) from unnest(member_ids) as u(x))
      and not exists (
        select 1 from jsonb_array_elements(members) as m(entry)
         where jsonb_typeof(m.entry) is distinct from 'object'
            or jsonb_typeof(m.entry -> 'userId') is distinct from 'string'
            or not coalesce((m.entry ->> 'userId') = any (member_ids), false)
      )
      and not exists (
        select 1 from unnest(member_ids) as u(x)
         where not exists (
           select 1 from jsonb_array_elements(members) as m(entry)
            where jsonb_typeof(m.entry) = 'object' and (m.entry ->> 'userId') = u.x
         )
      )
    else true
  end
$$;

create or replace function public.expense_splits_valid(amount numeric, splits jsonb)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $$
  select case
    when jsonb_typeof(splits) = 'array' then
      -- CASE, not AND: the numeric cast below must never run on a non-number.
      case
        when exists (
          select 1 from jsonb_array_elements(splits) as s(entry)
           where jsonb_typeof(s.entry) is distinct from 'object'
              or jsonb_typeof(s.entry -> 'amount') is distinct from 'number'
              or (s.entry ->> 'amount')::numeric < 0
        ) then false
        else abs(coalesce((select sum((s.entry ->> 'amount')::numeric) from jsonb_array_elements(splits) as s(entry)), 0) - amount) <= 0.01
      end
    else true
  end
$$;

revoke execute on function public.group_members_match_ids(jsonb, text[]) from public, anon;
revoke execute on function public.expense_splits_valid(numeric, jsonb)   from public, anon;
grant  execute on function public.group_members_match_ids(jsonb, text[]) to authenticated, service_role;
grant  execute on function public.expense_splits_valid(numeric, jsonb)   to authenticated, service_role;

-- Does the group have an expense or settlement? SECURITY DEFINER so the answer does
-- not depend on which rows the caller can see (an expense naming only one member is
-- still a reason to freeze the currency). It answers only about a group the caller
-- belongs to (or any group when there is no JWT, i.e. maintenance), so it is no oracle.
create or replace function public.group_has_rows(gid text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (
           (select auth.uid()) is null
           or exists (select 1 from public.expense_groups g
                       where g.id = gid and (select auth.uid())::text = any (g.member_ids))
         )
     and (
           exists (select 1 from public.expenses    x where x.group_id = gid)
        or exists (select 1 from public.settlements s where s.group_id = gid)
         );
$$;

revoke execute on function public.group_has_rows(text) from public, anon;
grant  execute on function public.group_has_rows(text) to authenticated, service_role;

-- ── 1. guard_expense_groups: admin-only settings, frozen currency ───────────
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

-- ── (1) normalise rows written before the constraints ───────────────────────
-- members[] := the entries whose userId is in member_ids (first one per user, in
-- order), then a plain 'member' entry for anyone in member_ids with none. The role
-- of an existing entry is kept, so migrations 016/017 still hold.
update public.expense_groups g
   set members = coalesce((
         select jsonb_agg(k.entry order by k.ord)
           from (
             select distinct on (e.entry ->> 'userId') e.entry, e.ord
               from jsonb_array_elements(g.members) with ordinality as e(entry, ord)
              where jsonb_typeof(e.entry) = 'object'
                and (e.entry ->> 'userId') = any (g.member_ids)
              order by e.entry ->> 'userId', e.ord
           ) k
       ), '[]'::jsonb)
       || coalesce((
         select jsonb_agg(jsonb_build_object(
                  'userId', u.x, 'displayName', 'Member', 'role', 'member',
                  'joinedAt', to_char(g.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
           from (select distinct unnest(g.member_ids) as x) u
          where not exists (
            select 1 from jsonb_array_elements(g.members) as m(entry)
             where jsonb_typeof(m.entry) = 'object' and (m.entry ->> 'userId') = u.x)
       ), '[]'::jsonb)
 where jsonb_typeof(g.members) = 'array'
   and not public.group_members_match_ids(g.members, g.member_ids);

update public.expense_groups
   set name = case when char_length(name) = 0 then 'Group' else left(name, 100) end,
       description = left(description, 500)
 where char_length(name) not between 1 and 100 or char_length(description) > 500;

update public.expenses
   set description = case when char_length(description) = 0 then 'Expense' else left(description, 200) end,
       notes  = left(notes, 2000),
       tags   = tags[1:50],
       images = images[1:10]
 where char_length(description) not between 1 and 200 or char_length(notes) > 2000
    or cardinality(tags) > 50 or cardinality(images) > 10;

update public.settlements
   set notes = left(notes, 2000), method = left(method, 100)
 where char_length(notes) > 2000 or char_length(method) > 100;

update public.profiles
   set name = left(name, 200), email = left(email, 320), "avatarUrl" = null
 where char_length(name) > 200 or char_length(email) > 320 or char_length("avatarUrl") > 2048;

-- ── (2) + (3) constraints ───────────────────────────────────────────────────
alter table public.expense_groups
  add constraint expense_groups_members_match_ids
    check (public.group_members_match_ids(members, member_ids)) not valid,
  add constraint expense_groups_text_bounds
    check (char_length(name) between 1 and 100 and (description is null or char_length(description) <= 500)) not valid;

alter table public.expenses
  add constraint expenses_amount_splits_valid
    check (amount > 0 and public.expense_splits_valid(amount, splits)) not valid,
  add constraint expenses_text_bounds
    check (char_length(description) between 1 and 200
           and (notes is null or char_length(notes) <= 2000)
           and cardinality(tags) <= 50
           and cardinality(images) <= 10
           and jsonb_array_length(splits) <= 200
           and cardinality(member_ids) <= 200) not valid;

alter table public.settlements
  add constraint settlements_amount_positive
    check (amount > 0) not valid,
  add constraint settlements_text_bounds
    check ((notes is null or char_length(notes) <= 2000) and (method is null or char_length(method) <= 100)) not valid;

alter table public.profiles
  add constraint profiles_text_bounds
    check ((name is null or char_length(name) <= 200)
           and (email is null or char_length(email) <= 320)
           and ("avatarUrl" is null or char_length("avatarUrl") <= 2048)) not valid;

alter table public.expense_groups validate constraint expense_groups_members_match_ids;
alter table public.expense_groups validate constraint expense_groups_text_bounds;
alter table public.expenses       validate constraint expenses_amount_splits_valid;
alter table public.expenses       validate constraint expenses_text_bounds;
alter table public.settlements    validate constraint settlements_amount_positive;
alter table public.settlements    validate constraint settlements_text_bounds;
alter table public.profiles       validate constraint profiles_text_bounds;

-- ── 4. profiles: no self-asserted admin flag or permissions ─────────────────
create or replace function public.guard_profiles()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  -- No JWT (postgres, service_role): maintenance may set them. A signed-in user may not.
  if (select auth.uid()) is not null then
    if tg_op = 'INSERT' then
      new."isAdmin" := false;
      new.permissions := '[]'::jsonb;
    else
      new."isAdmin" := old."isAdmin";
      new.permissions := old.permissions;
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_profiles() from public, anon, authenticated;

create trigger guard_profiles before insert or update on public.profiles
  for each row execute function public.guard_profiles();

-- ── 5. storage ──────────────────────────────────────────────────────────────
update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/avif']
 where id = 'receipts';

-- Room for one more object under this expense, or the path already exists (an
-- upsert replaces it). Invoker: it counts what the caller may see, which is every
-- object of an expense they can see.
create or replace function public.receipt_slot_available(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = p_name)
      or (select count(*) from storage.objects o
           where o.bucket_id = 'receipts'
             and (storage.foldername(o.name))[1] = 'expenses'
             and (storage.foldername(o.name))[2] = (storage.foldername(p_name))[2]) < 10;
$$;

revoke execute on function public.receipt_slot_available(text) from public, anon;
grant  execute on function public.receipt_slot_available(text) to authenticated;

alter policy receipts_expenses_insert on storage.objects
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = 'expenses'
    and public.can_see_expense((storage.foldername(name))[2])
    and public.receipt_slot_available(name)
  );

-- Does the caller share a group, event, accepted friendship, received request or a
-- visible expense/settlement with `other`? Mirrors find_profiles_by_ids, except that a
-- request the caller SENT does not count (a request by uuid must not unlock a stranger's
-- avatar). Answers only about the caller, so it is no membership oracle.
create or replace function public.shares_context_with(other text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (select (select auth.uid())::text as id)
  select (select id from me) is not null
     and (
       other = (select id from me)
       or exists (select 1 from public.friendships f
                   where f.users @> array[(select id from me), other]
                     and (f.status = 'accepted' or (f.status = 'pending' and f.requested_by <> (select id from me))))
       or exists (select 1 from public.expense_groups g where g.member_ids @> array[(select id from me), other])
       or exists (select 1 from public.events e         where e.member_ids @> array[(select id from me), other])
       or exists (select 1 from public.expenses x
                   where x.member_ids @> array[other]
                     and public.can_see_shared_row(x.member_ids, x.group_id, x.event_id))
       or exists (select 1 from public.settlements s
                   where s.member_ids @> array[other]
                     and public.can_see_shared_row(s.member_ids, s.group_id, s.event_id))
     );
$$;

revoke execute on function public.shares_context_with(text) from public, anon;
grant  execute on function public.shares_context_with(text) to authenticated;

alter policy receipts_avatars_select on storage.objects
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = 'avatars'
    and public.shares_context_with((storage.foldername(name))[2])
  );

-- migrate:down
-- Restores migrations 005 (guard), 007/012 (bucket, policies) and the schema of 017.
-- The normalisation of step (1) is a data fix and is not reversed. A forced
-- isAdmin/permissions value stays as it was written.
alter policy receipts_avatars_select on storage.objects
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = 'avatars');
drop function if exists public.shares_context_with(text);

alter policy receipts_expenses_insert on storage.objects
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = 'expenses'
    and public.can_see_expense((storage.foldername(name))[2])
  );
drop function if exists public.receipt_slot_available(text);

update storage.buckets set allowed_mime_types = array['image/*'] where id = 'receipts';

drop trigger if exists guard_profiles on public.profiles;
drop function if exists public.guard_profiles();

alter table public.profiles       drop constraint if exists profiles_text_bounds;
alter table public.settlements    drop constraint if exists settlements_text_bounds;
alter table public.settlements    drop constraint if exists settlements_amount_positive;
alter table public.expenses       drop constraint if exists expenses_text_bounds;
alter table public.expenses       drop constraint if exists expenses_amount_splits_valid;
alter table public.expense_groups drop constraint if exists expense_groups_text_bounds;
alter table public.expense_groups drop constraint if exists expense_groups_members_match_ids;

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

drop function if exists public.group_has_rows(text);
drop function if exists public.expense_splits_valid(numeric, jsonb);
drop function if exists public.group_members_match_ids(jsonb, text[]);
