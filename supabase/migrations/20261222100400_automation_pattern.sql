-- Day 2: the shared automation pattern used by AUT-01 .. AUT-10.
--
-- Every automation run is one row in public.automation_runs, keyed by
-- (automation, event_key). That one table gives:
--   * logging       - status, attempts, payload, result, last error
--   * deduplication - the same event key never runs twice
--   * retry         - pg_cron re-dispatches failed runs; after max_retries
--                     the run is marked 'dead' and an admin task is created
--
-- A trigger starts an automation with:
--     perform automation.run('AUT-02', 'entity:' || new.id, jsonb_build_object('entity_id', new.id));
--
-- Handlers are registered in automation.handlers:
--   kind 'sql'  - target is a function name taking (run_id uuid) and returning jsonb;
--                 it runs in the same call, success/failure is recorded at once
--   kind 'http' - target is an Edge Function name; it is called through pg_net
--                 and must report back with public.automation_report(...)

create schema if not exists automation;
revoke all on schema automation from public, anon, authenticated;
grant usage on schema automation to service_role;

create type public.automation_status as enum ('pending', 'running', 'succeeded', 'failed', 'dead');

create table public.automation_runs (
  id             uuid primary key default gen_random_uuid(),
  automation     text not null,
  event_key      text not null,
  status         public.automation_status not null default 'pending',
  attempts       int not null default 0,
  max_retries    int not null default 3,
  payload        jsonb not null default '{}',
  result         jsonb,
  last_error     text,
  next_retry_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (automation, event_key)
);
create index automation_runs_retry_idx on public.automation_runs (next_retry_at)
  where status = 'failed';
create trigger automation_runs_updated_at before update on public.automation_runs
  for each row execute function public.set_updated_at();

alter table public.automation_runs enable row level security;
create policy "admin reads runs" on public.automation_runs
  for select to authenticated using (public.is_admin());

create table automation.handlers (
  automation   text primary key,
  kind         text not null check (kind in ('sql', 'http')),
  target       text not null,
  description  text
);

-- ---------------------------------------------------------------------------
-- Record the outcome of a run
-- ---------------------------------------------------------------------------
create or replace function automation.succeed(p_run uuid, p_result jsonb default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.automation_runs
     set status = 'succeeded', result = p_result, last_error = null, next_retry_at = null
   where id = p_run;
$$;

create or replace function automation.fail(p_run uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.automation_runs;
begin
  update public.automation_runs
     set status = case when attempts > max_retries then 'dead'::public.automation_status
                       else 'failed'::public.automation_status end,
         last_error = p_error,
         -- back off 5, 10, 15 minutes
         next_retry_at = now() + make_interval(mins => 5 * attempts)
   where id = p_run
  returning * into r;

  if r.status = 'dead' then
    insert into public.tasks (title, description, assignee_role, related_table, related_id)
    values (
      format('Automation %s failed after %s attempts', r.automation, r.attempts),
      format('Event %s. Last error: %s', r.event_key, r.last_error),
      'admin', 'automation_runs', r.id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Dispatch: run the registered handler for one run
-- ---------------------------------------------------------------------------
create or replace function automation.dispatch(p_run uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r        public.automation_runs;
  h        automation.handlers;
  v_result jsonb;
  v_url    text;
  v_key    text;
begin
  update public.automation_runs
     set status = 'running', attempts = attempts + 1
   where id = p_run and status in ('pending', 'failed')
  returning * into r;
  if not found then
    return; -- already running, finished or dead
  end if;

  select * into h from automation.handlers where automation = r.automation;
  if not found then
    perform automation.fail(p_run, format('No handler registered for %s', r.automation));
    return;
  end if;

  if h.kind = 'sql' then
    begin
      execute format('select %s($1)', h.target) into v_result using p_run;
      perform automation.succeed(p_run, v_result);
    exception when others then
      perform automation.fail(p_run, sqlerrm);
    end;
  else
    select value #>> '{}' into v_url from public.app_settings where key = 'functions_base_url';
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
    if v_url is null or v_key is null then
      perform automation.fail(p_run, 'functions_base_url setting or service_role_key vault secret missing');
      return;
    end if;
    perform net.http_post(
      url     := v_url || '/' || h.target,
      body    := jsonb_build_object('run_id', r.id, 'automation', r.automation,
                                    'event_key', r.event_key, 'payload', r.payload),
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'Authorization', 'Bearer ' || v_key)
    );
    -- stays 'running' until the Edge Function calls public.automation_report
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Entry point for triggers: log the event once, then dispatch it.
-- Returns the run id, or null when this event was already handled.
-- ---------------------------------------------------------------------------
create or replace function automation.run(p_automation text, p_event_key text, p_payload jsonb default '{}')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.automation_runs (automation, event_key, payload)
  values (p_automation, p_event_key, coalesce(p_payload, '{}'))
  on conflict (automation, event_key) do nothing
  returning id into v_id;

  if v_id is not null then
    perform automation.dispatch(v_id);
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Callback for http handlers (Edge Functions, service role only)
-- ---------------------------------------------------------------------------
create or replace function public.automation_report(
  p_run uuid, p_ok boolean, p_result jsonb default null, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_ok then
    perform automation.succeed(p_run, p_result);
  else
    perform automation.fail(p_run, coalesce(p_error, 'unknown error'));
  end if;
end;
$$;
revoke execute on function public.automation_report(uuid, boolean, jsonb, text) from public, anon, authenticated;
grant execute on function public.automation_report(uuid, boolean, jsonb, text) to service_role;

-- ---------------------------------------------------------------------------
-- Retry job (pg_cron, every 5 minutes)
-- ---------------------------------------------------------------------------
create or replace function automation.retry_failed()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id    uuid;
  v_count int := 0;
begin
  -- http runs that never reported back within 15 minutes count as failed
  for v_id in
    select id from public.automation_runs
     where status = 'running' and updated_at < now() - interval '15 minutes'
  loop
    perform automation.fail(v_id, 'timed out waiting for handler');
  end loop;

  for v_id in
    select id from public.automation_runs
     where status = 'failed' and next_retry_at <= now()
     order by next_retry_at
     limit 100
  loop
    perform automation.dispatch(v_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

select cron.schedule('automation-retry', '*/5 * * * *', 'select automation.retry_failed()');

-- ---------------------------------------------------------------------------
-- Self-test handler, used to verify the pattern (payload {"fail": true} fails)
-- ---------------------------------------------------------------------------
create or replace function automation.selftest(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
begin
  select payload into v_payload from public.automation_runs where id = p_run;
  if coalesce((v_payload ->> 'fail')::boolean, false) then
    raise exception 'selftest asked to fail';
  end if;
  return jsonb_build_object('ok', true, 'at', now());
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('SELFTEST', 'sql', 'automation.selftest', 'Verifies logging, dedupe and retry');

-- Service role (Edge Functions, scripts) may use the pattern directly
grant execute on all functions in schema automation to service_role;
grant select, insert, update on automation.handlers to service_role;
