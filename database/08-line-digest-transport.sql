-- Permit the Edge Function to verify a narrowly scoped Trackdoc server credential.
create function trackdoc_private.line_transport_authorized(proof text) returns boolean
language sql stable security definer set search_path = '' as $$
  select length(proof) = 64 and exists (
    select 1 from trackdoc_private.line_digest_config
    where singleton and secret_digest = encode(sha256(convert_to(proof, 'UTF8')), 'hex')
  );
$$;
create function public.trackdoc_line_transport_authorized(proof text) returns boolean
language sql stable set search_path = '' as $$
  select trackdoc_private.line_transport_authorized(proof);
$$;
revoke all on function trackdoc_private.line_transport_authorized(text),
  public.trackdoc_line_transport_authorized(text) from public, anon, authenticated;
grant usage on schema trackdoc_private to service_role;
grant execute on function trackdoc_private.line_transport_authorized(text),
  public.trackdoc_line_transport_authorized(text) to service_role;
