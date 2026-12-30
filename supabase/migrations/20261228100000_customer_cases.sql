-- Day 7: customer registration and portal; individual customer cases under a
-- shared entity (AUT-05).
--
-- A visitor opens a case page (QR code), creates an account and claims its
-- own unit (sub-unit) of that entity. Each customer gets its own customer
-- case; several customers can each have one under the same entity, and none of
-- them sees another's case, unit or details.
--
--   get_case_units(slug)      the units of a case, and whether each is taken
--   register_customer_case    claims a unit for the signed-in customer and
--                             records the accepted consent text
--   AUT-05 (trigger)          gives the new customer case its partner, moves
--                             the case to in progress, converts the
--                             customer's open inquiries on that case and
--                             creates a follow-up task for the partner
--   my_cases()                the customer's own cases with partner contact
--   customer_case_overview    the list for partners and the admin

-- The phone number given at sign-up goes into the profile too
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, phone, role)
  values (
    new.id,
    new.email,
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'phone'), ''),
    coalesce((new.raw_app_meta_data ->> 'role')::public.app_role, 'customer')
  );
  return new;
end;
$$;

-- A partner reads the profile (name, email, phone) of its own customers
create policy "partner reads own customers" on public.profiles
  for select to authenticated
  using (exists (
    select 1 from public.customer_cases cc
     where cc.customer_id = profiles.id and cc.partner_id = public.current_partner_id()));

-- ---------------------------------------------------------------------------
-- Registration
-- ---------------------------------------------------------------------------
-- The units of the case behind a QR code. "taken" says only that some other
-- customer has registered it, never who.
create or replace function public.get_case_units(p_slug text)
returns table (id uuid, name text, external_ref text, taken boolean, mine boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  return query
    select s.id, coalesce(s.name, 'Unit ' || s.external_ref), s.external_ref,
           exists (select 1 from public.customer_cases cc
                    where cc.subunit_id = s.id and cc.customer_id <> auth.uid()),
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
  if exists (select 1 from public.customer_cases where subunit_id = p_subunit_id) then
    raise exception 'This unit is already registered. Please contact your partner if this is your unit.';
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

revoke execute on function public.get_case_units(text),
  public.register_customer_case(text, uuid, uuid, text, text) from public, anon;
grant execute on function public.get_case_units(text),
  public.register_customer_case(text, uuid, uuid, text, text) to authenticated, service_role;

-- ===========================================================================
-- AUT-05: set up a new customer case
-- ===========================================================================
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

insert into automation.handlers (automation, kind, target, description)
values ('AUT-05', 'sql', 'automation.aut05_customer_case', 'Sets up a new customer case: partner, case status, inquiries, task');

create or replace function automation.on_customer_case_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform automation.run('AUT-05', 'customer_case:' || new.id, jsonb_build_object('customer_case_id', new.id));
  return null;
end;
$$;

create trigger customer_cases_setup_on_insert
  after insert on public.customer_cases
  for each row execute function automation.on_customer_case_created();

-- ---------------------------------------------------------------------------
-- What the customer sees: its own cases, with its partner's contact details
-- ---------------------------------------------------------------------------
create or replace function public.my_cases()
returns table (
  id uuid, status public.customer_case_status, created_at timestamptz,
  case_number text, public_slug text,
  entity_name text, address text, postal_code text, municipality text,
  unit_name text, unit_attributes jsonb,
  partner_name text, partner_email text)
language sql
stable
security definer
set search_path = ''
as $$
  select cc.id, cc.status, cc.created_at,
         c.case_number, c.public_slug,
         e.name, e.address, e.postal_code, e.municipality,
         coalesce(s.name, 'Unit ' || s.external_ref), s.attributes,
         p.name, p.email
    from public.customer_cases cc
    join public.entities e on e.id = cc.entity_id
    left join public.subunits s on s.id = cc.subunit_id
    left join public.cases c on c.id = cc.case_id
    left join public.partners p on p.id = cc.partner_id
   where cc.customer_id = auth.uid()
   order by cc.created_at;
$$;
revoke execute on function public.my_cases() from public, anon;
grant execute on function public.my_cases() to authenticated, service_role;

-- What partners and the admin see (RLS applies: security_invoker)
create view public.customer_case_overview
with (security_invoker = true) as
select
  cc.id,
  cc.status,
  cc.created_at,
  cc.customer_id,
  pr.full_name as customer_name,
  pr.email     as customer_email,
  pr.phone     as customer_phone,
  cc.entity_id,
  e.name       as entity_name,
  e.address,
  e.municipality,
  cc.subunit_id,
  coalesce(s.name, 'Unit ' || s.external_ref) as unit_name,
  cc.case_id,
  c.case_number,
  c.public_slug,
  cc.partner_id,
  p.name       as partner_name,
  (select count(*) from public.customer_cases o where o.entity_id = cc.entity_id)::int as customers_in_entity
from public.customer_cases cc
join public.entities e on e.id = cc.entity_id
left join public.profiles pr on pr.id = cc.customer_id
left join public.subunits s on s.id = cc.subunit_id
left join public.cases c on c.id = cc.case_id
left join public.partners p on p.id = cc.partner_id;

grant select on public.customer_case_overview to authenticated, service_role;

-- Customer cases in the partner summary
create or replace view public.partner_summary
with (security_invoker = true) as
select
  p.id    as partner_id,
  p.name,
  p.email,
  p.active,
  p.region_id,
  r.code  as region_code,
  r.name  as region_name,
  (select count(*) from public.entities e where e.region_id = p.region_id)::int as entities,
  (select count(*) from public.opportunities o join public.entities e on e.id = o.entity_id
    where e.region_id = p.region_id and o.is_opportunity)::int                  as opportunities,
  (select count(*) from public.cases c where c.partner_id = p.id)::int           as cases,
  (select count(*) from public.cases c
    where c.partner_id = p.id and c.status in ('new', 'contacted', 'in_progress'))::int as open_cases,
  (select count(*) from public.inquiries i
    where i.partner_id = p.id and i.status = 'assigned')::int                    as new_inquiries,
  (select count(*) from public.inquiries i
    where i.partner_id = p.id and i.status in ('assigned', 'contacted'))::int    as open_inquiries,
  (select count(*) from public.tasks t
    where t.partner_id = p.id and t.status = 'open')::int                        as open_tasks,
  (select count(*) from public.tasks t
    where t.partner_id = p.id and t.status = 'open' and t.due_at < now())::int   as overdue_tasks,
  (select count(*) from public.customer_cases cc where cc.partner_id = p.id)::int as customer_cases
from public.partners p
left join public.regions r on r.id = p.region_id;

-- task_overview: label customer-case tasks too
create or replace view public.task_overview
with (security_invoker = true) as
select
  t.id,
  t.title,
  t.description,
  t.assignee_role,
  t.partner_id,
  p.name as partner_name,
  t.related_table,
  t.related_id,
  t.due_at,
  t.status,
  t.escalation_level,
  t.created_at,
  t.updated_at,
  (t.status = 'open' and t.due_at < now()) as overdue,
  case t.related_table
    when 'inquiries'      then (select i.name from public.inquiries i where i.id = t.related_id)
    when 'cases'          then (select c.case_number from public.cases c where c.id = t.related_id)
    when 'customer_cases' then (select coalesce(pr.full_name, pr.email)
                                  from public.customer_cases cc join public.profiles pr on pr.id = cc.customer_id
                                 where cc.id = t.related_id)
  end as related_label
from public.tasks t
left join public.partners p on p.id = t.partner_id;

grant execute on all functions in schema automation to service_role;
