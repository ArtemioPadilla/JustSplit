-- migrate:up
-- ============================================================================
-- B21s (pre-launch polish, ADR 0032): claim_app_invite() also removes the spent
-- invitation code from auth.users.raw_user_meta_data. Same signature, same
-- grants, same result; the only change is the scrub at the top.
-- ============================================================================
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

-- migrate:down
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
