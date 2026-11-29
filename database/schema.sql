-- Shared document queue for the Trackdoc staff application.

create schema trackdoc_private;
revoke all on schema trackdoc_private from public;
grant usage on schema trackdoc_private to authenticated;

create table trackdoc_private.file_configuration (
  singleton boolean primary key default true check (singleton),
  proof_digest text not null check (length(proof_digest) = 64)
);

create table public.staff_profiles (
  user_id uuid primary key references auth.users(id) on delete restrict,
  full_name text not null check (char_length(full_name) between 1 and 120),
  email text not null,
  role text not null check (role in ('cs', 'shipping', 'admin')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index staff_profiles_email on public.staff_profiles (lower(email));

create table public.documents (
  id uuid primary key,
  reference_no text not null unique default ('TD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
  customer text not null check (char_length(customer) between 1 and 160),
  carrier text not null check (char_length(carrier) between 1 and 100),
  tracking text not null default '' check (char_length(tracking) <= 100),
  sent_on date not null,
  expected_on date not null check (expected_on >= sent_on),
  notes text not null default '' check (char_length(notes) <= 1000),
  status text not null default 'draft' check (status in ('draft', 'pending', 'issue', 'received')),
  created_by uuid not null references public.staff_profiles(user_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  received_at timestamptz,
  received_by uuid references public.staff_profiles(user_id),
  trashed_at timestamptz
);
create index documents_queue on public.documents (status, expected_on, created_at);
create index documents_creator on public.documents (created_by, status);

create table public.document_files (
  document_id uuid not null references public.documents(id) on delete restrict,
  kind text not null check (kind in ('slip', 'envelope')),
  object_key text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp')),
  bytes integer not null check (bytes between 1 and 10485760),
  uploaded_at timestamptz not null default now(),
  primary key (document_id, kind)
);

create table public.audit_events (
  id bigint generated always as identity primary key,
  document_id uuid references public.documents(id) on delete restrict,
  actor_id uuid not null references public.staff_profiles(user_id),
  actor_name text not null,
  action text not null,
  reason text,
  created_at timestamptz not null default now(),
  member_change jsonb,
  constraint audit_member_change_event check (member_change is null or (document_id is null and action = 'member_update'))
);
create index audit_document_history on public.audit_events (document_id, created_at desc);

create table public.document_audit_details (
  event_id bigint primary key references public.audit_events(id) on delete restrict,
  details jsonb not null
);
alter table public.document_audit_details enable row level security;
revoke all on public.document_audit_details from public, anon, authenticated;
grant select on public.document_audit_details to authenticated;

alter table public.staff_profiles enable row level security;
alter table public.documents enable row level security;
alter table public.document_files enable row level security;
alter table public.audit_events enable row level security;
revoke all on public.staff_profiles, public.documents, public.document_files, public.audit_events from public, anon, authenticated;
grant select on public.staff_profiles, public.documents, public.document_files, public.audit_events to authenticated;

create function trackdoc_private.staff_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.staff_profiles where user_id = auth.uid() and active;
$$;
revoke all on function trackdoc_private.staff_role() from public;
grant execute on function trackdoc_private.staff_role() to authenticated;

create policy staff_read on public.staff_profiles for select to authenticated
using (active and user_id = (select auth.uid()) or (select trackdoc_private.staff_role()) = 'admin');
create policy document_read on public.documents for select to authenticated
using ((select trackdoc_private.staff_role()) = 'admin' or
  ((select trackdoc_private.staff_role()) is not null and trashed_at is null and
   (status <> 'draft' or created_by = (select auth.uid()))));
create policy file_read on public.document_files for select to authenticated
using (exists (select 1 from public.documents d where d.id = document_id));
create policy audit_read on public.audit_events for select to authenticated
using ((select trackdoc_private.staff_role()) = 'admin' or
  (document_id is not null and exists (select 1 from public.documents d where d.id = document_id)));

create policy document_audit_detail_read on public.document_audit_details for select to authenticated
using ((select trackdoc_private.staff_role()) = 'admin');

create function trackdoc_private.write_record(action text, document uuid, data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor public.staff_profiles;
  entry public.documents;
  prior_entry public.documents;
  event_id bigint;
  change_details jsonb;
  changed_fields jsonb;
  next_status text;
  event_reason text;
  target uuid;
  member_before public.staff_profiles;
  member_after public.staff_profiles;
  old_key text;
  file_kind text;
begin
  select * into actor from public.staff_profiles where user_id = auth.uid() and active for share;
  if not found then raise exception 'permission_denied' using errcode = '42501'; end if;

  if action = 'member_update' then
    if actor.role <> 'admin' then raise exception 'permission_denied' using errcode = '42501'; end if;
    target := (data->>'id')::uuid;
    if target = actor.user_id then raise exception 'self_change' using errcode = '22023'; end if;
    event_reason := nullif(btrim(data->>'reason'), '');
    if event_reason is null or char_length(event_reason) > 500 then raise exception 'reason_required' using errcode = '22023'; end if;
    select * into member_before from public.staff_profiles where user_id = target for no key update;
    if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
    update public.staff_profiles set role = data->>'role', active = (data->>'active')::boolean where user_id = target
    returning * into member_after;
    insert into public.audit_events (actor_id, actor_name, action, reason, member_change) values
      (actor.user_id, actor.full_name, action, event_reason, jsonb_build_object(
        'account', jsonb_build_object('user_id', member_before.user_id, 'full_name', member_before.full_name, 'email', member_before.email),
        'before', jsonb_build_object('role', member_before.role, 'active', member_before.active),
        'after', jsonb_build_object('role', member_after.role, 'active', member_after.active)
      ));
    return jsonb_build_object('id', target);
  end if;

  if action = 'member_add' then
    if actor.role <> 'admin' then raise exception 'permission_denied' using errcode = '42501'; end if;
    target := (data->>'id')::uuid;
    insert into public.staff_profiles (user_id, full_name, email, role)
    select id, data->>'name', email, data->>'role'
    from auth.users where id = target and lower(email) = lower(data->>'email')
    on conflict (user_id) do nothing;
    if found then
      insert into public.audit_events (actor_id, actor_name, action, reason) values
        (actor.user_id, actor.full_name, action, data->>'name');
    elsif not exists (select 1 from public.staff_profiles where user_id = target) then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    return jsonb_build_object('id', target);
  end if;

  if action = 'draft' then
    if actor.role not in ('cs','admin') then raise exception 'permission_denied' using errcode = '42501'; end if;
    insert into public.documents (id, customer, carrier, tracking, sent_on, expected_on, notes, created_by)
    values (document, data->>'customer', data->>'carrier', coalesce(data->>'tracking',''), (data->>'sent_on')::date,
      (data->>'expected_on')::date, coalesce(data->>'notes',''), actor.user_id)
    on conflict (id) do nothing;
  end if;

  select * into entry from public.documents where id = document for update;
  if not found or (entry.status = 'draft' and entry.created_by <> actor.user_id and actor.role <> 'admin') then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if action in ('trash', 'restore') then
    if actor.role <> 'admin' or entry.status = 'draft' then
      raise exception 'permission_denied' using errcode = '42501';
    end if;
    if (action = 'trash') = (entry.trashed_at is not null) then return to_jsonb(entry); end if;
    event_reason := nullif(btrim(data->>'reason'), '');
    if (action = 'trash' and event_reason is null) or char_length(event_reason) > 500 then
      raise exception 'reason_required' using errcode = '22023';
    end if;
    update public.documents set trashed_at = case when action = 'trash' then now() end, updated_at = now()
    where id = document returning * into entry;
    change_details := jsonb_build_object('reference_no', entry.reference_no);
  elsif entry.trashed_at is not null then
    raise exception 'not_found' using errcode = 'P0002';
  elsif action = 'draft' then
    if entry.created_by <> actor.user_id then raise exception 'permission_denied' using errcode = '42501'; end if;
    if entry.status = 'draft' then
      update public.documents set customer = data->>'customer', carrier = data->>'carrier',
        tracking = coalesce(data->>'tracking',''), sent_on = (data->>'sent_on')::date, expected_on = (data->>'expected_on')::date,
        notes = coalesce(data->>'notes',''), updated_at = now() where id = document returning * into entry;
    end if;
    return to_jsonb(entry);
  elsif action in ('attach', 'replace_evidence') then
    if not exists (select 1 from trackdoc_private.file_configuration where proof_digest =
      encode(sha256(convert_to(coalesce(current_setting('request.headers', true), '{}')::jsonb->>'x-trackdoc-file-proof', 'UTF8')), 'hex')) then
      raise exception 'permission_denied' using errcode = '42501';
    end if;
    if action = 'attach' then
      if actor.role not in ('cs','admin') or entry.status <> 'draft' then
        raise exception 'permission_denied' using errcode = '42501';
      end if;
    else
      if actor.role <> 'admin' or entry.status = 'draft' then
        raise exception 'permission_denied' using errcode = '42501';
      end if;
      event_reason := nullif(btrim(data->>'reason'), '');
      if (entry.status = 'received' and event_reason is null) or char_length(event_reason) > 500 then
        raise exception 'reason_required' using errcode = '22023';
      end if;
    end if;
    file_kind := data->>'kind';
    if file_kind is null or file_kind not in ('slip', 'envelope') or
      coalesce(data->>'object_key','') !~ ('^evidence/' || document::text || '/' || file_kind || '/[a-f0-9-]{36}$') then
      raise exception 'invalid_file' using errcode = '22023';
    end if;
    select f.object_key into old_key from public.document_files f where f.document_id = document and f.kind = data->>'kind';
    insert into public.document_files (document_id, kind, object_key, mime_type, bytes)
    values (document, data->>'kind', data->>'object_key', data->>'mime_type', (data->>'bytes')::integer)
    on conflict (document_id, kind) do update set object_key = excluded.object_key, mime_type = excluded.mime_type,
      bytes = excluded.bytes, uploaded_at = now();
    if old_key is distinct from data->>'object_key' then
      if action = 'attach' then event_reason := file_kind; end if;
      insert into public.audit_events (document_id, actor_id, actor_name, action, reason)
      values (document, actor.user_id, actor.full_name, action, event_reason) returning id into event_id;
      if action = 'replace_evidence' then
        insert into public.document_audit_details (event_id, details)
        values (event_id, jsonb_build_object('reference_no', entry.reference_no, 'evidence',
          jsonb_build_object('kind', file_kind, 'replaced', old_key is not null)));
        update public.documents set updated_at = now() where id = document;
      end if;
    end if;
    return jsonb_build_object('old_key', old_key);
  elsif action = 'publish' then
    if actor.role not in ('cs','admin') or (actor.role = 'cs' and entry.created_by <> actor.user_id) then
      raise exception 'permission_denied' using errcode = '42501';
    end if;
    if entry.status <> 'draft' then return to_jsonb(entry); end if;
    if (select count(*) from public.document_files f where f.document_id = document) <> 2 then
      raise exception 'files_required' using errcode = '22023';
    end if;
    update public.documents set status = 'pending', updated_at = now() where id = document returning * into entry;
  elsif action = 'edit' then
    if actor.role not in ('cs','admin') or entry.status = 'draft' or (entry.status = 'received' and actor.role <> 'admin') then
      raise exception 'permission_denied' using errcode = '42501';
    end if;
    event_reason := nullif(btrim(data->>'reason'), '');
    if entry.status = 'received' and (event_reason is null or char_length(event_reason) > 500) then
      raise exception 'reason_required' using errcode = '22023';
    end if;
    prior_entry := entry;
    update public.documents set customer = data->>'customer', carrier = data->>'carrier',
      tracking = coalesce(data->>'tracking',''), sent_on = (data->>'sent_on')::date, expected_on = (data->>'expected_on')::date,
      notes = coalesce(data->>'notes',''), updated_at = now() where id = document returning * into entry;
    select coalesce(jsonb_agg(jsonb_build_object('field', field, 'before', before_value, 'after', after_value) order by position), '[]'::jsonb)
    into changed_fields
    from (values
      (1, 'customer', prior_entry.customer, entry.customer),
      (2, 'carrier', prior_entry.carrier, entry.carrier),
      (3, 'tracking', prior_entry.tracking, entry.tracking),
      (4, 'sent_on', prior_entry.sent_on::text, entry.sent_on::text),
      (5, 'notes', prior_entry.notes, entry.notes)
    ) as changes(position, field, before_value, after_value)
    where before_value is distinct from after_value;
    if changed_fields = '[]'::jsonb then return to_jsonb(entry); end if;
    change_details := jsonb_build_object('reference_no', entry.reference_no, 'fields', changed_fields);
  elsif action = 'status' then
    if actor.role not in ('shipping','admin') then raise exception 'permission_denied' using errcode = '42501'; end if;
    next_status := data->>'status';
    if next_status is null or next_status not in ('pending', 'issue', 'received') or entry.status = 'draft' then
      raise exception 'invalid_status' using errcode = '22023';
    end if;
    if entry.status = next_status then return to_jsonb(entry); end if;
    event_reason := nullif(btrim(data->>'reason'), '');
    if (next_status in ('pending','issue') or entry.status = 'received') and
      (event_reason is null or char_length(event_reason) > 500) then
      raise exception 'reason_required' using errcode = '22023';
    end if;
    if entry.status = 'received' and (actor.role <> 'admin' or next_status <> 'pending') then
      raise exception 'permission_denied' using errcode = '42501';
    end if;
    update public.documents set status = next_status, updated_at = now(),
      received_at = case when next_status = 'received' then now() end,
      received_by = case when next_status = 'received' then actor.user_id end
    where id = document returning * into entry;
    action := next_status;
  else
    raise exception 'invalid_action' using errcode = '22023';
  end if;

  insert into public.audit_events (document_id, actor_id, actor_name, action, reason)
  values (document, actor.user_id, actor.full_name, action, event_reason) returning id into event_id;
  if change_details is not null then
    insert into public.document_audit_details (event_id, details) values (event_id, change_details);
  end if;
  return to_jsonb(entry);
end;
$$;
revoke all on function trackdoc_private.write_record(text,uuid,jsonb) from public;
grant execute on function trackdoc_private.write_record(text,uuid,jsonb) to authenticated;

create function public.trackdoc_write(action text, document uuid, data jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
  select trackdoc_private.write_record(action, document, data);
$$;
revoke all on function public.trackdoc_write(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.trackdoc_write(text,uuid,jsonb) to authenticated;

