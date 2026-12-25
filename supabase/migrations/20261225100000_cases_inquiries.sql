-- Day 5: digital cases with a QR page (AUT-03) and inquiry assignment (AUT-04).
--
-- AUT-03     An entity that becomes an opportunity gets a digital case: a
--            unique case number (CASE-000001), a random public slug for its
--            page and the partner of its region. One run per scoring statement.
-- AUT-03-QR  Every new case gets a QR code that opens its public page. The
--            case-qr Edge Function draws the SVG into the public 'qr-codes'
--            bucket and reports back (http handler).
-- AUT-04     Every new inquiry is assigned to a partner: the case's partner
--            when it came from a case page, otherwise the partner of the
--            region that contains the location (PostGIS). The partner gets a
--            follow-up task; an inquiry nobody covers becomes an admin task.
--
-- Visitors (anon) have no table access. They reach the public page and the
-- inquiry form only through get_public_case, get_consent_text and
-- submit_inquiry, which return the allowed fields and validate input.

-- ---------------------------------------------------------------------------
-- Settings (kept when they already exist)
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('public_site_url', '"http://localhost:5173"',
   'Address of the frontend. QR codes open <public_site_url>/c/<slug>; regenerate the QR codes after changing it'),
  ('public_case_fields', '["name", "municipality", "region_name", "subunit_count"]',
   'Fields shown on the public QR page. Allowed: name, address, municipality, region_name, subunit_count, score, is_opportunity, partner_name'),
  ('inquiry_due_hours', '48', 'Hours a partner has to contact a new inquiry (due date of the follow-up task)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Inquiries: where they came from and which consent text the visitor accepted
-- ---------------------------------------------------------------------------
alter table public.inquiries
  add column source           text not null default 'website' check (source in ('website', 'qr_page')),
  add column consent_text_id  uuid references public.consent_texts (id),
  add column consent_given_at timestamptz;

-- a case may be removed with its entity; its inquiries stay
alter table public.inquiries drop constraint inquiries_case_id_fkey;
alter table public.inquiries add constraint inquiries_case_id_fkey
  foreign key (case_id) references public.cases (id) on delete set null;

create index inquiries_case_idx on public.inquiries (case_id);
create index inquiries_email_idx on public.inquiries (email, created_at);

-- ===========================================================================
-- AUT-03: create cases
-- ===========================================================================
-- payload {"entity_ids": [...]} or {"all": true}; "force": true also creates
-- cases for entities that are not opportunities (admin, manual).
create or replace function automation.aut03_create_cases(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_ids     uuid[];
  v_force   boolean;
  v_created int;
begin
  select payload into v_payload from public.automation_runs where id = p_run;
  v_force := coalesce((v_payload ->> 'force')::boolean, false);
  if not coalesce((v_payload ->> 'all')::boolean, false) then
    select coalesce(array_agg(value::uuid), '{}') into v_ids
      from jsonb_array_elements_text(v_payload -> 'entity_ids');
  end if;

  with ins as (
    insert into public.cases (entity_id, partner_id)
    select e.id,
           (select p.id from public.partners p
             where p.region_id = e.region_id and p.active
             order by p.created_at, p.id limit 1)
      from public.entities e
      left join public.opportunities o on o.entity_id = e.id
     where (v_ids is null or e.id = any (v_ids))
       and (v_force or coalesce(o.is_opportunity, false))
     order by o.score desc nulls last, e.id   -- best opportunity gets the lowest number
    on conflict (entity_id) do nothing
    returning id
  )
  select count(*) into v_created from ins;

  return jsonb_build_object('created', v_created);
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-03', 'sql', 'automation.aut03_create_cases', 'Creates a digital case for each new opportunity');

-- New or rescored opportunities without a case start one AUT-03 run per statement
create or replace function automation.on_opportunities_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  select array_agg(n.entity_id) into v_ids
    from changed_rows n
   where n.is_opportunity
     and not exists (select 1 from public.cases c where c.entity_id = n.entity_id);
  if v_ids is not null then
    perform automation.run('AUT-03',
      format('opportunities:%s:%s', txid_current(), clock_timestamp()),
      case when cardinality(v_ids) > 5000 then jsonb_build_object('all', true)
           else jsonb_build_object('entity_ids', to_jsonb(v_ids)) end);
  end if;
  return null;
end;
$$;

create trigger opportunities_cases_on_insert
  after insert on public.opportunities
  referencing new table as changed_rows
  for each statement execute function automation.on_opportunities_changed();
create trigger opportunities_cases_on_update
  after update on public.opportunities
  referencing new table as changed_rows
  for each statement execute function automation.on_opportunities_changed();

-- ===========================================================================
-- AUT-03-QR: QR code per case (Edge Function case-qr)
-- ===========================================================================
insert into automation.handlers (automation, kind, target, description)
values ('AUT-03-QR', 'http', 'case-qr', 'Draws the QR code that opens the case page');

create or replace function automation.request_qr(p_source text, p_case_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_case_ids is not null and cardinality(p_case_ids) = 0 then
    return null;
  end if;
  return automation.run('AUT-03-QR',
    format('%s:%s:%s', p_source, txid_current(), clock_timestamp()),
    case when p_case_ids is null then jsonb_build_object('all', true)
         else jsonb_build_object('case_ids', to_jsonb(p_case_ids)) end);
end;
$$;

create or replace function automation.on_cases_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  select array_agg(id) into v_ids from new_cases;
  if v_ids is not null then
    perform automation.request_qr('cases', v_ids);
  end if;
  return null;
end;
$$;

create trigger cases_qr_on_insert
  after insert on public.cases
  referencing new table as new_cases
  for each statement execute function automation.on_cases_created();

-- Called by case-qr once the images are stored: [{"id": ..., "path": ...}]
create or replace function public.case_qr_saved(p_items jsonb)
returns int
language sql
security definer
set search_path = ''
as $$
  with upd as (
    update public.cases c set qr_path = i.path
      from jsonb_to_recordset(p_items) as i (id uuid, path text)
     where c.id = i.id
    returning 1
  )
  select count(*)::int from upd;
$$;
revoke execute on function public.case_qr_saved(jsonb) from public, anon, authenticated;
grant execute on function public.case_qr_saved(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Admin actions
-- ---------------------------------------------------------------------------
-- Case for any entity, also one below the threshold. Returns the case id.
create or replace function public.generate_case(p_entity_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can create cases' using errcode = '42501';
  end if;
  perform automation.run('AUT-03', format('manual:%s:%s', p_entity_id, clock_timestamp()),
    jsonb_build_object('entity_ids', jsonb_build_array(p_entity_id), 'force', true));
  select id into v_case from public.cases where entity_id = p_entity_id;
  if v_case is null then
    raise exception 'No case was created for entity %; see the AUT-03 run in the automation log', p_entity_id;
  end if;
  return v_case;
end;
$$;

-- Redraw every QR code, e.g. after public_site_url changed
create or replace function public.regenerate_qr_codes()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can regenerate QR codes' using errcode = '42501';
  end if;
  return automation.request_qr('manual', null);
end;
$$;

revoke execute on function public.generate_case(uuid), public.regenerate_qr_codes() from public, anon;
grant execute on function public.generate_case(uuid), public.regenerate_qr_codes() to authenticated, service_role;

-- ===========================================================================
-- Public QR page and inquiry form (anon)
-- ===========================================================================
create or replace function public.get_consent_text(p_type text default 'data_processing')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', t.id, 'version', t.version, 'body', t.body)
    from public.consent_texts t
   where t.consent_type = p_type and t.active
   order by t.version desc
   limit 1;
$$;

-- The case behind a QR code, with only the fields in public_case_fields.
-- Unknown slug: null.
create or replace function public.get_public_case(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_all    jsonb;
  v_fields jsonb;
begin
  select jsonb_build_object(
           'case_number',    c.case_number,
           'slug',           c.public_slug,
           'qr_path',        c.qr_path,
           'name',           e.name,
           'address',        e.address,
           'municipality',   e.municipality,
           'region_name',    r.name,
           'subunit_count',  (select count(*) from public.subunits s where s.entity_id = e.id),
           'score',          o.score,
           'is_opportunity', o.is_opportunity,
           'partner_name',   p.name)
    into v_all
    from public.cases c
    join public.entities e on e.id = c.entity_id
    left join public.regions r on r.id = e.region_id
    left join public.opportunities o on o.entity_id = e.id
    left join public.partners p on p.id = c.partner_id
   where c.public_slug = p_slug;
  if v_all is null then
    return null;
  end if;

  select value into v_fields from public.app_settings where key = 'public_case_fields';
  v_fields := coalesce(v_fields, '["name"]');

  return (select jsonb_object_agg(key, value)
            from jsonb_each(v_all)
           where key in ('case_number', 'slug', 'qr_path') or v_fields ? key)
         || jsonb_build_object('consent', public.get_consent_text('data_processing'));
end;
$$;

-- The website and QR-page inquiry form. With p_case_slug the inquiry belongs
-- to that case; without it a location (or at least an address) is needed.
create or replace function public.submit_inquiry(
  p_name            text,
  p_email           text,
  p_consent_text_id uuid,
  p_case_slug       text default null,
  p_phone           text default null,
  p_message         text default null,
  p_address         text default null,
  p_lat             double precision default null,
  p_lng             double precision default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name    text := btrim(coalesce(p_name, ''));
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_phone   text := nullif(btrim(coalesce(p_phone, '')), '');
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_case    uuid;
  v_geom    extensions.geometry;
  v_id      uuid;
begin
  if length(v_name) not between 2 and 200 then
    raise exception 'Please enter your name';
  end if;
  if length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Please enter a valid email address';
  end if;
  if length(v_phone) > 40 or length(v_message) > 4000 or length(v_address) > 300 then
    raise exception 'One of the fields is too long';
  end if;
  if not exists (select 1 from public.consent_texts t
                  where t.id = p_consent_text_id and t.active and t.consent_type = 'data_processing') then
    raise exception 'Please accept the consent text';
  end if;

  if p_case_slug is not null then
    select id into v_case from public.cases where public_slug = p_case_slug;
    if v_case is null then
      raise exception 'This case page does not exist';
    end if;
  end if;

  if (p_lat is null) <> (p_lng is null)
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'The location is not valid';
  end if;
  if p_lat is not null then
    v_geom := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326);
  end if;
  if v_case is null and v_geom is null and v_address is null then
    raise exception 'Please give your address or pick your location on the map';
  end if;

  -- the same person sending the same form twice in a row: keep the first
  select id into v_id
    from public.inquiries
   where email = v_email and case_id is not distinct from v_case
     and created_at > now() - interval '10 minutes'
   order by created_at desc
   limit 1;
  if v_id is not null then
    return jsonb_build_object('inquiry_id', v_id, 'duplicate', true);
  end if;

  if (select count(*) from public.inquiries
       where email = v_email and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many inquiries from this email address; please try again later';
  end if;

  insert into public.inquiries
    (case_id, name, email, phone, message, address, geom, source, consent_text_id, consent_given_at)
  values
    (v_case, v_name, v_email, v_phone, v_message, v_address, v_geom,
     case when v_case is null then 'website' else 'qr_page' end, p_consent_text_id, now())
  returning id into v_id;

  return jsonb_build_object('inquiry_id', v_id, 'duplicate', false);
end;
$$;

revoke execute on function public.get_consent_text(text), public.get_public_case(text),
  public.submit_inquiry(text, text, uuid, text, text, text, text, double precision, double precision)
  from public;
grant execute on function public.get_consent_text(text), public.get_public_case(text),
  public.submit_inquiry(text, text, uuid, text, text, text, text, double precision, double precision)
  to anon, authenticated, service_role;

-- ===========================================================================
-- AUT-04: assign inquiries
-- ===========================================================================
create or replace function automation.aut04_assign(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inq     public.inquiries;
  v_case    public.cases;
  v_region  uuid;
  v_partner uuid;
  v_hours   int;
  v_reason  text;
begin
  select i.* into v_inq
    from public.inquiries i
   where i.id = (select (payload ->> 'inquiry_id')::uuid from public.automation_runs where id = p_run)
     for update;
  if v_inq.id is null then
    return jsonb_build_object('skipped', 'inquiry not found');
  end if;
  if v_inq.partner_id is not null then
    return jsonb_build_object('skipped', 'already assigned', 'partner_id', v_inq.partner_id);
  end if;

  -- 1. from a case page: the case's region and partner
  if v_inq.case_id is not null then
    select c.* into v_case from public.cases c where c.id = v_inq.case_id;
    select e.region_id into v_region from public.entities e where e.id = v_case.entity_id;
    select p.id into v_partner from public.partners p where p.id = v_case.partner_id and p.active;
  end if;

  -- 2. otherwise the region that contains the location
  if v_region is null and v_inq.geom is not null then
    select r.id into v_region
      from public.regions r
     where extensions.st_covers(r.geom, v_inq.geom)
     order by r.code
     limit 1;
  end if;

  -- 3. the region's active partner with the fewest open inquiries
  if v_partner is null and v_region is not null then
    select p.id into v_partner
      from public.partners p
     where p.region_id = v_region and p.active
     order by (select count(*) from public.inquiries i
                where i.partner_id = p.id and i.status in ('new', 'assigned')),
              p.created_at, p.id
     limit 1;
  end if;

  update public.inquiries
     set region_id  = coalesce(v_region, region_id),
         partner_id = v_partner,
         status     = case when v_partner is null then status else 'assigned' end
   where id = v_inq.id;

  if v_partner is not null then
    if v_case.id is not null and v_case.partner_id is null then
      update public.cases set partner_id = v_partner where id = v_case.id;
    end if;
    select (value #>> '{}')::int into v_hours from public.app_settings where key = 'inquiry_due_hours';
    insert into public.tasks (title, description, assignee_role, partner_id, related_table, related_id, due_at)
    values (
      format('Contact %s about their inquiry', v_inq.name),
      concat_ws(E'\n',
        case when v_case.id is not null then 'Case ' || v_case.case_number end,
        'Email: ' || v_inq.email,
        'Phone: ' || v_inq.phone,
        'Address: ' || v_inq.address,
        'Message: ' || v_inq.message),
      'partner', v_partner, 'inquiries', v_inq.id,
      now() + make_interval(hours => coalesce(v_hours, 48)));
    return jsonb_build_object('assigned', true, 'partner_id', v_partner, 'region_id', v_region);
  end if;

  v_reason := case
    when v_region is not null then 'no active partner in the region'
    when v_inq.geom is not null then 'the location is outside every partner region'
    else 'no location given' end;
  insert into public.tasks (title, description, assignee_role, related_table, related_id)
  values (
    format('Assign the inquiry from %s', v_inq.name),
    format('Not assigned automatically: %s. Email: %s. Address: %s',
           v_reason, v_inq.email, coalesce(v_inq.address, '-')),
    'admin', 'inquiries', v_inq.id);
  return jsonb_build_object('assigned', false, 'reason', v_reason, 'region_id', v_region);
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-04', 'sql', 'automation.aut04_assign', 'Assigns a new inquiry to the right partner');

create or replace function automation.on_inquiry_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform automation.run('AUT-04', 'inquiry:' || new.id, jsonb_build_object('inquiry_id', new.id));
  return null;
end;
$$;

create trigger inquiries_assign_on_insert
  after insert on public.inquiries
  for each row execute function automation.on_inquiry_created();

-- ===========================================================================
-- Lists for the admin and partner screens (RLS applies: security_invoker)
-- ===========================================================================
create view public.case_overview
with (security_invoker = true) as
select
  c.id,
  c.case_number,
  c.public_slug,
  c.qr_path,
  c.status,
  c.created_at,
  c.entity_id,
  e.external_ref,
  e.name,
  e.address,
  e.municipality,
  r.code  as region_code,
  r.name  as region_name,
  c.partner_id,
  p.name  as partner_name,
  o.score,
  coalesce(o.is_opportunity, false) as is_opportunity,
  (select count(*) from public.inquiries i where i.case_id = c.id)::int as inquiry_count
from public.cases c
join public.entities e on e.id = c.entity_id
left join public.regions r on r.id = e.region_id
left join public.partners p on p.id = c.partner_id
left join public.opportunities o on o.entity_id = c.entity_id;

create view public.inquiry_overview
with (security_invoker = true) as
select
  i.id,
  i.created_at,
  i.status,
  i.source,
  i.name,
  i.email,
  i.phone,
  i.message,
  i.address,
  extensions.st_y(i.geom) as lat,
  extensions.st_x(i.geom) as lng,
  i.case_id,
  c.case_number,
  c.public_slug,
  i.region_id,
  r.code as region_code,
  r.name as region_name,
  i.partner_id,
  p.name as partner_name
from public.inquiries i
left join public.cases c on c.id = i.case_id
left join public.regions r on r.id = i.region_id
left join public.partners p on p.id = i.partner_id;

grant select on public.case_overview, public.inquiry_overview to authenticated, service_role;

grant execute on all functions in schema automation to service_role;

-- Cases for the opportunities that already exist (no-op on an empty database)
select automation.run('AUT-03', format('backfill:%s', clock_timestamp()), '{"all": true}');
