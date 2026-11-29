-- Private ledger for the daily LINE summary. Run after 05-manage-documents.sql.
create table trackdoc_private.line_digest_config (
  singleton boolean primary key default true check (singleton),
  secret_digest text not null check (length(secret_digest) = 64)
);

create table trackdoc_private.line_digest_runs (
  digest_day date not null,
  target text not null,
  state text not null default 'retry' check (state in ('retry','sending','sent','empty','quota','failed')),
  lease uuid,
  leased_until timestamptz,
  total integer not null default 0,
  next_part integer not null default 0,
  parts jsonb,
  request_id text,
  error_code text,
  updated_at timestamptz not null default now(),
  primary key (digest_day, target)
);

alter table trackdoc_private.line_digest_config enable row level security;
alter table trackdoc_private.line_digest_runs enable row level security;
revoke all on trackdoc_private.line_digest_config, trackdoc_private.line_digest_runs from public, anon, authenticated;
create index audit_daily_publish on public.audit_events (created_at, document_id) where action = 'publish';

create function trackdoc_private.line_digest_worker(
  operation text, day date, group_id text, lock_id uuid, data jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  run trackdoc_private.line_digest_runs;
  entries jsonb;
  expected text;
  supplied text;
  local_now timestamp := statement_timestamp() at time zone 'Asia/Bangkok';
  new_state text;
begin
  select secret_digest into expected from trackdoc_private.line_digest_config where singleton;
  supplied := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb ->> 'x-trackdoc-digest-secret';
  if expected is null or supplied is null or
     encode(sha256(convert_to(supplied, 'UTF8')), 'hex') <> expected then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  if group_id is null or group_id !~ '^C[0-9a-f]{32}$' or
     day is distinct from local_now::date - 1 or lock_id is null then
    raise exception 'invalid_digest' using errcode = '22023';
  end if;

  if operation = 'claim' then
    if local_now::time < time '08:00' or local_now::time >= time '10:00' then
      return jsonb_build_object('state', 'outside_window');
    end if;
    insert into trackdoc_private.line_digest_runs (digest_day, target) values (day, group_id)
      on conflict do nothing;
    select * into run from trackdoc_private.line_digest_runs
      where digest_day = day and target = group_id for update;
    if run.state in ('sent','empty','quota','failed') then
      return jsonb_build_object('state', run.state);
    end if;
    if run.leased_until > now() then return jsonb_build_object('state', 'busy'); end if;
    update trackdoc_private.line_digest_runs
      set state = 'sending', lease = lock_id, leased_until = now() + interval '3 minutes', updated_at = now()
      where digest_day = day and target = group_id;
    if run.parts is null then
      select coalesce(jsonb_agg(to_jsonb(e) order by e.published_at, e.id), '[]') into entries
      from (
        select d.id, d.reference_no, d.customer, d.status, p.published_at,
          s.object_key as slip, f.object_key as envelope
        from (
          select document_id, min(created_at) as published_at from public.audit_events
          where action = 'publish'
            and created_at >= (day::timestamp at time zone 'Asia/Bangkok')
            and created_at < ((day + 1)::timestamp at time zone 'Asia/Bangkok')
          group by document_id
        ) p
        join public.documents d on d.id = p.document_id
        left join public.document_files s on s.document_id = d.id and s.kind = 'slip'
        left join public.document_files f on f.document_id = d.id and f.kind = 'envelope'
        where d.trashed_at is null and d.status <> 'draft'
      ) e;
    end if;
    return jsonb_build_object('state', 'claimed', 'entries', entries, 'parts', run.parts, 'nextPart', run.next_part);
  end if;

  select * into run from trackdoc_private.line_digest_runs
    where digest_day = day and target = group_id for update;
  if not found or run.lease is distinct from lock_id or run.leased_until <= now() then
    raise exception 'digest_lease_lost' using errcode = '40001';
  end if;
  if operation = 'prepare' and run.parts is null then
    if jsonb_typeof(data->'parts') is distinct from 'array' then
      raise exception 'invalid_digest_parts' using errcode = '22023';
    end if;
    update trackdoc_private.line_digest_runs set parts = data->'parts', total = (data->>'total')::integer
      where digest_day = day and target = group_id;
  elsif operation = 'accepted' and run.parts is not null and run.next_part < jsonb_array_length(run.parts) then
    update trackdoc_private.line_digest_runs set next_part = run.next_part + 1,
      request_id = left(data->>'requestId', 100), updated_at = now()
      where digest_day = day and target = group_id;
  elsif operation = 'finish' and data->>'state' in ('sent','empty','retry','quota','failed') then
    new_state := data->>'state';
    if new_state = 'sent' and (run.parts is null or run.next_part <> jsonb_array_length(run.parts)) then
      raise exception 'incomplete_digest' using errcode = '22023';
    end if;
    update trackdoc_private.line_digest_runs set state = new_state, lease = null, leased_until = null,
      error_code = left(data->>'errorCode', 64), updated_at = now(),
      parts = case when new_state in ('sent','empty') then null else parts end
      where digest_day = day and target = group_id;
  else
    raise exception 'invalid_digest_operation' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create function trackdoc_private.line_digest_history() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if trackdoc_private.staff_role() is distinct from 'admin' then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.digest_day desc, r.updated_at desc), '[]') into result
  from (
    select digest_day, state, total, next_part, error_code, updated_at
    from trackdoc_private.line_digest_runs order by digest_day desc, updated_at desc limit 10
  ) r;
  return result;
end;
$$;

create function public.trackdoc_line_digest(operation text, day date, group_id text, lock_id uuid, data jsonb)
returns jsonb language sql set search_path = '' as $$
  select trackdoc_private.line_digest_worker(operation, day, group_id, lock_id, data);
$$;
create function public.trackdoc_line_digest_history() returns jsonb
language sql stable set search_path = '' as $$
  select trackdoc_private.line_digest_history();
$$;
revoke all on function trackdoc_private.line_digest_worker(text,date,text,uuid,jsonb),
  trackdoc_private.line_digest_history(), public.trackdoc_line_digest(text,date,text,uuid,jsonb),
  public.trackdoc_line_digest_history() from public, anon, authenticated;
grant usage on schema trackdoc_private to anon;
grant execute on function trackdoc_private.line_digest_worker(text,date,text,uuid,jsonb),
  public.trackdoc_line_digest(text,date,text,uuid,jsonb) to anon;
grant execute on function trackdoc_private.line_digest_history(), public.trackdoc_line_digest_history() to authenticated;
