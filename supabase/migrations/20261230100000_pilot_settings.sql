-- Pilot settings from the client (30 Dec 2026). Everything here stays
-- editable by the admin; the values are pilot/demo values, not final rules.
--
--   pricing             ILS, Israeli VAT 18%, three products with a fixed
--                       demo price (Basic 100,000 / Comfort 150,000 /
--                       Complete 50,000). Area is only needed when a product
--                       has a price per m2.
--   financing           average demo loan of ILS 100,000 (a planning figure,
--                       never applied automatically; used from Day 9)
--   email               provider "simulated" until a service is configured
--   branding            app name, logo and colour (temporary design)
--   import_rules        record ID is the duplicate key; a row without one is
--                       put on a review list instead of being merged
--   public_case_fields  case ID and general information only
--   max_users_per_unit  several authorised users per unit, each with an own
--                       private case
--   consent texts       version 2, clearly marked as temporary test text
--   set_region          admin edits a region's name and boundary
--   update_partner      admin edits a partner's name, contact email, region

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
update public.app_settings
   set value = $json${
    "currency": "ILS",
    "vat_pct": 18,
    "energy_price_per_kwh": 0.64,
    "energy_price_increase_pct": 2,
    "years": 15,
    "max_discount_pct": 15,
    "scenarios": [
      {"key": "basic", "name": "Basic", "description": "Pilot product 1 (demo price)",
       "fixed_fee": 100000, "price_per_m2": 0, "label_steps": 1,
       "saving_pct": {"A": 0, "B": 5, "C": 8, "D": 12, "E": 15, "F": 18, "G": 20}},
      {"key": "comfort", "name": "Comfort", "description": "Pilot product 2 (demo price)",
       "fixed_fee": 150000, "price_per_m2": 0, "label_steps": 2,
       "saving_pct": {"A": 0, "B": 10, "C": 15, "D": 22, "E": 28, "F": 33, "G": 38}},
      {"key": "complete", "name": "Complete", "description": "Pilot product 3 (demo price)",
       "fixed_fee": 50000, "price_per_m2": 0, "label_steps": 3,
       "saving_pct": {"A": 5, "B": 18, "C": 25, "D": 33, "E": 40, "F": 46, "G": 52}}
    ]
  }$json$::jsonb,
       description = 'PILOT pricing (client values of 30 Dec 2026): ILS, VAT 18%, fixed demo price per product. Editable on the Pricing page.'
 where key = 'pricing';

insert into public.app_settings (key, value, description) values
  ('financing', '{"currency": "ILS", "average_amount": 100000, "min_amount": 10000, "max_amount": 500000, "provider": "mock"}',
   'PILOT financing values. average_amount is a planning average for demos, never an approved amount; each application has its own amount. Financing is simulated (Mock Provider) only.'),
  ('email', '{"provider": "simulated", "from_name": "AI automation pilot", "from_address": "no-reply@example.test"}',
   'Email sending. provider "simulated" logs messages without sending them; set the real provider when it is configured.'),
  ('branding', '{"app_name": "AI automation pilot", "logo_url": "", "primary_color": "blue"}',
   'TEMPORARY design. primary_color is a colour name: blue, cyan, teal, green, lime, yellow, orange, red, pink, grape, violet, indigo, gray.'),
  ('import_rules', '{"key_column": "external_ref", "missing_key": "review"}',
   'Duplicate rule for imports. key_column identifies a record; missing_key "review" puts rows without one on the review list, "reject" rejects them.'),
  ('max_users_per_unit', '5',
   'How many customer accounts may register the same unit. Each gets an own, private case.')
on conflict (key) do nothing;

update public.app_settings
   set value = '["region_name", "subunit_count"]',
       description = 'Fields shown on the public QR page besides the case ID. Allowed: name, address, municipality, region_name, subunit_count, score, is_opportunity, partner_name. Never shows user details, financial information or documents.'
 where key = 'public_case_fields';

-- Readable by anyone (the login and public pages use it)
create or replace function public.get_branding()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select value from public.app_settings where key = 'branding'),
                  '{"app_name": "AI automation pilot"}'::jsonb);
