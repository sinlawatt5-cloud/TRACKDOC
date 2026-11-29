-- Support reversible document removal and admin-only change details.
alter table public.documents add column trashed_at timestamptz;

create table public.document_audit_details (
  event_id bigint primary key references public.audit_events(id) on delete restrict,
  details jsonb not null
);
alter table public.document_audit_details enable row level security;
revoke all on public.document_audit_details from public, anon, authenticated;
grant select on public.document_audit_details to authenticated;

alter policy document_read on public.documents
using ((select trackdoc_private.staff_role()) = 'admin' or
  ((select trackdoc_private.staff_role()) is not null and trashed_at is null and
   (status <> 'draft' or created_by = (select auth.uid()))));

create policy document_audit_detail_read on public.document_audit_details for select to authenticated
using ((select trackdoc_private.staff_role()) = 'admin');

create or replace function trackdoc_private.write_record(action text, document uuid, data jsonb) returns jsonb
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

notify pgrst, 'reload schema';
