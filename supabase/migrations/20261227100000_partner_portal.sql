-- Day 6: partner portal.
--
-- Partners already see only their own region, cases, inquiries and tasks
-- (row-level security, Day 2). This migration adds what they need to work:
--
--   * Status changes with a note, through update_inquiry_status,
--     update_case_status and update_task_status. A partner may change the
--     status of its own rows and nothing else: a guard trigger refuses any
--     other column, also through the plain table API.
--   * add_note: a note on an inquiry, case or task without a status change.
--   * public.status_events: the history of every status change, partner
--     change and note, with who and when.
--   * Follow-up: an inquiry marked contacted, converted or rejected closes its
--     open follow-up task and moves its case along (new -> contacted,
--     converted -> in_progress).
--   * Admin: reassign_inquiry hands an inquiry to another partner, with a new
--     follow-up task, and closes the old ones.
--   * Views for the screens: task_overview and partner_summary.

-- ---------------------------------------------------------------------------
-- History
-- ---------------------------------------------------------------------------
create table public.status_events (
  id            uuid primary key default gen_random_uuid(),
  record_table  text not null check (record_table in ('inquiries', 'cases', 'tasks')),
  record_id     uuid not null,
  partner_id    uuid references public.partners (id) on delete set null,
  old_status    text,
  new_status    text,
  note          text,
  changed_by    uuid references auth.users (id) on delete set null,
  changed_at    timestamptz not null default now()
);
create index status_events_record_idx on public.status_events (record_table, record_id, changed_at);
create index status_events_partner_idx on public.status_events (partner_id);

alter table public.status_events enable row level security;
create policy "admin reads events" on public.status_events
  for select to authenticated using (public.is_admin());
create policy "partner reads own events" on public.status_events
  for select to authenticated using (partner_id = public.current_partner_id());

grant select on public.status_events to authenticated;
grant all on public.status_events to service_role;

-- The note of the current change, set by the status functions for this
-- transaction only and read by the history trigger
create or replace function automation.current_note()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(btrim(current_setting('app.status_note', true)), '');
$$;

create or replace function automation.on_status_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := automation.current_note();
begin
  if tg_table_name in ('inquiries', 'cases') and old.partner_id is distinct from new.partner_id then
    v_note := concat_ws(' · ', v_note,
      format('Partner: %s → %s',
        coalesce((select name from public.partners where id = old.partner_id), 'none'),
        coalesce((select name from public.partners where id = new.partner_id), 'none')));
  end if;
  insert into public.status_events (record_table, record_id, partner_id, old_status, new_status, note, changed_by)
  values (tg_table_name, new.id, new.partner_id, old.status::text, new.status::text, v_note, auth.uid());
  return null;
end;
$$;

create trigger a_inquiries_status_event
  after update on public.inquiries
  for each row
  when (old.status is distinct from new.status or old.partner_id is distinct from new.partner_id)
  execute function automation.on_status_changed();
create trigger a_cases_status_event
  after update on public.cases
  for each row
  when (old.status is distinct from new.status or old.partner_id is distinct from new.partner_id)
  execute function automation.on_status_changed();
create trigger a_tasks_status_event
  after update on public.tasks
  for each row
  when (old.status is distinct from new.status)
  execute function automation.on_status_changed();

-- ---------------------------------------------------------------------------
-- Guard: through the API a partner changes only the status of its own rows.
-- Arguments: the columns a partner may change. Functions that run as their
-- owner (automations, admin actions) are not affected.
-- ---------------------------------------------------------------------------
create or replace function public.guard_partner_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or public.is_admin() then
    return new;
  end if;
  if (to_jsonb(new) - tg_argv - 'updated_at') is distinct from (to_jsonb(old) - tg_argv - 'updated_at') then
    raise exception 'A partner can only change the status' using errcode = '42501';
  end if;
  if tg_table_name = 'inquiries' and new.status::text = 'new' then
    raise exception 'An inquiry cannot be set back to new' using errcode = '22023';
  end if;
  if tg_table_name = 'tasks' and new.status::text = 'cancelled' then
    raise exception 'Only an admin can cancel a task' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger guard_partner_update before update on public.inquiries
  for each row execute function public.guard_partner_update('status');
create trigger guard_partner_update before update on public.cases
  for each row execute function public.guard_partner_update('status');
create trigger guard_partner_update before update on public.tasks
  for each row execute function public.guard_partner_update('status');

-- ---------------------------------------------------------------------------
-- Follow-up when a partner handles an inquiry
-- ---------------------------------------------------------------------------
create or replace function automation.on_inquiry_handled()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := automation.current_note();
begin
  if new.status not in ('contacted', 'converted', 'rejected') then
    return null;
  end if;
  perform set_config('app.status_note', format('Automatic: inquiry %s', new.status), true);

  update public.tasks set status = 'done'
   where related_table = 'inquiries' and related_id = new.id and status = 'open';

  if new.case_id is not null and new.status in ('contacted', 'converted') then
    update public.cases
       set status = case when new.status = 'converted' then 'in_progress'::public.case_status
                         else 'contacted'::public.case_status end
     where id = new.case_id
       and (status = 'new' or (new.status = 'converted' and status = 'contacted'));
  end if;

  perform set_config('app.status_note', coalesce(v_note, ''), true);
  return null;
end;
$$;

create trigger b_inquiries_follow_up
  after update of status on public.inquiries
  for each row
  when (old.status is distinct from new.status)
  execute function automation.on_inquiry_handled();