$$;
revoke execute on function public.get_branding() from public;
grant execute on function public.get_branding() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Consent texts: temporary test wording, version 2
-- ---------------------------------------------------------------------------
insert into public.consent_texts (consent_type, version, body) values
  ('data_processing', 2,
   'TEMPORARY TEST TEXT - not the final wording. I agree that the pilot platform stores my name, contact details and the details of my unit to prepare a proposal for me. Only test data may be used in this pilot.'),
  ('proposal_acceptance', 2,
   'TEMPORARY TEST TEXT - not the final wording. I accept the chosen option of this proposal for the pilot. This is a demonstration and not a binding agreement.'),
  ('finance_application', 2,
   'TEMPORARY TEST TEXT - not the final wording. I agree that my application is sent to the simulated (mock) financing provider. No real credit check or credit decision takes place in this pilot.')
on conflict (consent_type, version) do nothing;

-- ---------------------------------------------------------------------------
-- Pricing engine: area only needed when a product is priced per m2
-- ---------------------------------------------------------------------------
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
  v_per_m2 boolean;
  v_factor numeric;     -- sum of (1 + growth)^t over the years
  s        jsonb;
  v_out    jsonb := '[]';
  v_excl   numeric; v_incl numeric; v_pct numeric; v_save_kwh numeric; v_save_eur numeric;
  v_missing text[] := '{}';
begin
  select coalesce(bool_or(coalesce((x ->> 'price_per_m2')::numeric, 0) > 0), false) into v_per_m2
    from jsonb_array_elements(coalesce(a -> 'scenarios', '[]')) x;

  if v_per_m2 and (v_area is null or v_area <= 0) then v_missing := array_append(v_missing, 'area_m2'); end if;
  if v_kwh is null or v_kwh < 0 then v_missing := array_append(v_missing, 'annual_consumption_kwh'); end if;
  if v_label is null or position(v_label in 'ABCDEFG') = 0 or length(v_label) <> 1 then v_missing := array_append(v_missing, 'energy_label'); end if;
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'missing', to_jsonb(v_missing), 'scenarios', '[]'::jsonb);
  end if;

  select coalesce(sum(power(1 + v_growth, t)), 0) into v_factor from generate_series(0, v_years - 1) t;

  for s in select * from jsonb_array_elements(coalesce(a -> 'scenarios', '[]')) loop
    v_excl := round((coalesce((s ->> 'fixed_fee')::numeric, 0) + coalesce((s ->> 'price_per_m2')::numeric, 0) * coalesce(v_area, 0))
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
      'annual_saving_eur', v_save_eur,   -- in the pricing currency (name kept for stored proposals)
      'payback_years', case when v_save_eur > 0 then round(v_incl / v_save_eur, 1) end,
      'total_saving_eur', round(v_save_eur * v_factor, 2),
      'net_value_eur', round(v_save_eur * v_factor - v_incl, 2),
      'label_before', v_label,
      'label_after', automation.improve_label(v_label, (s ->> 'label_steps')::int));
  end loop;

  return jsonb_build_object('ok', true, 'missing', '[]'::jsonb, 'scenarios', v_out);
