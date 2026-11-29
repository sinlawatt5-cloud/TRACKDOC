-- Auth Admin sets app metadata within the creation transaction after inserting the Auth row.
-- Only Auth Admin can set raw_app_meta_data on new Auth users.
create or replace function trackdoc_private.provision_staff_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  provisioning jsonb := new.raw_app_meta_data->'trackdoc_staff_provisioning';
  actor public.staff_profiles;
  staff_name text;
  staff_role text;
begin
  if provisioning is null or exists (select 1 from public.staff_profiles where user_id = new.id) then return new; end if;

  select * into actor from public.staff_profiles
  where user_id = (provisioning->>'actor_id')::uuid and role = 'admin' and active
  for share;
  if not found then raise exception 'staff_admin_required' using errcode = '42501'; end if;

  staff_name := nullif(btrim(provisioning->>'name'), '');
  staff_role := provisioning->>'role';
  if staff_name is null or staff_role is null or staff_role not in ('cs', 'shipping', 'admin') then
    raise exception 'invalid_staff_profile' using errcode = '22023';
  end if;

  insert into public.staff_profiles (user_id, email, full_name, role)
  values (new.id, new.email, staff_name, staff_role);

  insert into public.audit_events (actor_id, actor_name, action, reason)
  values (actor.user_id, actor.full_name, 'member_add', staff_name);

  return new;
end;
$$;
revoke all on function trackdoc_private.provision_staff_profile() from public, anon, authenticated;

drop trigger trackdoc_provision_staff_profile on auth.users;

create trigger trackdoc_provision_staff_profile
after insert or update of raw_app_meta_data on auth.users
for each row
when (new.raw_app_meta_data ? 'trackdoc_staff_provisioning')
execute function trackdoc_private.provision_staff_profile();
