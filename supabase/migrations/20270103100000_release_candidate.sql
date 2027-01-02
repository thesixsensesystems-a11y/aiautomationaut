-- Day 11: fixes from the privacy, permission and performance checks.
--
--   1. AUT-10 change marking no longer serialises writers. Day 10 marked the
--      dashboard "changed" by updating one shared row, so during a long
--      transaction (an import) every other write to a business table waited
--      behind it. Now a deferred trigger takes a number from a sequence at
--      commit: sequences never block, and the refresh job compares numbers.
--   2. Table privileges: anon and authenticated lose TRUNCATE, TRIGGER and
--      REFERENCES (not usable through the API, but TRUNCATE would bypass RLS).
--      Trigger functions cannot be called through the API.
--   3. A document row must point to a file that exists, inside its own case
--      folder (before: any path could be registered, e.g. to tick off a
--      required document without uploading it).
--   4. Website inquiries are rate-limited (per email address and in total),
--      so the public form cannot flood the partners' task lists.
--   5. Deleting a user works (it failed for anyone who had uploaded a
--      document) and deletes that person's consents and emails too.
--   6. Indexes on the foreign keys that had none.
--   7. QR codes are requested in batches of 500 (one huge batch timed out).

-- ---------------------------------------------------------------------------
-- 1. Dashboard change marking
-- ---------------------------------------------------------------------------
create sequence automation.dashboard_change_seq;
alter table automation.dashboard_state add column refreshed_seq bigint not null default 0;

create or replace function automation.dashboard_mark_dirty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform nextval('automation.dashboard_change_seq');
  return null;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['regions', 'partners', 'entities', 'subunits', 'opportunities', 'cases', 'inquiries',
                           'customer_cases', 'proposals', 'finance_applications', 'documents', 'tasks', 'email_messages']
  loop
    execute format('drop trigger if exists z_dashboard_dirty on public.%I', t);
    -- deferred: runs at commit, so the refresh job does not see the number
    -- before the change itself is visible (one cheap nextval per row)
    execute format('create constraint trigger z_dashboard_dirty after insert or update or delete on public.%I
                      deferrable initially deferred
                      for each row execute function automation.dashboard_mark_dirty()', t);
  end loop;
end;
$$;

-- the last number handed out (0 when the sequence is unused)
create or replace function automation.dashboard_change_number()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case when is_called then last_value else 0 end from automation.dashboard_change_seq;
$$;

create or replace function automation.aut10_refresh_dashboard(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := clock_timestamp();
  v_seq   bigint := automation.dashboard_change_number();
  v_ms    int;
begin
  -- the number is read before the refresh: a later change gets a higher one
  refresh materialized view concurrently automation.dash_metrics;
  refresh materialized view concurrently automation.dash_regions;
  refresh materialized view concurrently automation.dash_partners;
  v_ms := (extract(epoch from clock_timestamp() - v_start) * 1000)::int;
  update automation.dashboard_state
     set refreshed_at = clock_timestamp(), refresh_ms = v_ms,
         refreshed_seq = greatest(refreshed_seq, v_seq), dirty_since = null
   where id = 1;
  return jsonb_build_object('refresh_ms', v_ms, 'changes_up_to', v_seq,
    'metrics', (select count(*) from automation.dash_metrics),
    'regions', (select count(*) from automation.dash_regions),
    'partners', (select count(*) from automation.dash_partners));
end;
$$;

-- Every minute: refresh when there are changes the summary does not show yet.
-- The event key is the change number, so each change is refreshed once.
create or replace function automation.dashboard_tick()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seq  bigint := automation.dashboard_change_number();
  v_done bigint;
begin
  select refreshed_seq into v_done from automation.dashboard_state where id = 1;
  if v_seq <= coalesce(v_done, 0) then
    return null;
  end if;
  return automation.run('AUT-10', 'changes:' || v_seq, jsonb_build_object('changes_up_to', v_seq));
end;
$$;

create or replace function public.get_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  st automation.dashboard_state;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can open the dashboard' using errcode = '42501';
  end if;
  select * into st from automation.dashboard_state where id = 1;
  return jsonb_build_object(
    'refreshed_at', st.refreshed_at,
    'pending_changes', automation.dashboard_change_number() > st.refreshed_seq,
    'metrics', (select coalesce(jsonb_object_agg(metric, value), '{}') from automation.dash_metrics),
    'regions', (select coalesce(jsonb_agg(to_jsonb(r) order by r.code), '[]') from automation.dash_regions r),
    'partners', (select coalesce(jsonb_agg(to_jsonb(p) order by p.region_code nulls last, p.name), '[]') from automation.dash_partners p),
    'automations', (
      with names(automation, label, sort) as (
        values ('AUT-01', 'Data import', 1), ('AUT-02', 'Opportunity scoring', 2),
               ('AUT-03', 'Digital case', 3), ('AUT-03-QR', 'QR code', 4),
               ('AUT-04', 'Inquiry assignment', 5), ('AUT-05', 'Customer registration', 6),
               ('AUT-06', 'Proposal', 7), ('AUT-07', 'Finance request', 8),
               ('AUT-08', 'Finance status', 9), ('AUT-09', 'Reminders and escalation', 10),
               ('EMAIL', 'Email (simulated)', 11), ('AUT-10', 'Dashboard refresh', 12)
      ),
      agg as (
        select automation,
               count(*) filter (where created_at > now() - interval '7 days')::int as runs_7d,
               count(*) filter (where status = 'succeeded' and created_at > now() - interval '7 days')::int as succeeded_7d,
               count(*) filter (where status in ('pending', 'running'))::int as in_progress,
               count(*) filter (where status = 'failed')::int as failed,
               count(*) filter (where status = 'dead')::int as dead,
               max(created_at) as last_run_at
          from public.automation_runs group by automation
      )
      select coalesce(jsonb_agg(jsonb_build_object(
               'automation', n.automation, 'label', n.label,
               'runs_7d', coalesce(a.runs_7d, 0), 'succeeded_7d', coalesce(a.succeeded_7d, 0),
               'in_progress', coalesce(a.in_progress, 0), 'failed', coalesce(a.failed, 0),
               'dead', coalesce(a.dead, 0), 'last_run_at', a.last_run_at) order by n.sort), '[]')
        from names n left join agg a on a.automation = n.automation),
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object('name', j.jobname, 'schedule', j.schedule, 'active', j.active) order by j.jobname), '[]')
               from cron.job j)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Privileges
