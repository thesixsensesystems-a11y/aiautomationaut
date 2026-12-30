-- Day 9: finance applications, the finance gateway (AUT-07) and provider
-- status updates (AUT-08). Financing is SIMULATED: the Mock Provider decides
-- with test rules; the platform itself never makes a credit decision.
--
--   finance_applications      one open application per customer case, so
--                             every user has an own application: self-funding
--                             or financing, requested amount, consent, documents
--   statuses                  draft, submitted, documents_missing, under_review,
--                             approved_in_simulation, declined_in_simulation,
--                             cancelled
--   save / submit / cancel    the customer's own application (RPCs only)
--   AUT-07                    on submit (financing): database trigger, then
--                             pg_net posts the application to the Mock
--                             Provider (Edge Function mock-provider). Only the
--                             data a provider needs: no name, email or phone.
--   AUT-08                    the provider calls the finance-webhook Edge
--                             Function; finance_webhook_receive checks the
--                             HMAC signature (secret in Vault), drops replays
--                             and duplicates, and AUT-08 applies the status
--   simulate_provider_status  admin: ask the Mock Provider to send any status

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('mock_provider', '{"required_documents": ["quote", "income_proof"], "decline_above": 300000, "delay_seconds": 2}',
   'Test rules of the Mock Provider: documents it requires (else documents_missing), amounts above decline_above are declined, the rest approved; delay_seconds between its status updates.')
on conflict (key) do nothing;

-- The shared secret the provider signs its status updates with
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'finance_webhook_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'finance_webhook_secret',
                                'HMAC secret of the finance provider webhook (AUT-08)');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Documents: proof of income for financing
-- ---------------------------------------------------------------------------
alter table public.documents drop constraint documents_doc_type_check;
alter table public.documents
  add constraint documents_doc_type_check
    check (doc_type in ('energy_bill', 'floor_plan', 'photo', 'quote', 'income_proof', 'other'));

-- ---------------------------------------------------------------------------
-- Finance applications
-- ---------------------------------------------------------------------------
alter table public.finance_applications
  add column funding_type      text not null default 'financing' check (funding_type in ('self_funding', 'financing')),
  add column requested_amount  numeric check (requested_amount >= 0),
  add column currency          text not null default 'ILS',
  add column note              text check (length(note) <= 2000),
  add column created_by        uuid references auth.users (id) default auth.uid(),
  add column consent_id        uuid references public.consents (id),
  add column submission_count  int not null default 0,
  add column status_message    text,
  add column decided_at        timestamptz;

alter table public.finance_applications
  add constraint finance_applications_status_check check (status in (
    'draft', 'submitted', 'documents_missing', 'under_review',
    'approved_in_simulation', 'declined_in_simulation', 'cancelled'));

-- one open application per customer case (= per user and unit)
create unique index finance_applications_one_open
  on public.finance_applications (customer_case_id) where status <> 'cancelled';
create index finance_applications_case_idx on public.finance_applications (customer_case_id);

alter table public.finance_status_events
  add column source   text not null default 'system' check (source in ('customer', 'provider', 'admin', 'system')),
  add column message  text;
create index finance_status_events_app_idx on public.finance_status_events (application_id, received_at);

-- Only the functions below write applications
drop policy "customer creates own application" on public.finance_applications;
revoke insert, update, delete on public.finance_applications from authenticated, anon;
revoke insert, update, delete on public.finance_status_events from authenticated, anon;

-- Every status change is kept, with who caused it
create or replace function automation.on_finance_status_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.finance_status_events (application_id, status, source, message, raw)
    values (new.id, new.status,
            coalesce(nullif(current_setting('app.finance_source', true), ''), 'system'),
            nullif(current_setting('app.finance_message', true), ''),
            coalesce(nullif(current_setting('app.finance_raw', true), '')::jsonb, '{}'));
  end if;
  return null;
end;
$$;
create trigger finance_applications_status_event
  after insert or update of status on public.finance_applications
  for each row execute function automation.on_finance_status_changed();

