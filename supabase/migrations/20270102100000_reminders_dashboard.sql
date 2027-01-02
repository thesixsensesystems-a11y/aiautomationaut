-- Day 10: reminders and escalation (AUT-09) and the management dashboard
-- (AUT-10).
--
--   AUT-09   pg_cron, daily at 06:00 UTC (08:00 in Israel), once per day:
--              1. an open partner task past its due date -> one reminder email
--                 to the partner (escalation_level 1)
--              2. still open escalate_after_hours after the reminder -> an
--                 admin task "Escalation: ..." (escalation_level 2). The plan
--                 keeps one reminder plus an admin task (no more levels)
--              3. a proposal sent and unanswered for proposal_reminder_days
--                 -> one reminder email to the customer
--              4. financing on "documents missing" for documents_reminder_days
--                 -> one reminder email to the customer (per submission)
--            The admin can also run it now (run_reminders_now).
--   EMAIL    each email is one run of the shared pattern (key per reminder, so
--            never twice); the send-email Edge Function sends it. Email is
--            SIMULATED in the pilot: stored in email_messages, marked sent.
--   AUT-10   statement triggers on the business tables mark the dashboard as
--            changed; a pg_cron job refreshes the summary (materialized)
--            views within a minute, as one logged AUT-10 run. get_dashboard()
--            serves them to the admin with live automation health.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('reminders', '{"enabled": true, "escalate_after_hours": 24, "proposal_reminder_days": 5, "documents_reminder_days": 3}',
   'AUT-09, daily at 06:00 UTC: overdue partner tasks get one reminder email, still open escalate_after_hours later an admin task; customers get one reminder for a proposal unanswered after proposal_reminder_days and for documents missing after documents_reminder_days.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tasks: when the reminder went out and when it was escalated
-- ---------------------------------------------------------------------------
alter table public.tasks
  add column reminded_at   timestamptz,
  add column escalated_at  timestamptz;
create index tasks_overdue_idx on public.tasks (due_at) where status = 'open';

-- ---------------------------------------------------------------------------
-- Email messages (simulated outbox)
-- ---------------------------------------------------------------------------
create table public.email_messages (
  id                   uuid primary key default gen_random_uuid(),
  template             text not null,
  to_address           text not null,
  to_user_id           uuid references auth.users (id) on delete set null,
  partner_id           uuid references public.partners (id) on delete set null,
  from_address         text,
  subject              text not null,
  body                 text not null,
  related_table        text,
  related_id           uuid,
  status               text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  provider             text,
  provider_message_id  text,
  error                text,
  sent_at              timestamptz,
  created_at           timestamptz not null default now()
);
create index email_messages_created_idx on public.email_messages (created_at desc);
create index email_messages_related_idx on public.email_messages (related_id);

alter table public.email_messages enable row level security;
create policy "admin reads emails" on public.email_messages
  for select to authenticated using (public.is_admin());
create policy "partner reads own emails" on public.email_messages
  for select to authenticated using (partner_id is not null and partner_id = public.current_partner_id());
create policy "customer reads own emails" on public.email_messages
  for select to authenticated using (to_user_id = (select auth.uid()));
grant select on public.email_messages to authenticated;

-- Queue one email and start its EMAIL run. The event key makes it once only:
-- returns null (and queues nothing) when that key was already used.
create or replace function automation.queue_email(
  p_event_key text, p_template text, p_to text, p_user uuid, p_partner uuid,
  p_subject text, p_body text, p_related_table text, p_related_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if nullif(btrim(p_to), '') is null
     or exists (select 1 from public.automation_runs where automation = 'EMAIL' and event_key = p_event_key) then
    return null;
  end if;
  insert into public.email_messages (template, to_address, to_user_id, partner_id, subject, body, related_table, related_id)
  values (p_template, btrim(p_to), p_user, p_partner, p_subject, p_body, p_related_table, p_related_id)
  returning id into v_id;
  -- only the message id travels: the Edge Function reads the rest
  perform automation.run('EMAIL', p_event_key, jsonb_build_object('email_id', v_id, 'template', p_template));
  return v_id;
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('EMAIL', 'http', 'send-email', 'Sends one email (simulated in the pilot)')
on conflict (automation) do update set kind = excluded.kind, target = excluded.target, description = excluded.description;

-- ---------------------------------------------------------------------------
-- AUT-09: the daily reminder and escalation sweep
-- ---------------------------------------------------------------------------
create or replace function automation.aut09_reminders(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  cfg           jsonb;
  v_site        text;
  v_escalate    int;
  v_prop_days   int;
  v_doc_days    int;
  v_reminders   int := 0;
  v_escalations int := 0;
  v_proposals   int := 0;
  v_documents   int := 0;
  t             record;
begin
  select value into cfg from public.app_settings where key = 'reminders';
  cfg := coalesce(cfg, '{}');
  if not coalesce((cfg ->> 'enabled')::boolean, true) then
    return jsonb_build_object('skipped', 'reminders are turned off (app_settings.reminders.enabled)');
  end if;
  v_escalate  := greatest(coalesce((cfg ->> 'escalate_after_hours')::int, 24), 0);
  v_prop_days := greatest(coalesce((cfg ->> 'proposal_reminder_days')::int, 5), 0);
  v_doc_days  := greatest(coalesce((cfg ->> 'documents_reminder_days')::int, 3), 0);
  select rtrim(value #>> '{}', '/') into v_site from public.app_settings where key = 'public_site_url';

  -- 1. overdue partner tasks: one reminder to the partner
  for t in
    select tk.id, tk.title, tk.description, tk.due_at, p.id as partner_id, p.user_id, p.email, p.name, p.active
      from public.tasks tk
      join public.partners p on p.id = tk.partner_id
     where tk.status = 'open' and tk.escalation_level = 0 and tk.due_at < now()
     order by tk.due_at
     for update of tk skip locked
  loop
    if t.active then
      perform automation.queue_email(
        'task_reminder:' || t.id, 'task_reminder', t.email, t.user_id, t.partner_id,
        'Reminder: ' || t.title,
        concat_ws(E'\n',
          format('Hello %s,', t.name),
          '',
          format('This task was due on %s and is still open:', to_char(t.due_at at time zone 'Asia/Jerusalem', 'DD.MM.YYYY HH24:MI')),
          t.title,
          nullif(t.description, ''),
          '',
          'Please handle it in the partner portal: ' || coalesce(v_site, '') || '/partner/tasks',
          format('If it is still open in %s hours, it goes to the administrator.', v_escalate)),
        'tasks', t.id);
      update public.tasks set escalation_level = 1, reminded_at = now() where id = t.id;
      v_reminders := v_reminders + 1;
    else
      -- an inactive partner cannot act: straight to the admin
      update public.tasks set escalation_level = 1, reminded_at = now() - make_interval(hours => v_escalate) where id = t.id;
    end if;
  end loop;

  -- 2. still open after the reminder: escalate to the admin
  for t in
    select tk.id, tk.title, tk.due_at, tk.reminded_at, tk.partner_id, p.name as partner_name, p.active
      from public.tasks tk
      left join public.partners p on p.id = tk.partner_id
     where tk.status = 'open' and tk.escalation_level = 1
       and tk.reminded_at <= now() - make_interval(hours => v_escalate)
     order by tk.due_at
     for update of tk skip locked
  loop
    insert into public.tasks (title, description, assignee_role, related_table, related_id, due_at)
    values (
      'Escalation: ' || t.title,
      concat_ws(E'\n',
        format('Partner %s has not completed this task.', coalesce(t.partner_name, '(none)')),
        format('Due %s, reminder sent %s.',
          to_char(t.due_at at time zone 'Asia/Jerusalem', 'DD.MM.YYYY HH24:MI'),
          case when t.active then to_char(t.reminded_at at time zone 'Asia/Jerusalem', 'DD.MM.YYYY HH24:MI')
               else 'none (the partner is inactive)' end),
        'Contact the partner, or reassign the work.'),
      'admin', 'tasks', t.id, now() + interval '1 day');
    update public.tasks set escalation_level = 2, escalated_at = now() where id = t.id;
    v_escalations := v_escalations + 1;
  end loop;

  -- 3. proposals sent and not answered: remind the customer once
  for t in
    select pp.id, pp.version, pp.sent_at, cc.id as cc_id, pr.id as user_id, pr.email,
           coalesce(nullif(pr.full_name, ''), 'customer') as name
      from public.proposals pp
      join public.customer_cases cc on cc.id = pp.customer_case_id
      join public.profiles pr on pr.id = cc.customer_id
     where pp.status = 'sent' and pp.sent_at <= now() - make_interval(days => v_prop_days)
  loop
    if automation.queue_email(
         'proposal_reminder:' || t.id, 'proposal_reminder', t.email, t.user_id, null,
         'Your proposal is waiting for your answer',
         concat_ws(E'\n',
           format('Hello %s,', t.name),
           '',
           format('Proposal version %s was sent to you on %s and has no answer yet.', t.version,
                  to_char(t.sent_at at time zone 'Asia/Jerusalem', 'DD.MM.YYYY')),
           'You can accept or decline it on your case page: ' || coalesce(v_site, '') || '/customer/cases/' || t.cc_id),
         'proposals', t.id) is not null then
      v_proposals := v_proposals + 1;
    end if;
  end loop;

  -- 4. financing waiting for documents: remind the customer once per submission
  for t in
    select fa.id, fa.submission_count, fa.status_message, fa.updated_at, cc.id as cc_id, pr.id as user_id, pr.email,
           coalesce(nullif(pr.full_name, ''), 'customer') as name
      from public.finance_applications fa
      join public.customer_cases cc on cc.id = fa.customer_case_id
      join public.profiles pr on pr.id = cc.customer_id
     where fa.status = 'documents_missing' and fa.updated_at <= now() - make_interval(days => v_doc_days)
  loop
    if automation.queue_email(
         format('documents_reminder:%s:%s', t.id, t.submission_count), 'documents_reminder', t.email, t.user_id, null,
         'Documents missing for your financing application',
         concat_ws(E'\n',
           format('Hello %s,', t.name),
           '',
           'Your financing application (simulation) is waiting for documents.',
           nullif(t.status_message, ''),
           'Upload them and submit again on your case page: ' || coalesce(v_site, '') || '/customer/cases/' || t.cc_id),
         'finance_applications', t.id) is not null then
      v_documents := v_documents + 1;
    end if;
  end loop;

  return jsonb_build_object('task_reminders', v_reminders, 'escalations', v_escalations,
                            'proposal_reminders', v_proposals, 'document_reminders', v_documents);
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-09', 'sql', 'automation.aut09_reminders', 'Reminders and escalation (daily)')
on conflict (automation) do update set kind = excluded.kind, target = excluded.target, description = excluded.description;

-- The daily job: one AUT-09 run per day (the date is the event key)
create or replace function automation.daily_reminders()
returns uuid
language sql
security definer
set search_path = ''
as $$
  select automation.run('AUT-09', 'daily:' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD'), '{}');
$$;

select cron.schedule('aut09-daily-reminders', '0 6 * * *', 'select automation.daily_reminders()');

-- The admin runs the sweep now (demo, or after changing the settings)
create or replace function public.run_reminders_now()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
  r     public.automation_runs;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can run the reminders' using errcode = '42501';
  end if;
  v_run := automation.run('AUT-09', 'manual:' || gen_random_uuid(), jsonb_build_object('by', auth.uid()));
  select * into r from public.automation_runs where id = v_run;
  return jsonb_build_object('run_id', r.id, 'status', r.status, 'result', r.result, 'error', r.last_error);
end;
$$;

-- The original task done (or cancelled): its escalation is done too
create or replace function automation.close_escalations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config('app.status_note', 'The escalated task was closed', true);
  update public.tasks
     set status = new.status
   where related_table = 'tasks' and related_id = new.id and status = 'open';
  perform set_config('app.status_note', '', true);
  return null;
end;
$$;

create trigger tasks_close_escalations
  after update on public.tasks
  for each row
  when (old.status = 'open' and new.status in ('done', 'cancelled') and new.escalation_level >= 2)
  execute function automation.close_escalations();

-- task_overview: reminder and escalation times; escalations show the original task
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
    when 'tasks'          then (select coalesce(op.name, 'no partner') from public.tasks ot
                                  left join public.partners op on op.id = ot.partner_id where ot.id = t.related_id)
  end as related_label,
  t.reminded_at,
  t.escalated_at
from public.tasks t
left join public.partners p on p.id = t.partner_id;

-- ---------------------------------------------------------------------------
-- AUT-10: summary views for the dashboard
-- Materialized, in the private automation schema: only get_dashboard() reads
-- them (admin). Pilot volumes make a full refresh take milliseconds.
-- ---------------------------------------------------------------------------
create materialized view automation.dash_metrics as
with fin(status) as (
  values ('draft'), ('submitted'), ('documents_missing'), ('under_review'),
         ('approved_in_simulation'), ('declined_in_simulation'), ('cancelled')
)
select 'entities' as metric, count(*)::numeric as value from public.entities
union all select 'subunits', count(*) from public.subunits
union all select 'scored', count(*) from public.opportunities
union all select 'opportunities', count(*) from public.opportunities where is_opportunity
union all select 'cases', count(*) from public.cases
union all select 'cases_with_partner', count(*) from public.cases where partner_id is not null
union all select 'inquiries', count(*) from public.inquiries
union all select 'inquiries_unassigned', count(*) from public.inquiries where status = 'new'
union all select 'inquiries_open', count(*) from public.inquiries where status in ('new', 'assigned', 'contacted')
union all select 'inquiries_converted', count(*) from public.inquiries where status = 'converted'
union all select 'partners', count(*) from public.partners
union all select 'partners_active', count(*) from public.partners where active
union all select 'customer_cases', count(*) from public.customer_cases
union all select 'customer_cases_' || s::text, count(cc.id)
            from unnest(enum_range(null::public.customer_case_status)) s
            left join public.customer_cases cc on cc.status = s group by s
union all select 'proposals', count(*) from public.proposals
union all select 'proposals_sent', count(*) from public.proposals where sent_at is not null
union all select 'proposals_waiting', count(*) from public.proposals where status = 'sent'
union all select 'proposals_accepted', count(*) from public.proposals where status = 'accepted'
union all select 'proposals_rejected', count(*) from public.proposals where status = 'rejected'
union all select 'proposals_accepted_value', coalesce(sum(total_price), 0) from public.proposals where status = 'accepted'
union all select 'finance_applications', count(*) from public.finance_applications
union all select 'finance_' || fin.status, count(fa.id)
            from fin left join public.finance_applications fa on fa.status = fin.status group by fin.status
union all select 'finance_self_funding', count(*) from public.finance_applications
            where funding_type = 'self_funding' and status <> 'cancelled'
union all select 'finance_requested_amount', coalesce(sum(requested_amount), 0) from public.finance_applications
            where funding_type = 'financing' and status not in ('draft', 'cancelled')
union all select 'finance_approved_amount', coalesce(sum(requested_amount), 0) from public.finance_applications
            where status = 'approved_in_simulation'
union all select 'documents', count(*) from public.documents
union all select 'tasks_open', count(*) from public.tasks where status = 'open'
union all select 'tasks_overdue', count(*) from public.tasks where status = 'open' and due_at < now()
union all select 'tasks_reminded', count(*) from public.tasks where status = 'open' and escalation_level = 1
union all select 'tasks_escalated', count(*) from public.tasks where status = 'open' and escalation_level >= 2
union all select 'tasks_admin_open', count(*) from public.tasks where status = 'open' and assignee_role = 'admin'
union all select 'emails_sent', count(*) from public.email_messages where status = 'sent'
union all select 'emails_failed', count(*) from public.email_messages where status = 'failed';
create unique index dash_metrics_key on automation.dash_metrics (metric);

create materialized view automation.dash_regions as
select
  r.id, r.code, r.name,
  (select count(*) from public.entities e where e.region_id = r.id)::int                       as entities,
  (select count(*) from public.opportunities o join public.entities e on e.id = o.entity_id
    where e.region_id = r.id and o.is_opportunity)::int                                         as opportunities,
  (select round(avg(o.score), 1) from public.opportunities o join public.entities e on e.id = o.entity_id
    where e.region_id = r.id)                                                                   as avg_score,
  (select count(*) from public.cases c join public.entities e on e.id = c.entity_id
    where e.region_id = r.id)::int                                                              as cases,
  (select count(*) from public.inquiries i where i.region_id = r.id)::int                       as inquiries,
  (select count(*) from public.customer_cases cc join public.entities e on e.id = cc.entity_id
    where e.region_id = r.id)::int                                                              as customer_cases,
  (select count(*) from public.finance_applications fa
     join public.customer_cases cc on cc.id = fa.customer_case_id
     join public.entities e on e.id = cc.entity_id
    where e.region_id = r.id and fa.status = 'approved_in_simulation')::int                     as finance_approved,
  (select count(*) from public.partners p where p.region_id = r.id and p.active)::int           as partners
from public.regions r;
create unique index dash_regions_key on automation.dash_regions (id);

create materialized view automation.dash_partners as
select
  p.id, p.name, p.active, r.code as region_code,
  (select count(*) from public.cases c where c.partner_id = p.id)::int                          as cases,
  (select count(*) from public.inquiries i
    where i.partner_id = p.id and i.status in ('assigned', 'contacted'))::int                   as open_inquiries,
  (select count(*) from public.customer_cases cc where cc.partner_id = p.id)::int               as customer_cases,
  (select count(*) from public.proposals pp join public.customer_cases cc on cc.id = pp.customer_case_id
    where cc.partner_id = p.id and pp.sent_at is not null)::int                                 as proposals_sent,
  (select count(*) from public.proposals pp join public.customer_cases cc on cc.id = pp.customer_case_id
    where cc.partner_id = p.id and pp.status = 'accepted')::int                                 as proposals_accepted,
  (select count(*) from public.finance_applications fa join public.customer_cases cc on cc.id = fa.customer_case_id
    where cc.partner_id = p.id and fa.status = 'approved_in_simulation')::int                   as finance_approved,
  (select count(*) from public.tasks t where t.partner_id = p.id and t.status = 'open')::int    as open_tasks,
  (select count(*) from public.tasks t
    where t.partner_id = p.id and t.status = 'open' and t.due_at < now())::int                  as overdue_tasks,
  (select count(*) from public.tasks t
    where t.partner_id = p.id and t.status = 'open' and t.escalation_level >= 2)::int           as escalated_tasks
from public.partners p
left join public.regions r on r.id = p.region_id;
create unique index dash_partners_key on automation.dash_partners (id);

revoke all on automation.dash_metrics, automation.dash_regions, automation.dash_partners from public, anon, authenticated;

-- One row: when something changed that the summary does not show yet
create table automation.dashboard_state (
  id            int primary key default 1 check (id = 1),
  dirty_since   timestamptz,
  refreshed_at  timestamptz,
  refresh_ms    int
);
insert into automation.dashboard_state (id, refreshed_at) values (1, now());

-- Statement trigger: mark the summary as changed (cheap: no update when already marked)
create or replace function automation.dashboard_mark_dirty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update automation.dashboard_state set dirty_since = now() where id = 1 and dirty_since is null;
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
    execute format('create trigger z_dashboard_dirty after insert or update or delete on public.%I
                      for each statement execute function automation.dashboard_mark_dirty()', t);
  end loop;
end;
$$;

-- AUT-10 handler: refresh the summary views
create or replace function automation.aut10_refresh_dashboard(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := clock_timestamp();
  v_dirty timestamptz;
  v_ms    int;
begin
  -- clear the mark first: a change committed during the refresh marks it again
  update automation.dashboard_state set dirty_since = null where id = 1 returning dirty_since into v_dirty;
  refresh materialized view concurrently automation.dash_metrics;
  refresh materialized view concurrently automation.dash_regions;
  refresh materialized view concurrently automation.dash_partners;
  v_ms := (extract(epoch from clock_timestamp() - v_start) * 1000)::int;
  update automation.dashboard_state set refreshed_at = clock_timestamp(), refresh_ms = v_ms where id = 1;
  return jsonb_build_object('refresh_ms', v_ms,
    'metrics', (select count(*) from automation.dash_metrics),
    'regions', (select count(*) from automation.dash_regions),
    'partners', (select count(*) from automation.dash_partners));
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-10', 'sql', 'automation.aut10_refresh_dashboard', 'Dashboard summary refresh')
on conflict (automation) do update set kind = excluded.kind, target = excluded.target, description = excluded.description;

-- Every minute: refresh when something changed. The event key is the time of
-- the first unshown change, so each change is refreshed once; a failed
-- refresh keeps the mark and is retried by the shared retry job.
create or replace function automation.dashboard_tick()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dirty timestamptz;
begin
  select dirty_since into v_dirty from automation.dashboard_state where id = 1;
  if v_dirty is null then
    return null;
  end if;
  return automation.run('AUT-10', 'changed:' || to_char(v_dirty at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
                        jsonb_build_object('changed_since', v_dirty));
end;
$$;

select cron.schedule('aut10-dashboard-refresh', '* * * * *', 'select automation.dashboard_tick()');

-- The admin refreshes now
create or replace function public.refresh_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
  r     public.automation_runs;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can refresh the dashboard' using errcode = '42501';
  end if;
  v_run := automation.run('AUT-10', 'manual:' || gen_random_uuid(), jsonb_build_object('by', auth.uid()));
  select * into r from public.automation_runs where id = v_run;
  return jsonb_build_object('run_id', r.id, 'status', r.status, 'result', r.result, 'error', r.last_error);
end;
$$;

-- Everything the admin dashboard shows, in one call
create or replace function public.get_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can open the dashboard' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'refreshed_at', (select refreshed_at from automation.dashboard_state where id = 1),
    'changed_since', (select dirty_since from automation.dashboard_state where id = 1),
    'metrics', (select coalesce(jsonb_object_agg(metric, value), '{}') from automation.dash_metrics),
    'regions', (select coalesce(jsonb_agg(to_jsonb(r) order by r.code), '[]') from automation.dash_regions r),
    'partners', (select coalesce(jsonb_agg(to_jsonb(p) order by p.region_code nulls last, p.name), '[]') from automation.dash_partners p),
    -- live, not cached: the health of every automation over the last 7 days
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

revoke execute on function public.run_reminders_now(), public.refresh_dashboard(), public.get_dashboard() from public, anon;
grant execute on function public.run_reminders_now(), public.refresh_dashboard(), public.get_dashboard() to authenticated, service_role;

grant select, insert, update on automation.dashboard_state to service_role;
grant select on automation.dash_metrics, automation.dash_regions, automation.dash_partners to service_role;
grant execute on all functions in schema automation to service_role;