-- ---------------------------------------------------------------------------
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke truncate, trigger, references on tables from anon, authenticated;

revoke execute on function public.handle_new_user(), public.sync_user_role(), public.set_updated_at(),
  public.guard_partner_update() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Documents: the file must exist, in the case's own folder
-- ---------------------------------------------------------------------------
drop policy "case parties upload documents" on public.documents;
create policy "case parties upload documents" on public.documents
  for insert to authenticated
  with check (
    public.can_access_customer_case(customer_case_id)
    and uploaded_by = (select auth.uid())
    and split_part(storage_path, '/', 1) = customer_case_id::text
    and exists (select 1 from storage.objects o
                 where o.bucket_id = 'documents' and o.name = storage_path));

-- ---------------------------------------------------------------------------
-- 4. Inquiry rate limits
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('inquiry_limits', '{"per_email_per_hour": 5, "total_per_hour": 300}',
   'Website inquiry form: at most per_email_per_hour inquiries from one email address, and total_per_hour from everyone, per hour.')
on conflict (key) do nothing;

create or replace function public.limit_inquiries()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg     jsonb;
  v_role  text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
begin
  -- only requests through the API; the admin, automations and scripts are not limited
  if v_role not in ('anon', 'authenticated') or public.is_admin() then
    return new;
  end if;
  select value into cfg from public.app_settings where key = 'inquiry_limits';
  if (select count(*) from public.inquiries
       where email = new.email and created_at > now() - interval '1 hour')
     >= coalesce((cfg ->> 'per_email_per_hour')::int, 5) then
    raise exception 'Too many requests from this email address. Please try again later.' using errcode = '54000';
  end if;
  if (select count(*) from public.inquiries where created_at > now() - interval '1 hour')
     >= coalesce((cfg ->> 'total_per_hour')::int, 300) then
    raise exception 'Too many requests right now. Please try again later.' using errcode = '54000';
  end if;
  return new;
end;
$$;
revoke execute on function public.limit_inquiries() from public, anon, authenticated;

create trigger a_limit_inquiries before insert on public.inquiries
  for each row execute function public.limit_inquiries();
create index inquiries_created_idx on public.inquiries (created_at);

-- ---------------------------------------------------------------------------
-- 5. Deleting a user (Authentication > Users > Delete) must work and take
--    that person's data with it. Before, a user who had uploaded a document
--    could not be deleted at all (documents_uploaded_by_fkey). Now: the
--    person's consents and emails go with them (their customer cases,
--    applications and documents already did); where they acted on someone
--    else's record (a partner's proposal or upload, an admin's import) the
--    record stays and the link becomes empty.
-- ---------------------------------------------------------------------------
alter table public.email_messages drop constraint email_messages_to_user_id_fkey;
alter table public.email_messages add constraint email_messages_to_user_id_fkey
  foreign key (to_user_id) references auth.users (id) on delete cascade;