end;
$$;
revoke execute on function public.price_proposal(jsonb) from public, anon;
grant execute on function public.price_proposal(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Import: rows without a record ID wait on a review list
-- ---------------------------------------------------------------------------
alter table public.import_batches add column rows_review int not null default 0;
comment on column public.import_batches.rows_review is
  'Rows without a record ID, put on the review list (import_review_rows) instead of being merged';

create table public.import_review_rows (
  id              uuid primary key default gen_random_uuid(),
  import_batch_id uuid not null references public.import_batches (id) on delete cascade,
  row_no          int not null,
  record          jsonb not null,           -- the row as it was in the file
  reasons         text[] not null default '{}',
  status          text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by     uuid references auth.users (id),
  resolved_at     timestamptz,
  created_at      timestamptz not null default now()
);
create index import_review_rows_open_idx on public.import_review_rows (import_batch_id) where status = 'open';
alter table public.import_review_rows enable row level security;
create policy "admin full access" on public.import_review_rows for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, update on public.import_review_rows to authenticated;

-- The admin marks a review row as dealt with (fixed in the source and imported again)
create or replace function public.resolve_import_review(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can resolve import rows' using errcode = '42501';
  end if;
  update public.import_review_rows
     set status = 'resolved', resolved_by = auth.uid(), resolved_at = now()
   where id = p_id and status = 'open';
end;
$$;
revoke execute on function public.resolve_import_review(uuid) from public, anon;
grant execute on function public.resolve_import_review(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Several users per unit: each registers an own, private case
-- ---------------------------------------------------------------------------
-- "taken" now means the unit is full (max_users_per_unit), never who registered.
create or replace function public.get_case_units(p_slug text)
returns table (id uuid, name text, external_ref text, taken boolean, mine boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_max int := coalesce((select (value #>> '{}')::int from public.app_settings where key = 'max_users_per_unit'), 1);
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  return query
    select s.id, coalesce(s.name, 'Unit ' || s.external_ref), s.external_ref,
           not exists (select 1 from public.customer_cases cc
                        where cc.subunit_id = s.id and cc.customer_id = auth.uid())
             and (select count(*) from public.customer_cases cc where cc.subunit_id = s.id) >= v_max,
           exists (select 1 from public.customer_cases cc
                    where cc.subunit_id = s.id and cc.customer_id = auth.uid())
      from public.cases c
      join public.subunits s on s.entity_id = c.entity_id
     where c.public_slug = p_slug
     order by s.external_ref;
end;
$$;

create or replace function public.register_customer_case(
  p_slug            text,
  p_subunit_id      uuid,
  p_consent_text_id uuid,
  p_full_name       text default null,
  p_phone           text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user  uuid := auth.uid();
  v_case  public.cases;
  v_id    uuid;
  v_max   int := coalesce((select (value #>> '{}')::int from public.app_settings where key = 'max_users_per_unit'), 1);
begin
  if v_user is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if public.current_app_role() is distinct from 'customer' then
    raise exception 'Only a customer account can register a unit' using errcode = '42501';
  end if;

  select * into v_case from public.cases where public_slug = p_slug;
  if v_case.id is null then
    raise exception 'This case page does not exist';
  end if;
  if not exists (select 1 from public.subunits s where s.id = p_subunit_id and s.entity_id = v_case.entity_id) then
    raise exception 'Choose one of the units of this building';
  end if;
  if not exists (select 1 from public.consent_texts t
                  where t.id = p_consent_text_id and t.active and t.consent_type = 'data_processing') then
    raise exception 'Please accept the consent text';
  end if;

  -- already mine: nothing new
  select id into v_id from public.customer_cases where customer_id = v_user and subunit_id = p_subunit_id;
  if v_id is not null then
    return v_id;
  end if;
  -- one registration at a time per unit, so the limit holds
  perform pg_advisory_xact_lock(hashtext('unit:' || p_subunit_id));
  if (select count(*) from public.customer_cases where subunit_id = p_subunit_id) >= v_max then
    raise exception 'This unit has reached the maximum number of registered users. Please contact your partner.';
  end if;
  if (select count(*) from public.customer_cases where customer_id = v_user) >= 10 then
    raise exception 'You have reached the maximum number of units for one account';
  end if;

  update public.profiles
     set full_name = coalesce(nullif(btrim(p_full_name), ''), full_name),
         phone     = coalesce(nullif(btrim(p_phone), ''), phone)
   where id = v_user;

  -- AUT-05 runs from the insert trigger
  insert into public.customer_cases (entity_id, subunit_id, customer_id, case_id)
  values (v_case.entity_id, p_subunit_id, v_user, v_case.id)
  returning id into v_id;

  insert into public.consents (customer_case_id, user_id, consent_text_id)
  values (v_id, v_user, p_consent_text_id);

  return v_id;
end;
$$;

-- AUT-05: the partner's task says when a unit has other registered users
create or replace function automation.aut05_customer_case(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cc        public.customer_cases;
  v_case      public.cases;
  v_profile   public.profiles;
  v_unit      text;
  v_partner   uuid;
  v_hours     int;
  v_converted int := 0;
  v_others    int;
begin
  select cc.* into v_cc from public.customer_cases cc
   where cc.id = (select (payload ->> 'customer_case_id')::uuid from public.automation_runs where id = p_run)
     for update;
  if v_cc.id is null then
    return jsonb_build_object('skipped', 'customer case not found');
  end if;
  select * into v_case from public.cases where id = v_cc.case_id;
  select * into v_profile from public.profiles where id = v_cc.customer_id;
  select coalesce(s.name, 'Unit ' || s.external_ref) into v_unit from public.subunits s where s.id = v_cc.subunit_id;

  -- the case's partner, otherwise the partner of the entity's region
  v_partner := v_cc.partner_id;
  if v_partner is null then
    select p.id into v_partner from public.partners p where p.id = v_case.partner_id and p.active;
  end if;
  if v_partner is null then
    select p.id into v_partner
      from public.entities e join public.partners p on p.region_id = e.region_id and p.active
     where e.id = v_cc.entity_id
     order by p.created_at, p.id limit 1;
  end if;
  update public.customer_cases set partner_id = v_partner where id = v_cc.id;

  perform set_config('app.status_note', format('Automatic: customer %s registered %s',
    coalesce(v_profile.full_name, v_profile.email), v_unit), true);

  -- the case is now being worked on
  if v_case.id is not null then
    update public.cases set status = 'in_progress', partner_id = coalesce(partner_id, v_partner)
     where id = v_case.id and status in ('new', 'contacted');
  end if;

  -- the customer's open inquiries on this case are converted (closes their tasks)
  with conv as (
    update public.inquiries i set status = 'converted'
     where i.case_id = v_case.id and lower(i.email) = lower(v_profile.email)
       and i.status in ('new', 'assigned', 'contacted')
    returning 1
  )
  select count(*) into v_converted from conv;

  -- other accounts on the same unit: the partner confirms each one is authorised
  select count(*) into v_others from public.customer_cases
   where subunit_id = v_cc.subunit_id and id <> v_cc.id;

  if v_partner is not null then
    select (value #>> '{}')::int into v_hours from public.app_settings where key = 'inquiry_due_hours';
    insert into public.tasks (title, description, assignee_role, partner_id, related_table, related_id, due_at)
    values (
      format('New customer: %s (%s)', coalesce(v_profile.full_name, v_profile.email), v_unit),
      concat_ws(E'\n',
        'Case ' || v_case.case_number,
        'Unit: ' || v_unit,
        'Email: ' || v_profile.email,
        'Phone: ' || v_profile.phone,
        case when v_others > 0 then format(
          'This unit already has %s other registered user(s), each with an own private case. Confirm this user is authorised for the unit.',
          v_others) end,
        'Prepare a proposal for this customer.'),
      'partner', v_partner, 'customer_cases', v_cc.id,
      now() + make_interval(hours => coalesce(v_hours, 48)));
  else
    insert into public.tasks (title, description, assignee_role, related_table, related_id)
    values (
      format('Assign the customer case of %s', coalesce(v_profile.full_name, v_profile.email)),
      format('No active partner for case %s, unit %s.', coalesce(v_case.case_number, '-'), v_unit),
      'admin', 'customer_cases', v_cc.id);
  end if;

  perform set_config('app.status_note', '', true);
  return jsonb_build_object('partner_id', v_partner, 'inquiries_converted', v_converted);
end;
$$;

-- ---------------------------------------------------------------------------
-- Regions and partners, editable by the admin
-- ---------------------------------------------------------------------------
-- Every entity goes to the region whose boundary covers it (null when none).
create or replace function automation.reassign_entity_regions()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  with target as (
    select e.id,
           (select r.id from public.regions r
             where e.geom is not null and extensions.st_covers(r.geom, e.geom)
             order by r.code limit 1) as region_id
      from public.entities e
  )
  update public.entities e
     set region_id = t.region_id
    from target t
   where t.id = e.id and e.region_id is distinct from t.region_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Create (p_id null) or change a region. p_geojson: a GeoJSON Polygon or
-- MultiPolygon in WGS84, or a Feature / FeatureCollection holding one; null
-- keeps the current boundary. Returns the region id and how many entities
-- moved to another region.
create or replace function public.set_region(
  p_id      uuid,
  p_code    text,
  p_name    text,
  p_geojson jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_geo   jsonb := p_geojson;
  v_geom  extensions.geometry;
  v_id    uuid;
  v_moved int := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change regions' using errcode = '42501';
  end if;
  if coalesce(btrim(p_code), '') = '' or coalesce(btrim(p_name), '') = '' then
    raise exception 'A region needs a code and a name';
  end if;

  if v_geo is not null then
    if v_geo ->> 'type' = 'FeatureCollection' then
      if jsonb_array_length(coalesce(v_geo -> 'features', '[]')) <> 1 then
        raise exception 'The GeoJSON must hold exactly one boundary';
      end if;
      v_geo := v_geo -> 'features' -> 0;
    end if;
    if v_geo ->> 'type' = 'Feature' then
      v_geo := v_geo -> 'geometry';
    end if;
    if coalesce(v_geo ->> 'type', '') not in ('Polygon', 'MultiPolygon') then
      raise exception 'The boundary must be a GeoJSON Polygon or MultiPolygon';
    end if;
    begin
      v_geom := extensions.st_multi(extensions.st_setsrid(extensions.st_geomfromgeojson(v_geo::text), 4326));
    exception when others then
      raise exception 'The boundary is not valid GeoJSON: %', sqlerrm;
    end;
    if not extensions.st_isvalid(v_geom) then
      v_geom := extensions.st_multi(extensions.st_collectionextract(extensions.st_makevalid(v_geom), 3));
    end if;
  end if;

  if p_id is null then
    if v_geom is null then
      raise exception 'A new region needs a boundary';
    end if;
    insert into public.regions (code, name, geom) values (btrim(p_code), btrim(p_name), v_geom)
    returning id into v_id;
  else
    update public.regions
       set code = btrim(p_code), name = btrim(p_name), geom = coalesce(v_geom, geom)
     where id = p_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Region not found';
    end if;
  end if;

  if v_geom is not null then
    v_moved := automation.reassign_entity_regions();
  end if;
  return jsonb_build_object('id', v_id, 'entities_moved', v_moved);
end;
$$;
revoke execute on function public.set_region(uuid, text, text, jsonb) from public, anon;
grant execute on function public.set_region(uuid, text, text, jsonb) to authenticated, service_role;

-- A region as GeoJSON, for the admin's editor
create or replace function public.region_geojson(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_admin()
              then extensions.st_asgeojson(r.geom, 6)::jsonb end
    from public.regions r where r.id = p_id;
$$;
revoke execute on function public.region_geojson(uuid) from public, anon;
grant execute on function public.region_geojson(uuid) to authenticated, service_role;

-- Name, contact email, region and active flag of a partner. The partner's
-- sign-in email is changed in Supabase Auth (Dashboard > Authentication).
-- Open cases and inquiries keep their partner; use reassign_inquiry for those.
create or replace function public.update_partner(
  p_id        uuid,
  p_name      text,
  p_email     text,
  p_region_id uuid,
  p_active    boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change partners' using errcode = '42501';
  end if;
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'A partner needs a name';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Please enter a valid email address';
  end if;
  if p_region_id is not null and not exists (select 1 from public.regions where id = p_region_id) then
    raise exception 'Region not found';
  end if;
  update public.partners
     set name = btrim(p_name), email = v_email, region_id = p_region_id, active = coalesce(p_active, true)
   where id = p_id;
  if not found then
    raise exception 'Partner not found';
  end if;
end;
$$;
revoke execute on function public.update_partner(uuid, text, text, uuid, boolean) from public, anon;
grant execute on function public.update_partner(uuid, text, text, uuid, boolean) to authenticated, service_role;
