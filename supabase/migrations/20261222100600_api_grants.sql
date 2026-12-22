-- Explicit Data API privileges. The hosted project does not auto-expose new
-- tables, so nothing is reachable through the API without these grants.
-- Privileges decide WHICH tables a role may touch; the RLS policies decide
-- WHICH ROWS. Both must allow an action.
--
--   anon           nothing (the public QR page and the inquiry form will get
--                  dedicated functions later)
--   authenticated  table access filtered by RLS, minus the column limits below
--   service_role   everything (Edge Functions and scripts; bypasses RLS)

grant usage on schema public to anon, authenticated, service_role;

-- service_role ------------------------------------------------------------
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- New objects created by postgres in later migrations stay reachable for the
-- service role. Grants for authenticated are always written explicitly.
alter default privileges for role postgres in schema public grant all on tables    to service_role;
alter default privileges for role postgres in schema public grant all on sequences to service_role;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

-- authenticated -----------------------------------------------------------
grant select, insert, update, delete on
  public.regions, public.partners, public.app_settings, public.scoring_rules,
  public.import_batches, public.entities, public.subunits, public.opportunities,
  public.cases, public.inquiries, public.customer_cases, public.proposals,
  public.documents, public.consent_texts, public.consents,
  public.finance_status_events, public.tasks
to authenticated;

grant select on public.automation_runs, public.entity_map_points to authenticated;
grant usage on all sequences in schema public to authenticated;

-- profiles: read own row (RLS); edit only name and phone, never the role
grant select on public.profiles to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;

-- finance applications: read (RLS); customers insert only the content columns,
-- status and provider fields are written by the automations
grant select on public.finance_applications to authenticated;
grant insert (customer_case_id, proposal_id, payload) on public.finance_applications to authenticated;

-- helpers called inside RLS policies
grant execute on function
  public.current_app_role(), public.is_admin(), public.current_partner_id(),
  public.current_partner_region_id(), public.can_access_customer_case(uuid)
to authenticated;

-- anon: explicitly nothing on tables
revoke all on all tables in schema public from anon;
