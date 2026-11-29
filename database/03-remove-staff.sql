-- Keep the profile as a historical document actor after removing the Auth user.
alter table public.staff_profiles
  add column deleted_at timestamptz,
  add column auth_user_id uuid generated always as (
    case when deleted_at is null then user_id end
  ) stored;

alter table public.staff_profiles
  add constraint staff_profiles_live_auth_user_fkey foreign key (auth_user_id) references auth.users(id) on delete restrict,
  add constraint staff_profiles_deleted_inactive check (deleted_at is null or not active),
  drop constraint staff_profiles_user_id_fkey;

create index staff_profiles_live_auth_user on public.staff_profiles (auth_user_id) where auth_user_id is not null;

drop index public.staff_profiles_email;
create unique index staff_profiles_email on public.staff_profiles (lower(email)) where deleted_at is null;

alter policy staff_read on public.staff_profiles
using (
  deleted_at is null and
  (active and user_id = (select auth.uid()) or (select trackdoc_private.staff_role()) = 'admin')
);

create function trackdoc_private.remove_staff(target_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor public.staff_profiles;
  staff public.staff_profiles;
begin
  select * into actor from public.staff_profiles
  where user_id = auth.uid() and role = 'admin' and active
  for share;
  if not found then raise exception 'permission_denied' using errcode = '42501'; end if;
  if target_user_id = actor.user_id then raise exception 'self_delete' using errcode = '22023'; end if;

  select * into staff from public.staff_profiles where user_id = target_user_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if staff.deleted_at is not null then return jsonb_build_object('ok', true); end if;

  update public.staff_profiles
  set active = false, deleted_at = now(), email = ''
  where user_id = target_user_id;

  delete from auth.users where id = target_user_id;

  insert into public.audit_events (actor_id, actor_name, action, reason)
  values (actor.user_id, actor.full_name, 'member_delete', staff.full_name);

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function trackdoc_private.remove_staff(uuid) from public, anon, authenticated;
grant execute on function trackdoc_private.remove_staff(uuid) to authenticated;

create function public.trackdoc_remove_staff(target_user_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$
  select trackdoc_private.remove_staff(target_user_id);
$$;
revoke all on function public.trackdoc_remove_staff(uuid) from public, anon, authenticated;
grant execute on function public.trackdoc_remove_staff(uuid) to authenticated;

notify pgrst, 'reload schema';
