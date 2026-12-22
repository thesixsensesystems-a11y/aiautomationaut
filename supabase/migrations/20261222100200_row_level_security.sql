-- Day 2: row-level security.
-- Admin sees everything. A partner sees its own region, cases, inquiries and
-- tasks. A customer sees only its own customer cases and what hangs off them.
-- The service role (Edge Functions, scripts) bypasses RLS.

alter table public.regions               enable row level security;
alter table public.partners              enable row level security;
alter table public.profiles              enable row level security;
alter table public.app_settings          enable row level security;
alter table public.scoring_rules         enable row level security;
alter table public.import_batches        enable row level security;
alter table public.entities              enable row level security;
alter table public.subunits              enable row level security;
alter table public.opportunities         enable row level security;
alter table public.cases                 enable row level security;
alter table public.inquiries             enable row level security;
alter table public.customer_cases        enable row level security;
alter table public.proposals             enable row level security;
alter table public.documents             enable row level security;
alter table public.consent_texts         enable row level security;
alter table public.consents              enable row level security;
alter table public.finance_applications  enable row level security;
alter table public.finance_status_events enable row level security;
alter table public.tasks                 enable row level security;

-- ---------------------------------------------------------------------------
-- Admin: full access everywhere
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'regions', 'partners', 'profiles', 'app_settings', 'scoring_rules', 'import_batches',
    'entities', 'subunits', 'opportunities', 'cases', 'inquiries', 'customer_cases',
    'proposals', 'documents', 'consent_texts', 'consents', 'finance_applications',
    'finance_status_events', 'tasks'
  ]
  loop
    execute format(
      'create policy "admin full access" on public.%I for all to authenticated
         using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reference data readable by every signed-in user
-- ---------------------------------------------------------------------------
create policy "signed-in read" on public.regions
  for select to authenticated using (true);
create policy "signed-in read active" on public.consent_texts
  for select to authenticated using (active);

-- ---------------------------------------------------------------------------
-- Profiles: own row; users may edit only name and phone, never their role
-- ---------------------------------------------------------------------------
create policy "own profile read" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "own profile update" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke update on public.profiles from authenticated, anon;
grant update (full_name, phone) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- Partners
-- ---------------------------------------------------------------------------
create policy "partner reads own record" on public.partners
  for select to authenticated using (user_id = (select auth.uid()));

-- Partner: entities, sub-units and opportunities in its region
create policy "partner reads region entities" on public.entities
  for select to authenticated
  using (region_id is not null and region_id = public.current_partner_region_id());
create policy "partner reads region subunits" on public.subunits
  for select to authenticated
  using (exists (
    select 1 from public.entities e
    where e.id = subunits.entity_id and e.region_id = public.current_partner_region_id()));
create policy "partner reads region opportunities" on public.opportunities
  for select to authenticated
  using (exists (
    select 1 from public.entities e
    where e.id = opportunities.entity_id and e.region_id = public.current_partner_region_id()));

-- Partner: own cases, inquiries, tasks
create policy "partner reads own cases" on public.cases
  for select to authenticated using (partner_id = public.current_partner_id());
create policy "partner updates own cases" on public.cases
  for update to authenticated
  using (partner_id = public.current_partner_id())
  with check (partner_id = public.current_partner_id());

create policy "partner reads own inquiries" on public.inquiries
  for select to authenticated using (partner_id = public.current_partner_id());
create policy "partner updates own inquiries" on public.inquiries
  for update to authenticated
  using (partner_id = public.current_partner_id())
  with check (partner_id = public.current_partner_id());

create policy "partner reads own tasks" on public.tasks
  for select to authenticated using (partner_id = public.current_partner_id());
create policy "partner updates own tasks" on public.tasks
  for update to authenticated
  using (partner_id = public.current_partner_id())
  with check (partner_id = public.current_partner_id());

-- ---------------------------------------------------------------------------
-- Customer cases and everything under them
-- ---------------------------------------------------------------------------
create policy "customer or partner reads customer case" on public.customer_cases
  for select to authenticated
  using (customer_id = (select auth.uid()) or partner_id = public.current_partner_id());

-- A customer may read the entity and sub-unit its own cases belong to
create policy "customer reads own entity" on public.entities
  for select to authenticated
  using (exists (
    select 1 from public.customer_cases cc
    where cc.entity_id = entities.id and cc.customer_id = (select auth.uid())));
create policy "customer reads own subunit" on public.subunits
  for select to authenticated
  using (exists (
    select 1 from public.customer_cases cc
    where cc.subunit_id = subunits.id and cc.customer_id = (select auth.uid())));

create policy "case parties read proposals" on public.proposals
  for select to authenticated using (public.can_access_customer_case(customer_case_id));
create policy "partner creates proposals" on public.proposals
  for insert to authenticated
  with check (
    public.current_partner_id() is not null
    and public.can_access_customer_case(customer_case_id));

create policy "case parties read documents" on public.documents
  for select to authenticated using (public.can_access_customer_case(customer_case_id));
create policy "case parties upload documents" on public.documents
  for insert to authenticated
  with check (
    public.can_access_customer_case(customer_case_id)
    and uploaded_by = (select auth.uid()));

create policy "case parties read consents" on public.consents
  for select to authenticated using (public.can_access_customer_case(customer_case_id));
create policy "customer records own consent" on public.consents
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.customer_cases cc
      where cc.id = consents.customer_case_id and cc.customer_id = (select auth.uid())));

-- Financial information: only the owning customer, the assigned partner, admin
create policy "case parties read applications" on public.finance_applications
  for select to authenticated using (public.can_access_customer_case(customer_case_id));
create policy "customer creates own application" on public.finance_applications
  for insert to authenticated
  with check (exists (
    select 1 from public.customer_cases cc
    where cc.id = finance_applications.customer_case_id
      and cc.customer_id = (select auth.uid())));

-- Customers set only the application content; status and provider fields are
-- written by the automations (service role), so nobody can self-approve.
revoke insert, update on public.finance_applications from authenticated, anon;
grant insert (customer_case_id, proposal_id, payload) on public.finance_applications to authenticated;

create policy "case parties read status events" on public.finance_status_events
  for select to authenticated
  using (exists (
    select 1 from public.finance_applications fa
    where fa.id = finance_status_events.application_id
      and public.can_access_customer_case(fa.customer_case_id)));