-- ---------------------------------------------------------------------------
-- Status functions (run as the caller: row-level security and the guard apply)
-- ---------------------------------------------------------------------------
create or replace function public.update_inquiry_status(p_id uuid, p_status public.inquiry_status, p_note text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('app.status_note', coalesce(p_note, ''), true);
  update public.inquiries set status = p_status where id = p_id;
  if not found then
    raise exception 'Inquiry not found' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.update_case_status(p_id uuid, p_status public.case_status, p_note text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('app.status_note', coalesce(p_note, ''), true);
  update public.cases set status = p_status where id = p_id;
  if not found then
    raise exception 'Case not found' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.update_task_status(p_id uuid, p_status public.task_status, p_note text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('app.status_note', coalesce(p_note, ''), true);
  update public.tasks set status = p_status where id = p_id;
  if not found then
    raise exception 'Task not found' using errcode = 'P0002';
  end if;
end;
$$;

-- A note without a status change, on a row the caller may see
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
  if p_table not in ('inquiries', 'cases', 'tasks') then
    raise exception 'Notes can be added to inquiries, cases and tasks';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null or length(p_note) > 4000 then
    raise exception 'Write a note of at most 4000 characters';
  end if;
  execute format('select true, partner_id, status::text from public.%I where id = $1', p_table)
     into v_found, v_partner, v_status using p_id;
  if not coalesce(v_found, false)
     or not (public.is_admin() or (v_partner is not null and v_partner = public.current_partner_id())) then
    raise exception '% not found',
      case p_table when 'inquiries' then 'Inquiry' when 'cases' then 'Case' else 'Task' end
      using errcode = 'P0002';
  end if;
  insert into public.status_events (record_table, record_id, partner_id, old_status, new_status, note, changed_by)
  values (p_table, p_id, v_partner, v_status, v_status, btrim(p_note), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin: hand an inquiry to another partner (or assign an unassigned one)
-- ---------------------------------------------------------------------------
create or replace function public.reassign_inquiry(p_id uuid, p_partner_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inq     public.inquiries;
  v_partner public.partners;
  v_case    text;
  v_hours   int;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can reassign inquiries' using errcode = '42501';
  end if;
  select * into v_inq from public.inquiries where id = p_id for update;
  if v_inq.id is null then
    raise exception 'Inquiry not found' using errcode = 'P0002';
  end if;
  select * into v_partner from public.partners where id = p_partner_id and active;
  if v_partner.id is null then
    raise exception 'Choose an active partner';
  end if;
  if v_inq.partner_id is not distinct from p_partner_id then
    return;
  end if;

  perform set_config('app.status_note', coalesce(p_note, ''), true);
  -- the old partner's follow-up is cancelled; the admin's "assign" task is done
  update public.tasks
     set status = case when assignee_role = 'admin' then 'done'::public.task_status
                       else 'cancelled'::public.task_status end
   where related_table = 'inquiries' and related_id = p_id and status = 'open';

  update public.inquiries
     set partner_id = p_partner_id,
         region_id  = coalesce(region_id, v_partner.region_id),
         status     = case when status = 'new' then 'assigned'::public.inquiry_status else status end
   where id = p_id;

  select case_number into v_case from public.cases where id = v_inq.case_id;
  select (value #>> '{}')::int into v_hours from public.app_settings where key = 'inquiry_due_hours';
  insert into public.tasks (title, description, assignee_role, partner_id, related_table, related_id, due_at)
  values (
    format('Contact %s about their inquiry', v_inq.name),
    concat_ws(E'\n',
      'Case ' || v_case,
      'Email: ' || v_inq.email,
      'Phone: ' || v_inq.phone,
      'Address: ' || v_inq.address,
      'Message: ' || v_inq.message,
      'Reassigned by the admin' || coalesce(': ' || nullif(btrim(p_note), ''), '')),
    'partner', p_partner_id, 'inquiries', p_id,
    now() + make_interval(hours => coalesce(v_hours, 48)));
end;
$$;

revoke execute on function
  public.update_inquiry_status(uuid, public.inquiry_status, text),
  public.update_case_status(uuid, public.case_status, text),
  public.update_task_status(uuid, public.task_status, text),
  public.add_note(text, uuid, text),
  public.reassign_inquiry(uuid, uuid, text)
  from public, anon;
grant execute on function
  public.update_inquiry_status(uuid, public.inquiry_status, text),
  public.update_case_status(uuid, public.case_status, text),
  public.update_task_status(uuid, public.task_status, text),
  public.add_note(text, uuid, text),
  public.reassign_inquiry(uuid, uuid, text)
  to authenticated, service_role;
revoke execute on function public.guard_partner_update() from public, anon;

-- ---------------------------------------------------------------------------
-- Views for the screens (RLS applies: security_invoker)
-- ---------------------------------------------------------------------------
create view public.task_overview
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
    when 'inquiries' then (select i.name from public.inquiries i where i.id = t.related_id)
    when 'cases'     then (select c.case_number from public.cases c where c.id = t.related_id)
  end as related_label
from public.tasks t
left join public.partners p on p.id = t.partner_id;

-- One row per partner: what is on its plate. An admin sees all partners, a
-- partner only itself.
create view public.partner_summary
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
    where t.partner_id = p.id and t.status = 'open' and t.due_at < now())::int   as overdue_tasks
from public.partners p
left join public.regions r on r.id = p.region_id;

grant select on public.task_overview, public.partner_summary to authenticated, service_role;

grant execute on all functions in schema automation to service_role;