alter table public.consents drop constraint consents_user_id_fkey;
alter table public.consents add constraint consents_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete cascade;
alter table public.documents drop constraint documents_uploaded_by_fkey;
alter table public.documents add constraint documents_uploaded_by_fkey
  foreign key (uploaded_by) references auth.users (id) on delete set null;
alter table public.proposals drop constraint proposals_created_by_fkey;
alter table public.proposals add constraint proposals_created_by_fkey
  foreign key (created_by) references auth.users (id) on delete set null;
alter table public.finance_applications drop constraint finance_applications_created_by_fkey;
alter table public.finance_applications add constraint finance_applications_created_by_fkey
  foreign key (created_by) references auth.users (id) on delete set null;
alter table public.import_batches drop constraint import_batches_created_by_fkey;
alter table public.import_batches add constraint import_batches_created_by_fkey
  foreign key (created_by) references auth.users (id) on delete set null;
alter table public.import_review_rows drop constraint import_review_rows_resolved_by_fkey;
alter table public.import_review_rows add constraint import_review_rows_resolved_by_fkey
  foreign key (resolved_by) references auth.users (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 6. Foreign key indexes
-- ---------------------------------------------------------------------------
create index if not exists import_batches_created_by_idx    on public.import_batches (created_by);
create index if not exists entities_import_batch_idx         on public.entities (import_batch_id);
create index if not exists inquiries_region_idx              on public.inquiries (region_id);
create index if not exists inquiries_consent_text_idx        on public.inquiries (consent_text_id);
create index if not exists customer_cases_entity_idx         on public.customer_cases (entity_id);
create index if not exists customer_cases_subunit_idx        on public.customer_cases (subunit_id);
create index if not exists customer_cases_case_idx           on public.customer_cases (case_id);
create index if not exists proposals_consent_idx             on public.proposals (consent_id);
create index if not exists proposals_created_by_idx          on public.proposals (created_by);
create index if not exists documents_customer_case_idx       on public.documents (customer_case_id);
create index if not exists documents_uploaded_by_idx         on public.documents (uploaded_by);
create index if not exists consents_user_idx                 on public.consents (user_id);
create index if not exists consents_customer_case_idx        on public.consents (customer_case_id);
create index if not exists consents_consent_text_idx         on public.consents (consent_text_id);
create index if not exists finance_applications_created_by_idx on public.finance_applications (created_by);
create index if not exists finance_applications_proposal_idx on public.finance_applications (proposal_id);
create index if not exists finance_applications_consent_idx  on public.finance_applications (consent_id);
create index if not exists status_events_changed_by_idx      on public.status_events (changed_by);
create index if not exists import_review_rows_resolved_by_idx on public.import_review_rows (resolved_by);
create index if not exists email_messages_partner_idx        on public.email_messages (partner_id);
create index if not exists email_messages_to_user_idx        on public.email_messages (to_user_id);

-- ---------------------------------------------------------------------------
-- 7. QR codes in batches. One AUT-03-QR run used to carry every new case (or
--    all cases on "Regenerate QR codes"); above a few thousand the case-qr
--    Edge Function hits the runtime's time limit, never reports back, and
--    the retry starts the same oversized batch again. Now every run carries
--    at most 500 cases (about 3 seconds of work).
-- ---------------------------------------------------------------------------
create or replace function automation.request_qr(p_source text, p_case_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids   uuid[] := p_case_ids;
  v_batch constant int := 500;
  v_first uuid;
  v_run   uuid;
  i       int;
begin
  if v_ids is null then
    select coalesce(array_agg(id order by created_at, id), '{}') into v_ids from public.cases;
  end if;
  if cardinality(v_ids) = 0 then
    return null;
  end if;
  for i in 0 .. (cardinality(v_ids) - 1) / v_batch loop
    v_run := automation.run('AUT-03-QR',
      format('%s:%s:%s:%s', p_source, txid_current(), clock_timestamp(), i),
      jsonb_build_object('case_ids', to_jsonb(v_ids[i * v_batch + 1 : (i + 1) * v_batch])));
    v_first := coalesce(v_first, v_run);
  end loop;
  return v_first;
end;
$$;

grant usage, select on sequence automation.dashboard_change_seq to service_role;
grant execute on all functions in schema automation to service_role;
