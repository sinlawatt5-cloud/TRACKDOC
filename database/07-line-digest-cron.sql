-- Supabase Cron runs in UTC: 01:00 UTC is 08:00 in Bangkok.
-- Store trackdoc_line_digest_secret in Supabase Vault before applying.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'trackdoc-line-digest-bangkok',
  '*/5 1-2 * * *',
  $job$
    select net.http_post(
      url := 'https://trackdoc-dispatch-ledger.sinlawat-game.chatgpt.site/api/track/line/digest',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-trackdoc-digest-secret', secret.decrypted_secret),
      body := '{}'::jsonb,
      timeout_milliseconds := 150000
    )
    from vault.decrypted_secrets secret
    where secret.name = 'trackdoc_line_digest_secret';
    update trackdoc_private.line_digest_runs
      set state = 'failed', error_code = 'retry_window_expired', parts = null,
        lease = null, leased_until = null, updated_at = now()
      where digest_day < ((now() at time zone 'Asia/Bangkok')::date - 1)
        and state in ('retry','sending');
    update trackdoc_private.line_digest_runs set parts = null
      where digest_day < (now() at time zone 'Asia/Bangkok')::date - 1 and parts is not null;
  $job$
);
