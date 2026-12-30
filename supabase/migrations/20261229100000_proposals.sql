-- Day 8: pricing and value engine, versioned proposals (AUT-06), documents
-- and consents.
--
--   pricing (app_settings)    placeholder prices, savings and scenarios; the
--                             client's real formulas replace these values
--   price_proposal(jsonb)     the engine: assumptions in, priced scenarios out
--   proposal_defaults(cc)     assumptions for a customer case, from its unit
--   preview_proposal          the engine for the partner's form (saves nothing)
--   save_proposal (AUT-06)    a new proposal version per change, with a
--                             snapshot of its assumptions and prices
--   send_proposal             the partner shares a version with the customer
--   respond_to_proposal       the customer accepts (with recorded consent) or
--                             declines
--   documents                 upload, list, download, remove own
--
-- Each proposal version keeps the assumptions and pricing it was calculated
-- with, so a later price change never alters a proposal already made.

-- ---------------------------------------------------------------------------
-- Placeholder pricing (replace with the client's pricing and value formulas)
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('pricing', $json${
    "currency": "EUR",
    "vat_pct": 21,
    "energy_price_per_kwh": 0.30,
    "energy_price_increase_pct": 2,
    "years": 15,
    "max_discount_pct": 15,
    "scenarios": [
      {"key": "basic", "name": "Basic", "description": "Insulation and LED lighting",
       "fixed_fee": 2500, "price_per_m2": 35, "label_steps": 1,
       "saving_pct": {"A": 0, "B": 5, "C": 8, "D": 12, "E": 15, "F": 18, "G": 20}},
      {"key": "comfort", "name": "Comfort", "description": "Basic plus heat pump",
       "fixed_fee": 4000, "price_per_m2": 70, "label_steps": 2,
       "saving_pct": {"A": 0, "B": 10, "C": 15, "D": 22, "E": 28, "F": 33, "G": 38}},
      {"key": "complete", "name": "Complete", "description": "Comfort plus solar panels and storage",
       "fixed_fee": 6000, "price_per_m2": 110, "label_steps": 3,
       "saving_pct": {"A": 5, "B": 18, "C": 25, "D": 33, "E": 40, "F": 46, "G": 52}}
    ]
  }$json$::jsonb,
   'PLACEHOLDER pricing and value rules for proposals (AUT-06). Replace with the client''s formulas.')
on conflict (key) do nothing;

insert into public.consent_texts (consent_type, version, body) values
  ('proposal_acceptance', 1, 'PLACEHOLDER - replace with the proposal acceptance text approved by legal.')
on conflict (consent_type, version) do nothing;

-- ---------------------------------------------------------------------------
-- Proposals: who sent what, and what the customer answered
-- ---------------------------------------------------------------------------
alter table public.proposals
  add column note               text,
  add column sent_at            timestamptz,
  add column responded_at       timestamptz,
  add column accepted_scenario  text,
  add column response_note      text,
  add column consent_id         uuid references public.consents (id);

-- Only the functions below write proposals
drop policy "partner creates proposals" on public.proposals;
revoke insert, update, delete on public.proposals from authenticated, anon;

-- A customer sees only versions that were sent to it (not drafts, also not
-- drafts later replaced by a newer version)
drop policy "case parties read proposals" on public.proposals;
create policy "case parties read proposals" on public.proposals
  for select to authenticated
  using (
    public.can_access_customer_case(customer_case_id)
    and (sent_at is not null or public.is_admin()
         or exists (select 1 from public.customer_cases cc
                     where cc.id = proposals.customer_case_id
                       and cc.partner_id = public.current_partner_id())));

-- Customer case status changes go into the history too
alter table public.status_events drop constraint status_events_record_table_check;
alter table public.status_events add constraint status_events_record_table_check
  check (record_table in ('inquiries', 'cases', 'tasks', 'customer_cases'));
create trigger a_customer_cases_status_event
  after update on public.customer_cases
  for each row
  when (old.status is distinct from new.status or old.partner_id is distinct from new.partner_id)
  execute function automation.on_status_changed();

-- Notes on customer cases too
create or replace function public.add_note(p_table text, p_id uuid, p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner uuid;
  v_status  text;
  v_found   boolean;
  v_id      uuid;
begin
  if p_table not in ('inquiries', 'cases', 'tasks', 'customer_cases') then
    raise exception 'Notes can be added to inquiries, cases, tasks and customer cases';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null or length(p_note) > 4000 then
    raise exception 'Write a note of at most 4000 characters';
  end if;
  execute format('select true, partner_id, status::text from public.%I where id = $1', p_table)
     into v_found, v_partner, v_status using p_id;
  if not coalesce(v_found, false)
     or not (public.is_admin() or (v_partner is not null and v_partner = public.current_partner_id())) then
    raise exception '% not found',
      case p_table when 'inquiries' then 'Inquiry' when 'cases' then 'Case' when 'tasks' then 'Task' else 'Customer case' end
      using errcode = 'P0002';
  end if;
  insert into public.status_events (record_table, record_id, partner_id, old_status, new_status, note, changed_by)
  values (p_table, p_id, v_partner, v_status, v_status, btrim(p_note), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- ===========================================================================
-- The engine
-- ===========================================================================
-- Energy label after improving it by p_steps (G -> F -> ... -> A)
create or replace function automation.improve_label(p_label text, p_steps int)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_label is null or position(upper(p_label) in 'ABCDEFG') = 0 then null
              else substr('ABCDEFG', greatest(1, position(upper(p_label) in 'ABCDEFG') - coalesce(p_steps, 0)), 1) end;
$$;

-- Assumptions in, priced scenarios out. Pure calculation: reads nothing.
--   assumptions: area_m2, annual_consumption_kwh, energy_label, discount_pct,
--                and the pricing values (vat_pct, energy_price_per_kwh, ...,
--                scenarios) copied from the pricing setting.
create or replace function public.price_proposal(p_assumptions jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  a        jsonb := coalesce(p_assumptions, '{}');
  v_area   numeric := nullif(a ->> 'area_m2', '')::numeric;
  v_kwh    numeric := nullif(a ->> 'annual_consumption_kwh', '')::numeric;
  v_label  text    := upper(nullif(a ->> 'energy_label', ''));
  v_disc   numeric := coalesce(nullif(a ->> 'discount_pct', '')::numeric, 0);
  v_vat    numeric := coalesce(nullif(a ->> 'vat_pct', '')::numeric, 0);
  v_price  numeric := coalesce(nullif(a ->> 'energy_price_per_kwh', '')::numeric, 0);
  v_growth numeric := coalesce(nullif(a ->> 'energy_price_increase_pct', '')::numeric, 0) / 100;
  v_years  int     := coalesce(nullif(a ->> 'years', '')::int, 15);
  v_factor numeric;     -- sum of (1 + growth)^t over the years
  s        jsonb;
  v_out    jsonb := '[]';
  v_excl   numeric; v_incl numeric; v_pct numeric; v_save_kwh numeric; v_save_eur numeric;
  v_missing text[] := '{}';
begin
  if v_area is null or v_area <= 0 then v_missing := array_append(v_missing, 'area_m2'); end if;
  if v_kwh is null or v_kwh < 0 then v_missing := array_append(v_missing, 'annual_consumption_kwh'); end if;
  if v_label is null or position(v_label in 'ABCDEFG') = 0 or length(v_label) <> 1 then v_missing := array_append(v_missing, 'energy_label'); end if;
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'missing', to_jsonb(v_missing), 'scenarios', '[]'::jsonb);
  end if;

  select coalesce(sum(power(1 + v_growth, t)), 0) into v_factor from generate_series(0, v_years - 1) t;

  for s in select * from jsonb_array_elements(coalesce(a -> 'scenarios', '[]')) loop
    v_excl := round((coalesce((s ->> 'fixed_fee')::numeric, 0) + coalesce((s ->> 'price_per_m2')::numeric, 0) * v_area)
                    * (1 - v_disc / 100), 2);
    v_incl := round(v_excl * (1 + v_vat / 100), 2);
    v_pct := coalesce((s -> 'saving_pct' ->> v_label)::numeric, 0);
    v_save_kwh := round(v_kwh * v_pct / 100);
    v_save_eur := round(v_save_kwh * v_price, 2);
    v_out := v_out || jsonb_build_object(
      'key', s ->> 'key',
      'name', s ->> 'name',
      'description', s ->> 'description',
      'price_excl_vat', v_excl,
      'vat', v_incl - v_excl,
      'price_incl_vat', v_incl,
      'saving_pct', v_pct,
      'annual_saving_kwh', v_save_kwh,
      'annual_saving_eur', v_save_eur,
      'payback_years', case when v_save_eur > 0 then round(v_incl / v_save_eur, 1) end,
      'total_saving_eur', round(v_save_eur * v_factor, 2),
      'net_value_eur', round(v_save_eur * v_factor - v_incl, 2),
      'label_before', v_label,
      'label_after', automation.improve_label(v_label, (s ->> 'label_steps')::int));
  end loop;

  return jsonb_build_object('ok', true, 'missing', '[]'::jsonb, 'scenarios', v_out);
end;
$$;

-- Default assumptions for a customer case: the unit's details plus the
-- current pricing. Readable by the case's partner and the admin.
create or replace function public.proposal_defaults(p_customer_case_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_attrs   jsonb;
  v_pricing jsonb;
begin
  if not (public.is_admin() or exists (select 1 from public.customer_cases cc
           where cc.id = p_customer_case_id and cc.partner_id = public.current_partner_id())) then
    raise exception 'Not your customer case' using errcode = '42501';
  end if;
  select coalesce(s.attributes, '{}') into v_attrs
    from public.customer_cases cc left join public.subunits s on s.id = cc.subunit_id
   where cc.id = p_customer_case_id;
  select value into v_pricing from public.app_settings where key = 'pricing';
  return coalesce(v_pricing, '{}') - 'max_discount_pct' || jsonb_build_object(
    'area_m2', v_attrs -> 'area_m2',
    'annual_consumption_kwh', v_attrs -> 'annual_consumption',
    'energy_label', v_attrs -> 'energy_label',
    'discount_pct', 0);
end;
$$;

-- The partner's overrides on top of the defaults; only known keys, and the
-- discount within the allowed maximum.
create or replace function automation.proposal_assumptions(p_customer_case_id uuid, p_overrides jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_base jsonb := public.proposal_defaults(p_customer_case_id);
  v_o    jsonb := coalesce(p_overrides, '{}');
  v_max  numeric;
  k      text;
begin
  select coalesce((value ->> 'max_discount_pct')::numeric, 0) into v_max from public.app_settings where key = 'pricing';
  foreach k in array array['area_m2', 'annual_consumption_kwh', 'energy_label', 'discount_pct', 'energy_price_per_kwh'] loop
    if v_o ? k and nullif(v_o ->> k, '') is not null then
      v_base := jsonb_set(v_base, array[k], v_o -> k);
    end if;
  end loop;
  if coalesce(nullif(v_base ->> 'discount_pct', '')::numeric, 0) not between 0 and v_max then
    raise exception 'Discount must be between 0 and % percent', v_max;
  end if;
  -- only the scenarios the partner chose (default: all)
  if jsonb_typeof(v_o -> 'scenario_keys') = 'array' and jsonb_array_length(v_o -> 'scenario_keys') > 0 then
    v_base := jsonb_set(v_base, '{scenarios}', coalesce((
      select jsonb_agg(s) from jsonb_array_elements(v_base -> 'scenarios') s
       where v_o -> 'scenario_keys' ? (s ->> 'key')), '[]'));
  end if;
  return v_base;
end;
$$;

create or replace function public.preview_proposal(p_customer_case_id uuid, p_overrides jsonb default '{}')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('assumptions', a) || public.price_proposal(a)
    from (select automation.proposal_assumptions(p_customer_case_id, p_overrides) as a) x;
$$;

-- ===========================================================================
-- AUT-06: a new proposal version per change
-- ===========================================================================
create or replace function automation.aut06_proposal(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_cc      uuid;
  v_calc    jsonb;
  v_version int;
  v_id      uuid;
  v_best    jsonb;
begin
  select payload into v_payload from public.automation_runs where id = p_run;
  v_cc := (v_payload ->> 'customer_case_id')::uuid;
  v_calc := public.price_proposal(v_payload -> 'assumptions');
  if not (v_calc ->> 'ok')::boolean then
    raise exception 'Missing: %', v_calc -> 'missing';
  end if;

  -- serialize versions of the same customer case
  perform 1 from public.customer_cases where id = v_cc for update;
  select coalesce(max(version), 0) + 1 into v_version from public.proposals where customer_case_id = v_cc;

  -- the scenario with the highest net value is the headline
  select s into v_best from jsonb_array_elements(v_calc -> 'scenarios') s
   order by (s ->> 'net_value_eur')::numeric desc nulls last limit 1;

  -- earlier drafts are replaced by this version
  update public.proposals set status = 'superseded'
   where customer_case_id = v_cc and status = 'draft';

  insert into public.proposals (customer_case_id, version, assumptions, scenarios, total_price, total_value,
                                status, created_by, note)
  values (v_cc, v_version, v_payload -> 'assumptions', v_calc -> 'scenarios',
          (v_best ->> 'price_incl_vat')::numeric, (v_best ->> 'net_value_eur')::numeric,
          'draft', (v_payload ->> 'user_id')::uuid, nullif(btrim(v_payload ->> 'note'), ''))
  returning id into v_id;

  return jsonb_build_object('proposal_id', v_id, 'version', v_version);
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-06', 'sql', 'automation.aut06_proposal', 'Calculates and saves a new proposal version');

create or replace function public.save_proposal(p_customer_case_id uuid, p_overrides jsonb default '{}', p_note text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_assumptions jsonb;
  v_calc   jsonb;
  v_run    uuid;
  r        public.automation_runs;
begin
  v_assumptions := automation.proposal_assumptions(p_customer_case_id, p_overrides);  -- checks access
  if exists (select 1 from public.customer_cases where id = p_customer_case_id and status in ('accepted', 'financing', 'closed')) then
    raise exception 'This customer already accepted a proposal';
  end if;
  v_calc := public.price_proposal(v_assumptions);
  if not (v_calc ->> 'ok')::boolean then
    raise exception 'Fill in: %', (select string_agg(x, ', ') from jsonb_array_elements_text(v_calc -> 'missing') x);
  end if;
  if jsonb_array_length(v_calc -> 'scenarios') = 0 then
    raise exception 'Choose at least one scenario';
  end if;

  v_run := automation.run('AUT-06', format('proposal:%s:%s', p_customer_case_id, gen_random_uuid()),
    jsonb_build_object('customer_case_id', p_customer_case_id, 'assumptions', v_assumptions,
                       'note', p_note, 'user_id', auth.uid()));
  select * into r from public.automation_runs where id = v_run;
  if r.status <> 'succeeded' then
    raise exception 'Proposal not saved: %', r.last_error;
  end if;
  return (r.result ->> 'proposal_id')::uuid;
end;
$$;

-- The partner shares a draft with the customer
create or replace function public.send_proposal(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  p  public.proposals;
  cc public.customer_cases;
begin
  select * into p from public.proposals where id = p_id for update;
  select * into cc from public.customer_cases where id = p.customer_case_id for update;
  if p.id is null or not (public.is_admin() or cc.partner_id = public.current_partner_id()) then
    raise exception 'Not your proposal' using errcode = '42501';
  end if;
  if p.status <> 'draft' then
    raise exception 'Only a draft can be sent (this one is %)', p.status;
  end if;
  if cc.status in ('accepted', 'financing', 'closed') then
    raise exception 'This customer already accepted a proposal';
  end if;

  -- a newer offer replaces the one the customer has not answered yet
  update public.proposals set status = 'superseded'
   where customer_case_id = p.customer_case_id and status = 'sent';
  update public.proposals set status = 'sent', sent_at = now() where id = p_id;

  perform set_config('app.status_note', format('Proposal v%s sent', p.version), true);
  update public.customer_cases set status = 'proposal_sent' where id = cc.id;
  perform set_config('app.status_note', '', true);

  -- the "prepare a proposal" task is done
  update public.tasks set status = 'done'
   where related_table = 'customer_cases' and related_id = cc.id and status = 'open';
end;
$$;

-- The customer answers the proposal it was sent
create or replace function public.respond_to_proposal(
  p_id              uuid,
  p_accept          boolean,
  p_scenario_key    text default null,
  p_consent_text_id uuid default null,
  p_note            text default null)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  p       public.proposals;
  cc      public.customer_cases;
  v_name  text;
  v_cons  uuid;
  v_hours int;
begin
  select * into p from public.proposals where id = p_id for update;
  select * into cc from public.customer_cases where id = p.customer_case_id for update;
  if p.id is null or cc.customer_id is distinct from auth.uid() then
    raise exception 'Not your proposal' using errcode = '42501';
  end if;
  if p.status <> 'sent' then
    raise exception 'This proposal can no longer be answered (it is %)', p.status;
  end if;

  if p_accept then
    select s ->> 'name' into v_name from jsonb_array_elements(p.scenarios) s where s ->> 'key' = p_scenario_key;
    if v_name is null then
      raise exception 'Choose one of the options of this proposal';
    end if;
    if not exists (select 1 from public.consent_texts t
                    where t.id = p_consent_text_id and t.active and t.consent_type = 'proposal_acceptance') then
      raise exception 'Please accept the consent text';
    end if;
    insert into public.consents (customer_case_id, user_id, consent_text_id)
    values (cc.id, auth.uid(), p_consent_text_id) returning id into v_cons;

    update public.proposals
       set status = 'accepted', responded_at = now(), accepted_scenario = p_scenario_key,
           response_note = nullif(btrim(p_note), ''), consent_id = v_cons,
           total_price = (select (s ->> 'price_incl_vat')::numeric from jsonb_array_elements(p.scenarios) s where s ->> 'key' = p_scenario_key),
           total_value = (select (s ->> 'net_value_eur')::numeric from jsonb_array_elements(p.scenarios) s where s ->> 'key' = p_scenario_key)
     where id = p_id;
    perform set_config('app.status_note', format('Customer accepted proposal v%s: %s', p.version, v_name), true);
    update public.customer_cases set status = 'accepted' where id = cc.id;
  else
    update public.proposals
       set status = 'rejected', responded_at = now(), response_note = nullif(btrim(p_note), '')
     where id = p_id;
    perform set_config('app.status_note', format('Customer declined proposal v%s', p.version), true);
    update public.customer_cases set status = 'open' where id = cc.id;
  end if;
  perform set_config('app.status_note', '', true);

  -- the partner follows up
  if cc.partner_id is not null then
    select (value #>> '{}')::int into v_hours from public.app_settings where key = 'inquiry_due_hours';
    insert into public.tasks (title, description, assignee_role, partner_id, related_table, related_id, due_at)
    select case when p_accept then format('Accepted: %s, proposal v%s (%s)', coalesce(pr.full_name, pr.email), p.version, v_name)
                else format('Declined: %s, proposal v%s', coalesce(pr.full_name, pr.email), p.version) end,
           concat_ws(E'\n',
             case when p_accept then 'Next: financing application.' else 'Next: contact the customer and revise the proposal.' end,
             'Customer note: ' || nullif(btrim(p_note), '')),
           'partner', cc.partner_id, 'customer_cases', cc.id, now() + make_interval(hours => coalesce(v_hours, 48))
      from public.profiles pr where pr.id = cc.customer_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Pricing settings: the admin edits them (checked before saving)
-- ---------------------------------------------------------------------------
create or replace function public.set_pricing(p_pricing jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s jsonb;
  k text;
begin
  if not public.is_admin() then
    raise exception 'Only the admin can change pricing' using errcode = '42501';
  end if;
  foreach k in array array['vat_pct', 'energy_price_per_kwh', 'energy_price_increase_pct', 'years', 'max_discount_pct'] loop
    if jsonb_typeof(p_pricing -> k) <> 'number' or (p_pricing ->> k)::numeric < 0 then
      raise exception '% must be a number of 0 or more', k;
    end if;
  end loop;
  if (p_pricing ->> 'years')::numeric not between 1 and 50 then
    raise exception 'years must be between 1 and 50';
  end if;
  if jsonb_typeof(p_pricing -> 'scenarios') <> 'array' or jsonb_array_length(p_pricing -> 'scenarios') = 0 then
    raise exception 'At least one scenario is needed';
  end if;
  for s in select * from jsonb_array_elements(p_pricing -> 'scenarios') loop
    if coalesce(s ->> 'key', '') !~ '^[a-z0-9_]+$' or coalesce(s ->> 'name', '') = '' then
      raise exception 'Each scenario needs a key (a-z, 0-9, _) and a name';
    end if;
    if jsonb_typeof(s -> 'fixed_fee') <> 'number' or jsonb_typeof(s -> 'price_per_m2') <> 'number'
       or jsonb_typeof(s -> 'saving_pct') <> 'object' then
      raise exception 'Scenario %: fixed_fee, price_per_m2 and saving_pct are needed', s ->> 'key';
    end if;
  end loop;
  if (select count(distinct x ->> 'key') from jsonb_array_elements(p_pricing -> 'scenarios') x)
     <> jsonb_array_length(p_pricing -> 'scenarios') then
    raise exception 'Scenario keys must be unique';
  end if;
  update public.app_settings set value = p_pricing where key = 'pricing';
end;
$$;

-- ===========================================================================
-- Documents
-- ===========================================================================
alter table public.documents
  add column file_name   text,
  add column size_bytes  bigint,
  add constraint documents_doc_type_check
    check (doc_type in ('energy_bill', 'floor_plan', 'photo', 'quote', 'other'));

-- The uploader removes its own document (row and file)
create policy "uploader deletes own document" on public.documents
  for delete to authenticated
  using (uploaded_by = (select auth.uid()) and public.can_access_customer_case(customer_case_id));
grant delete on public.documents to authenticated;

create policy "uploader deletes own document file" on storage.objects
  for delete to authenticated
  using (bucket_id = 'documents' and owner_id = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- Overview for the partner, admin and customer (RLS applies)
-- ---------------------------------------------------------------------------
create view public.proposal_overview
with (security_invoker = true) as
select
  p.id, p.customer_case_id, p.version, p.status, p.note, p.created_at, p.sent_at, p.responded_at,
  p.accepted_scenario, p.response_note, p.total_price, p.total_value, p.assumptions, p.scenarios,
  cc.partner_id, cc.customer_id,
  (select max(o.version) from public.proposals o where o.customer_case_id = p.customer_case_id) = p.version as is_latest
from public.proposals p
join public.customer_cases cc on cc.id = p.customer_case_id;
grant select on public.proposal_overview to authenticated, service_role;

-- my_cases: also the latest proposal the customer can see
drop function public.my_cases();
create function public.my_cases()
returns table (
  id uuid, status public.customer_case_status, created_at timestamptz,
  case_number text, public_slug text,
  entity_name text, address text, postal_code text, municipality text,
  unit_name text, unit_attributes jsonb,
  partner_name text, partner_email text,
  proposal_status public.proposal_status, proposal_version int, document_count int)
language sql
stable
security definer
set search_path = ''
as $$
  select cc.id, cc.status, cc.created_at,
         c.case_number, c.public_slug,
         e.name, e.address, e.postal_code, e.municipality,
         coalesce(s.name, 'Unit ' || s.external_ref), s.attributes,
         p.name, p.email,
         lp.status, lp.version,
         (select count(*) from public.documents d where d.customer_case_id = cc.id)::int
    from public.customer_cases cc
    join public.entities e on e.id = cc.entity_id
    left join public.subunits s on s.id = cc.subunit_id
    left join public.cases c on c.id = cc.case_id
    left join public.partners p on p.id = cc.partner_id
    left join lateral (
      select pr.status, pr.version from public.proposals pr
       where pr.customer_case_id = cc.id and pr.sent_at is not null
       order by pr.version desc limit 1) lp on true
   where cc.customer_id = auth.uid()
   order by cc.created_at;
$$;

revoke execute on function public.my_cases(), public.proposal_defaults(uuid), public.preview_proposal(uuid, jsonb),
  public.save_proposal(uuid, jsonb, text), public.send_proposal(uuid),
  public.respond_to_proposal(uuid, boolean, text, uuid, text), public.set_pricing(jsonb)
  from public, anon;
grant execute on function public.my_cases(), public.proposal_defaults(uuid), public.preview_proposal(uuid, jsonb),
  public.save_proposal(uuid, jsonb, text), public.send_proposal(uuid),
  public.respond_to_proposal(uuid, boolean, text, uuid, text), public.set_pricing(jsonb)
  to authenticated, service_role;
revoke execute on function public.price_proposal(jsonb) from public, anon;
grant execute on function public.price_proposal(jsonb) to authenticated, service_role;
grant execute on all functions in schema automation to service_role;
