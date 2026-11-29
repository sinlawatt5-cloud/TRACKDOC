-- Keep the document-to-request mapping after a run discards its message payload.
create table trackdoc_private.line_document_delivery (
  document_id uuid not null references public.documents(id) on delete cascade,
  digest_day date not null,
  target text not null,
  part_number integer not null check (part_number >= 0),
  accepted_at timestamptz,
  primary key (document_id, digest_day, target),
  foreign key (digest_day, target) references trackdoc_private.line_digest_runs(digest_day, target) on delete cascade
);
create index line_document_delivery_part on trackdoc_private.line_document_delivery(digest_day, target, part_number);
alter table trackdoc_private.line_document_delivery enable row level security;
revoke all on table trackdoc_private.line_document_delivery from public, anon, authenticated;

create function trackdoc_private.record_line_document_delivery() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.parts is null and new.parts is not null and new.next_part = 0 then
    insert into trackdoc_private.line_document_delivery (document_id, digest_day, target, part_number)
    select d.id, new.digest_day, new.target, (p.ordinality - 1)::int
    from jsonb_array_elements(new.parts) with ordinality as p(payload, ordinality)
    cross join lateral jsonb_array_elements_text(
      case when jsonb_typeof(p.payload->'documentIds') = 'array' then p.payload->'documentIds' else '[]'::jsonb end
    ) as doc(id)
    join public.documents d on d.id = case when doc.id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then doc.id::uuid end
    on conflict (document_id, digest_day, target) do nothing;
  end if;
  if old.state = 'sending' and new.next_part = old.next_part + 1 then
    update trackdoc_private.line_document_delivery
    set accepted_at = new.updated_at
    where digest_day = new.digest_day and target = new.target and part_number = old.next_part and accepted_at is null;
  end if;
  return new;
end;
$$;
revoke all on function trackdoc_private.record_line_document_delivery() from public, anon, authenticated;
create trigger trackdoc_record_line_document_delivery
  after update of parts, next_part on trackdoc_private.line_digest_runs
  for each row execute function trackdoc_private.record_line_document_delivery();

create function trackdoc_private.read_line_document_delivery(ids uuid[], group_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor_role text := trackdoc_private.staff_role();
  result jsonb;
begin
  if actor_role is null then raise exception 'permission_denied' using errcode = '42501'; end if;
  if coalesce(cardinality(ids),0) > 50 then raise exception 'too_many_documents' using errcode = '22023'; end if;
  if group_id is not null and group_id !~ '^C[0-9a-f]{32}$' then
    raise exception 'invalid_line_group' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(to_jsonb(s)), '[]') into result
  from (
    select d.id, published.created_at as published_at, delivery.accepted_at, run.state,
      case when actor_role = 'admin' then run.error_code end as error_code
    from public.documents d
    cross join lateral (
      select a.created_at from public.audit_events a
      where a.document_id = d.id and a.action = 'publish'
      order by a.created_at asc limit 1
    ) published
    left join trackdoc_private.line_document_delivery delivery on delivery.document_id = d.id
      and delivery.digest_day = (published.created_at at time zone 'Asia/Bangkok')::date and delivery.target = group_id
    left join trackdoc_private.line_digest_runs run
      on run.digest_day = (published.created_at at time zone 'Asia/Bangkok')::date and run.target = group_id
    where d.id = any(ids) and d.trashed_at is null and d.status <> 'draft'
  ) s;
  return result;
end;
$$;

create function public.trackdoc_line_document_status(ids uuid[], group_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select trackdoc_private.read_line_document_delivery(ids, group_id);
$$;
revoke all on function trackdoc_private.read_line_document_delivery(uuid[],text),
  public.trackdoc_line_document_status(uuid[],text) from public, anon, authenticated;
grant execute on function trackdoc_private.read_line_document_delivery(uuid[],text),
  public.trackdoc_line_document_status(uuid[],text) to authenticated;

notify pgrst, 'reload schema';