-- ---------------------------------------------------------------------------
-- What the customer's form needs
-- ---------------------------------------------------------------------------
create or replace function public.finance_defaults(p_customer_case_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_fin  jsonb := coalesce((select value from public.app_settings where key = 'financing'), '{}');
  v_mock jsonb := coalesce((select value from public.app_settings where key = 'mock_provider'), '{}');
  v_prop public.proposals;
begin
  if not public.can_access_customer_case(p_customer_case_id) then
    raise exception 'Not your customer case' using errcode = '42501';
  end if;
  select * into v_prop from public.proposals
   where customer_case_id = p_customer_case_id and status = 'accepted'
   order by version desc limit 1;
  return jsonb_build_object(
    'currency',           coalesce(v_fin ->> 'currency', 'ILS'),
    'average_amount',     (v_fin ->> 'average_amount')::numeric,
    'min_amount',         (v_fin ->> 'min_amount')::numeric,
    'max_amount',         (v_fin ->> 'max_amount')::numeric,
    'required_documents', coalesce(v_mock -> 'required_documents', '[]'),
    'accepted_proposal_id', v_prop.id,
    'accepted_price',     v_prop.total_price,
    -- a suggestion only: the customer always enters the amount of this application
    'suggested_amount',   coalesce(v_prop.total_price, (v_fin ->> 'average_amount')::numeric));
end;
$$;

-- ---------------------------------------------------------------------------
-- The customer's own application
-- ---------------------------------------------------------------------------
create or replace function automation.own_application(p_id uuid)
returns public.finance_applications
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_app public.finance_applications;
begin
  select fa.* into v_app
    from public.finance_applications fa
    join public.customer_cases cc on cc.id = fa.customer_case_id
   where fa.id = p_id and cc.customer_id = auth.uid()
     for update of fa;
  if v_app.id is null then
    raise exception 'Not your application' using errcode = '42501';
  end if;
  return v_app;
end;
$$;

-- Creates the draft, or changes the open draft / documents_missing application
create or replace function public.save_finance_application(
  p_customer_case_id uuid,
  p_funding_type     text,
  p_requested_amount numeric default null,
  p_note             text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_fin    jsonb := coalesce((select value from public.app_settings where key = 'financing'), '{}');
  v_amount numeric := p_requested_amount;
  v_app    public.finance_applications;
  v_prop   uuid;
begin
  if not exists (select 1 from public.customer_cases
                  where id = p_customer_case_id and customer_id = auth.uid()) then
    raise exception 'Not your customer case' using errcode = '42501';
  end if;
  if p_funding_type not in ('self_funding', 'financing') then
    raise exception 'Choose self-funding or financing';
  end if;
  if p_funding_type = 'financing' then
    if v_amount is null or v_amount <= 0 then
      raise exception 'Enter the amount you want to finance';
    end if;
    if v_amount < coalesce((v_fin ->> 'min_amount')::numeric, 0)
       or v_amount > coalesce((v_fin ->> 'max_amount')::numeric, v_amount) then
      raise exception 'The amount must be between % and % %',
        v_fin ->> 'min_amount', v_fin ->> 'max_amount', coalesce(v_fin ->> 'currency', '');
    end if;
  else
    v_amount := null;
  end if;
  if length(p_note) > 2000 then
    raise exception 'The note is too long';
  end if;

  select id into v_prop from public.proposals
   where customer_case_id = p_customer_case_id and status = 'accepted' order by version desc limit 1;

  select * into v_app from public.finance_applications
   where customer_case_id = p_customer_case_id and status <> 'cancelled'
     for update;

  if v_app.id is null then
    perform set_config('app.finance_source', 'customer', true);
    insert into public.finance_applications
      (customer_case_id, proposal_id, funding_type, requested_amount, currency, note)
    values (p_customer_case_id, v_prop, p_funding_type, v_amount, coalesce(v_fin ->> 'currency', 'ILS'),
            nullif(btrim(p_note), ''))
    returning * into v_app;
    perform set_config('app.finance_source', '', true);
    return v_app.id;
  end if;

  if v_app.status not in ('draft', 'documents_missing') then
    raise exception 'This application has been submitted and can no longer be changed';
  end if;
  update public.finance_applications
     set funding_type = p_funding_type, requested_amount = v_amount, note = nullif(btrim(p_note), ''),
         proposal_id = coalesce(v_prop, proposal_id)
   where id = v_app.id;
  return v_app.id;
end;
$$;

-- Submits the application. Financing needs the finance consent; AUT-07 then
-- sends it to the provider. Self-funding only records the choice.
create or replace function public.submit_finance_application(p_id uuid, p_consent_text_id uuid default null)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_app     public.finance_applications := automation.own_application(p_id);
  v_consent uuid;
begin
  if v_app.status not in ('draft', 'documents_missing') then
    raise exception 'Only a draft (or an application with missing documents) can be submitted';
  end if;

  if v_app.funding_type = 'financing' then
    if not exists (select 1 from public.consent_texts t
                    where t.id = p_consent_text_id and t.active and t.consent_type = 'finance_application') then
      raise exception 'Please accept the financing consent text';
    end if;
    insert into public.consents (customer_case_id, user_id, consent_text_id)
    values (v_app.customer_case_id, auth.uid(), p_consent_text_id)
    returning id into v_consent;
  end if;

  perform set_config('app.finance_source', 'customer', true);
  perform set_config('app.finance_message',
    case when v_app.funding_type = 'financing' then 'Submitted to the financing provider (simulation)'
         else 'Self-funding chosen' end, true);
  update public.finance_applications
     set status = 'submitted', submitted_at = now(), submission_count = submission_count + 1,
         consent_id = coalesce(v_consent, consent_id), status_message = null
   where id = v_app.id;
  perform set_config('app.finance_source', '', true);
  perform set_config('app.finance_message', '', true);
  return 'submitted';
end;
$$;

-- The customer (or the admin) withdraws an application that is not decided yet
create or replace function public.cancel_finance_application(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_app public.finance_applications;
begin
  if public.is_admin() then
    select * into v_app from public.finance_applications where id = p_id for update;
  else
    v_app := automation.own_application(p_id);
  end if;
  if v_app.id is null then
    raise exception 'Application not found';
  end if;
  if v_app.status in ('approved_in_simulation', 'declined_in_simulation', 'cancelled') then
    raise exception 'This application is already decided or cancelled';
  end if;
  perform set_config('app.finance_source', case when public.is_admin() then 'admin' else 'customer' end, true);
  perform set_config('app.finance_message', 'Cancelled', true);
  update public.finance_applications set status = 'cancelled', decided_at = now() where id = v_app.id;
  update public.tasks set status = 'done'
   where related_table = 'customer_cases' and related_id = v_app.customer_case_id
     and status = 'open' and title like 'Financing:%';
  perform set_config('app.finance_source', '', true);
  perform set_config('app.finance_message', '', true);
end;
$$;

-- ===========================================================================
-- AUT-07: send a submitted financing application to the provider
-- ===========================================================================
insert into automation.handlers (automation, kind, target, description)
values ('AUT-07', 'http', 'mock-provider', 'Sends a submitted financing application to the (mock) financing provider')
on conflict (automation) do update set kind = excluded.kind, target = excluded.target, description = excluded.description;

-- What the provider gets: no name, email or phone of the customer
create or replace function automation.finance_request(p_app public.finance_applications)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'application_id',   p_app.id,
    'submission',       p_app.submission_count,
    'case_number',      c.case_number,
    'customer_case_id', p_app.customer_case_id,
    'requested_amount', p_app.requested_amount,
    'currency',         p_app.currency,
    'documents',        coalesce((select jsonb_agg(distinct d.doc_type) from public.documents d
                                   where d.customer_case_id = p_app.customer_case_id), '[]'),
    'callback',         'finance-webhook')
    from public.customer_cases cc
    left join public.cases c on c.id = cc.case_id
   where cc.id = p_app.customer_case_id;
$$;

create or replace function automation.on_finance_submitted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cc     public.customer_cases;
  v_name   text;
  v_hours  int;
begin
  select * into v_cc from public.customer_cases where id = new.customer_case_id;
  select coalesce(p.full_name, p.email) into v_name from public.profiles p where p.id = v_cc.customer_id;

  perform set_config('app.status_note', 'Automatic: financing application submitted', true);
  update public.customer_cases set status = 'financing' where id = v_cc.id and status <> 'financing';
  perform set_config('app.status_note', '', true);

  if new.funding_type = 'financing' then
    perform automation.run('AUT-07', format('finance_submit:%s:%s', new.id, new.submission_count),
                           automation.finance_request(new));
  elsif v_cc.partner_id is not null then
    select (value #>> '{}')::int into v_hours from public.app_settings where key = 'inquiry_due_hours';
    insert into public.tasks (title, description, assignee_role, partner_id, related_table, related_id, due_at)
    values (format('Financing: %s chose self-funding', v_name),
            'The customer pays without financing. Agree the next steps with the customer.',
            'partner', v_cc.partner_id, 'customer_cases', v_cc.id,
            now() + make_interval(hours => coalesce(v_hours, 48)));
  end if;
  return null;
end;
$$;
create trigger finance_applications_submitted
  after update of status on public.finance_applications
  for each row
  when (new.status = 'submitted' and old.status is distinct from 'submitted')
  execute function automation.on_finance_submitted();

-- ===========================================================================
-- AUT-08: a status update from the provider
-- ===========================================================================
-- Called by the finance-webhook Edge Function with the raw body and its
-- signature. Checks the signature and age, logs the event once (event_id is
-- the dedupe key) and lets AUT-08 apply it. Service role only.
create or replace function public.finance_webhook_receive(p_body text, p_signature text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_secret text;
  v_event  jsonb;
  v_sent   timestamptz;
  v_run    uuid;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'finance_webhook_secret';
  if v_secret is null then
    raise exception 'finance_webhook_secret missing in Vault';
  end if;
  if p_signature is null
     or lower(p_signature) <> encode(extensions.hmac(convert_to(p_body, 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'), 'hex') then
    return jsonb_build_object('accepted', false, 'error', 'bad signature');
  end if;

  begin
    v_event := p_body::jsonb;
    v_sent := (v_event ->> 'sent_at')::timestamptz;
  exception when others then
    return jsonb_build_object('accepted', false, 'error', 'malformed event');
  end;
  if coalesce(v_event ->> 'event_id', '') = '' or v_event ->> 'application_id' is null
     or v_event ->> 'status' is null or v_sent is null then
    return jsonb_build_object('accepted', false, 'error', 'event_id, application_id, status and sent_at are required');
  end if;
  if v_sent < now() - interval '10 minutes' or v_sent > now() + interval '2 minutes' then
    return jsonb_build_object('accepted', false, 'error', 'event too old or from the future');
  end if;

  v_run := automation.run('AUT-08', 'provider_event:' || (v_event ->> 'event_id'), v_event);
  if v_run is null then
    return jsonb_build_object('accepted', true, 'duplicate', true);
  end if;
  return jsonb_build_object('accepted', true, 'run_id', v_run,
    'status', (select status from public.automation_runs where id = v_run));
end;
$$;
revoke execute on function public.finance_webhook_receive(text, text) from public, anon, authenticated;
grant execute on function public.finance_webhook_receive(text, text) to service_role;

create or replace function automation.aut08_finance_status(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e        jsonb := (select payload from public.automation_runs where id = p_run);
  v_status text := e ->> 'status';
  v_app    public.finance_applications;
  v_cc     public.customer_cases;
  v_name   text;
  v_hours  int;
  v_title  text;
  v_ack    int := 0;
begin
  if v_status not in ('under_review', 'documents_missing', 'approved_in_simulation', 'declined_in_simulation') then
    raise exception 'Unknown provider status: %', v_status;
  end if;
  select * into v_app from public.finance_applications where id = (e ->> 'application_id')::uuid for update;
  if v_app.id is null then
    raise exception 'Unknown application %', e ->> 'application_id';
  end if;

  -- the provider's first answer to a submission completes that AUT-07 run
  if e ->> 'request_id' is not null then
    update public.automation_runs
       set status = 'succeeded', last_error = null, next_retry_at = null,
           result = jsonb_build_object('provider_ref', e ->> 'provider_ref', 'acknowledged_at', now())
     where id = (e ->> 'request_id')::uuid and automation = 'AUT-07' and status in ('running', 'failed');
    get diagnostics v_ack = row_count;
  end if;

  -- an update for an earlier submission, or for a decided application, changes nothing
  if coalesce((e ->> 'submission')::int, v_app.submission_count) < v_app.submission_count
     or v_app.status not in ('submitted', 'under_review', 'documents_missing') then
    insert into public.finance_status_events (application_id, status, source, message, raw)
    values (v_app.id, v_status, 'provider', 'Ignored: ' || case when v_app.status in ('draft', 'submitted', 'under_review', 'documents_missing')
                                                             then 'update for an earlier submission'
                                                             else 'application is already ' || v_app.status end, e);
    return jsonb_build_object('applied', false, 'application_status', v_app.status, 'acknowledged', v_ack > 0);
  end if;
  if v_status = v_app.status then
    return jsonb_build_object('applied', false, 'application_status', v_app.status, 'acknowledged', v_ack > 0);
  end if;

  perform set_config('app.finance_source', 'provider', true);
  perform set_config('app.finance_message', e ->> 'message', true);
  perform set_config('app.finance_raw', e::text, true);
  update public.finance_applications
     set status = v_status,
         provider_ref = coalesce(e ->> 'provider_ref', provider_ref),
         status_message = e ->> 'message',
         decided_at = case when v_status in ('approved_in_simulation', 'declined_in_simulation') then now() end
   where id = v_app.id;
  perform set_config('app.finance_source', '', true);
  perform set_config('app.finance_message', '', true);
  perform set_config('app.finance_raw', '', true);

  -- the partner follows up: one open financing task per application
  select * into v_cc from public.customer_cases where id = v_app.customer_case_id;
  select coalesce(p.full_name, p.email) into v_name from public.profiles p where p.id = v_cc.customer_id;
  update public.tasks set status = 'done'
   where related_table = 'customer_cases' and related_id = v_cc.id and status = 'open' and title like 'Financing:%';
  v_title := case v_status
    when 'documents_missing'      then format('Financing: documents missing for %s', v_name)
    when 'approved_in_simulation' then format('Financing: approved in simulation for %s', v_name)
    when 'declined_in_simulation' then format('Financing: declined in simulation for %s', v_name)
  end;
  if v_title is not null and v_cc.partner_id is not null then
    select (value #>> '{}')::int into v_hours from public.app_settings where key = 'inquiry_due_hours';
    insert into public.tasks (title, description, assignee_role, partner_id, related_table, related_id, due_at)
    values (v_title,
            concat_ws(E'\n', 'Provider message: ' || (e ->> 'message'),
                      'Simulation only: no real credit decision was made.'),
            'partner', v_cc.partner_id, 'customer_cases', v_cc.id,
            now() + make_interval(hours => coalesce(v_hours, 48)));
  end if;

  return jsonb_build_object('applied', true, 'application_status', v_status, 'acknowledged', v_ack > 0);
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-08', 'sql', 'automation.aut08_finance_status', 'Applies a status update from the financing provider')
on conflict (automation) do update set kind = excluded.kind, target = excluded.target, description = excluded.description;

-- The secret for the Mock Provider (it signs with it). Service role only.
create or replace function public.mock_provider_secret()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'finance_webhook_secret';
$$;
revoke execute on function public.mock_provider_secret() from public, anon, authenticated;
grant execute on function public.mock_provider_secret() to service_role;

-- Admin: ask the Mock Provider to send a status, to demo every response
create or replace function public.simulate_provider_status(p_id uuid, p_status text, p_message text default null)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_app public.finance_applications;
  v_url text;
  v_key text;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can simulate provider updates' using errcode = '42501';
  end if;
  if p_status not in ('under_review', 'documents_missing', 'approved_in_simulation', 'declined_in_simulation') then
    raise exception 'Choose under_review, documents_missing, approved_in_simulation or declined_in_simulation';
  end if;
  select * into v_app from public.finance_applications where id = p_id;
  if v_app.id is null or v_app.funding_type <> 'financing' or v_app.submission_count = 0 then
    raise exception 'Only a submitted financing application can get provider updates';
  end if;
  select value #>> '{}' into v_url from public.app_settings where key = 'functions_base_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
  if v_url is null or v_key is null then
    raise exception 'functions_base_url setting or service_role_key vault secret missing';
  end if;
  return net.http_post(
    url     := v_url || '/mock-provider',
    body    := jsonb_build_object('simulate', jsonb_build_object(
                 'application_id', v_app.id, 'submission', v_app.submission_count,
                 'provider_ref', v_app.provider_ref, 'status', p_status,
                 'message', coalesce(nullif(btrim(p_message), ''), 'Simulated by the admin'))),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key));
end;
$$;

-- ---------------------------------------------------------------------------
-- Overview for partner and admin lists (security_invoker: RLS applies)
-- ---------------------------------------------------------------------------
create view public.finance_application_overview
with (security_invoker = true) as
select
  fa.id,
  fa.customer_case_id,
  fa.status,
  fa.funding_type,
  fa.requested_amount,
  fa.currency,
  fa.provider_ref,
  fa.status_message,
  fa.submission_count,
  fa.submitted_at,
  fa.decided_at,
  fa.created_at,
  fa.updated_at,
  c.case_number,
  coalesce(s.name, 'Unit ' || s.external_ref) as unit_name,
  e.name as entity_name,
  coalesce(pr.full_name, pr.email) as customer_name,
  pa.name as partner_name,
  cc.partner_id
from public.finance_applications fa
join public.customer_cases cc on cc.id = fa.customer_case_id
join public.entities e on e.id = cc.entity_id
left join public.subunits s on s.id = cc.subunit_id
left join public.cases c on c.id = cc.case_id
left join public.profiles pr on pr.id = cc.customer_id
left join public.partners pa on pa.id = cc.partner_id;

grant select on public.finance_application_overview to authenticated;

revoke execute on function public.finance_defaults(uuid),
  public.save_finance_application(uuid, text, numeric, text),
  public.submit_finance_application(uuid, uuid),
  public.cancel_finance_application(uuid),
  public.simulate_provider_status(uuid, text, text) from public, anon;
grant execute on function public.finance_defaults(uuid),
  public.save_finance_application(uuid, text, numeric, text),
  public.submit_finance_application(uuid, uuid),
  public.cancel_finance_application(uuid),
  public.simulate_provider_status(uuid, text, text) to authenticated, service_role;

grant execute on all functions in schema automation to service_role;
