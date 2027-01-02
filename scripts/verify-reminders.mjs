// Day 10 acceptance check for reminders and escalation (AUT-09), simulated
// email and the management dashboard (AUT-10): an overdue partner task gets
// one reminder email, then one escalation to the admin; closing the task
// closes the escalation; customers are reminded once about an unanswered
// proposal and about missing documents; every email is a logged, once-only
// run; only the recipient and the admin read an email; the dashboard's
// summary views follow the data through the trigger and the refresh job.
// Test rows and accounts get a unique prefix and are removed afterwards.
//
//   npm run verify:reminders      (needs `npm run seed` and the Edge Functions)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { randomBytes } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `vr${Date.now()}-`;
const PASSWORD = `${randomBytes(12).toString('base64url')}!a1`; // only for the throwaway test accounts
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const newClient = () => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const service = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const signIn = async (email, password = DEMO_PASSWORD) => {
  const c = newClient();
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`${email}: ${error.message}`);
  c.userId = data.user.id;
  return c;
};
const createdUsers = [];
const signUp = async (name) => {
  const email = `${PREFIX}${name.toLowerCase().replace(/\W/g, '')}@example.test`;
  const { data, error } = await newClient().auth.signUp({ email, password: PASSWORD, options: { data: { full_name: name } } });
  if (error) throw new Error(`sign-up ${email}: ${error.message}`);
  createdUsers.push(data.user.id);
  const c = await signIn(email, PASSWORD);
  c.email = email;
  return c;
};
const err = async (p) => (await p).error?.message ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emailsFor = (id) => sql`select * from email_messages where related_id = ${id} order by created_at`;
// the send-email Edge Function marks the email sent a moment after the run starts
const waitSent = async (id, n = 1, ms = 20000) => {
  const end = Date.now() + ms;
  let rows = [];
  while (Date.now() < end) {
    rows = await emailsFor(id);
    if (rows.length >= n && rows.every((r) => r.status !== 'queued')) return rows;
    await sleep(300);
  }
  return rows;
};

const [r01] = await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng,
         p.id as partner_id, p.email as partner_email
    from regions r join partners p on p.region_id = r.id and p.active
   where r.code = 'R01' order by p.created_at limit 1`;
const [dp] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;
const [{ value: remindersBefore }] = await sql`select value from app_settings where key = 'reminders'`;
const taskIds = [];
let inactivePartner;

try {
  const admin = await signIn('admin@example.test');
  const partner = await signIn(r01.partner_email);
  const otherPartner = await signIn((await sql`select email from partners where active and region_id <> ${r01.id} order by email limit 1`)[0].email);
  const visitor = newClient();

  // --- setup --------------------------------------------------------------------
  const jobs = await sql`select jobname, schedule from cron.job where jobname in ('aut09-daily-reminders', 'aut10-dashboard-refresh')`;
  check('pg_cron runs the reminders daily and the dashboard refresh every minute',
    jobs.find((j) => j.jobname === 'aut09-daily-reminders')?.schedule === '0 6 * * *'
    && jobs.find((j) => j.jobname === 'aut10-dashboard-refresh')?.schedule === '* * * * *', JSON.stringify(jobs));
  check('the reminder rules are a setting', remindersBefore?.enabled === true && Number(remindersBefore.escalate_after_hours) > 0);

  // --- the dashboard before ---------------------------------------------------------
  await admin.rpc('refresh_dashboard');
  const { data: dash0, error: dashErr } = await admin.rpc('get_dashboard');
  check('the admin opens the dashboard', !dashErr && dash0?.metrics && dash0.regions?.length > 0 && dash0.partners?.length > 0, dashErr);
  const names = (dash0?.automations ?? []).map((a) => a.automation);
  check('it shows the health of all ten automations and email',
    ['AUT-01', 'AUT-02', 'AUT-03', 'AUT-04', 'AUT-05', 'AUT-06', 'AUT-07', 'AUT-08', 'AUT-09', 'AUT-10', 'EMAIL'].every((n) => names.includes(n)), names.join());
  check('a partner, a customer-to-be and a visitor cannot open it',
    (await err(partner.rpc('get_dashboard'))) !== null && (await err(visitor.rpc('get_dashboard'))) !== null);
  check('only the admin can refresh it or run the reminders',
    (await err(partner.rpc('refresh_dashboard'))) !== null && (await err(partner.rpc('run_reminders_now'))) !== null
    && (await err(visitor.rpc('run_reminders_now'))) !== null);

  // --- AUT-10: a change marks the summary, the job refreshes it -------------------------
  check('right after a refresh nothing is pending', dash0?.pending_changes === false, JSON.stringify(dash0?.pending_changes));
  const [bld] = await sql`
    insert into entities (external_ref, name, region_id, geom)
    values (${PREFIX + 'BLD'}, 'Reminder Building', ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(${r01.lng}, ${r01.lat}), 4326)) returning id`;
  const { data: stale } = await admin.rpc('get_dashboard');
  check('a database trigger marks the dashboard as changed', stale?.pending_changes === true);
  check('until the refresh the summary still shows the old count', Number(stale.metrics.entities) === Number(dash0.metrics.entities));
  const [{ id: tickRun }] = await sql`select automation.dashboard_tick() as id`;
  const [tick] = await sql`select status, result from automation_runs where id = ${tickRun}`;
  const { data: dash1 } = await admin.rpc('get_dashboard');
  check('the refresh job is one logged AUT-10 run', tick?.status === 'succeeded' && Number.isFinite(tick.result?.refresh_ms), JSON.stringify(tick));
  check('after it the summary includes the change and is no longer marked',
    Number(dash1.metrics.entities) === Number(dash0.metrics.entities) + 1 && dash1.pending_changes === false);

  // (other work may finish in the background, e.g. a sent email: then there is a real change)
  const [{ n: num, s: done }] = await sql`select automation.dashboard_change_number() as n, refreshed_seq as s from automation.dashboard_state`;
  const [{ id: idle }] = await sql`select automation.dashboard_tick() as id`;
  check('with nothing changed the job does nothing', Number(num) > Number(done) || idle === null, `${num} > ${done}? run ${idle}`);
  // a long transaction (like an import) must not make other writers wait for the marker
  let release;
  const held = new Promise((r) => { release = r; });
  const long = sql.begin(async (tx) => {
    await tx`insert into tasks (title, assignee_role) values (${PREFIX + 'long transaction'}, 'admin')`;
    await held;
    throw new Error('rollback');
  }).catch(() => {});
  await sleep(300);
  const t0 = performance.now();
  const solo = postgres(SUPABASE_DB_URL, { max: 1, onnotice: () => {} });
  const [other] = await solo`insert into tasks (title, assignee_role) values (${PREFIX + 'other writer'}, 'admin') returning id`;
  const waited = performance.now() - t0;
  await solo.end();
  release();
  await long;
  taskIds.push(other.id);
  check('a long transaction does not hold up other writers', waited < 1000, `${Math.round(waited)} ms`);
  const r01Row = dash1.regions.find((r) => r.code === 'R01');
  check('per region and per partner figures are included', r01Row?.entities >= 1 && dash1.partners.some((p) => p.id === r01.partner_id));

  // --- a customer with an unanswered proposal and missing documents -------------------------
  await sql`insert into subunits (entity_id, external_ref, name, attributes)
    values (${bld.id}, '1', 'Unit 1', '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}')`;
  const [theCase] = await sql`select id, public_slug from cases where entity_id = ${bld.id}`;
  const [unit] = await sql`select id from subunits where entity_id = ${bld.id}`;
  const rita = await signUp('Rita Remind');
  const ben = await signUp('Ben Other');
  const { data: ccR, error: regErr } = await rita.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: unit.id, p_consent_text_id: dp.id });
  if (regErr) throw new Error(`register: ${regErr.message}`);

  // --- AUT-09: overdue partner task -> one reminder -----------------------------------------
  const [late] = await sql`insert into tasks (title, partner_id, related_table, related_id, due_at)
    values (${PREFIX + 'Call the customer'}, ${r01.partner_id}, 'customer_cases', ${ccR}, now() - interval '2 hours') returning id`;
  const [soon] = await sql`insert into tasks (title, partner_id, due_at)
    values (${PREFIX + 'Not due yet'}, ${r01.partner_id}, now() + interval '2 days') returning id`;
  [inactivePartner] = await sql`insert into partners (name, email, active) values (${PREFIX + 'Gone'}, ${PREFIX + 'gone@example.test'}, false) returning id`;
  const [orphan] = await sql`insert into tasks (title, partner_id, due_at)
    values (${PREFIX + 'Inactive partner task'}, ${inactivePartner.id}, now() - interval '1 hour') returning id`;
  taskIds.push(late.id, soon.id, orphan.id);

  const { data: run1, error: runErr } = await admin.rpc('run_reminders_now');
  check('the admin runs the reminders (one AUT-09 run)', !runErr && run1?.status === 'succeeded' && run1.result?.task_reminders >= 1,
    runErr?.message ?? JSON.stringify(run1));
  const mails = await waitSent(late.id);
  const [lateRow] = await sql`select escalation_level, reminded_at from tasks where id = ${late.id}`;
  check('the overdue task gets one reminder email to its partner',
    mails.length === 1 && mails[0].to_address === r01.partner_email && mails[0].template === 'task_reminder'
    && mails[0].subject.includes('Call the customer') && lateRow.escalation_level === 1 && !!lateRow.reminded_at, JSON.stringify(mails));
  check('email is simulated: marked sent with a SIM- reference',
    mails[0]?.status === 'sent' && /^SIM-/.test(mails[0].provider_message_id ?? '') && mails[0].provider === 'simulated', mails[0]?.error);
  check('the email text names the due date and the portal link', /due on/.test(mails[0]?.body ?? '') && /\/partner\/tasks/.test(mails[0]?.body ?? ''));
  const [mailRun] = await sql`select status, payload from automation_runs where automation = 'EMAIL' and event_key = ${`task_reminder:${late.id}`}`;
  check('each email is one logged run; the run carries no address or text',
    mailRun?.status === 'succeeded' && Object.keys(mailRun.payload).sort().join() === 'email_id,template', JSON.stringify(mailRun));
  check('a task that is not due yet gets nothing', (await emailsFor(soon.id)).length === 0);
  const [orphanRow] = await sql`select escalation_level from tasks where id = ${orphan.id}`;
  const [orphanEsc] = await sql`select assignee_role, status from tasks where related_table = 'tasks' and related_id = ${orphan.id}`;
  check("an inactive partner's task goes straight to the admin (no email)",
    (await emailsFor(orphan.id)).length === 0 && orphanRow.escalation_level === 2 && orphanEsc?.assignee_role === 'admin');

  await admin.rpc('run_reminders_now');
  await sleep(1000);
  check('running again sends no second reminder', (await emailsFor(late.id)).length === 1);

  // --- who reads the emails ---------------------------------------------------------------------
  const { data: pMails } = await partner.from('email_messages').select('id').eq('related_id', late.id);
  const { data: oMails } = await otherPartner.from('email_messages').select('id').eq('related_id', late.id);
  const { data: rMails } = await rita.from('email_messages').select('id').eq('related_id', late.id);
  const { data: aMails } = await admin.from('email_messages').select('id').eq('related_id', late.id);
  const { data: vMails } = await visitor.from('email_messages').select('id');
  check('the partner and the admin read it; another partner, a customer and a visitor do not',
    pMails?.length === 1 && aMails?.length === 1 && !oMails?.length && !rMails?.length && !vMails?.length);
  const { error: forge } = await partner.from('email_messages').insert({ template: 'x', to_address: 'a@b.c', subject: 'x', body: 'x' });
  check('nobody writes emails through the API', !!forge);

  // --- escalation ---------------------------------------------------------------------------------
  await sql`update tasks set reminded_at = now() - make_interval(hours => ${Number(remindersBefore.escalate_after_hours) + 1}) where id = ${late.id}`;
  const { data: run2 } = await admin.rpc('run_reminders_now');
  const esc = await sql`select id, title, assignee_role, status, partner_id from tasks where related_table = 'tasks' and related_id = ${late.id}`;
  const [lateRow2] = await sql`select escalation_level, escalated_at from tasks where id = ${late.id}`;
  check('still open after the reminder: one admin task "Escalation: ..."',
    run2?.result?.escalations >= 1 && esc.length === 1 && esc[0].assignee_role === 'admin' && esc[0].partner_id === null
    && esc[0].title.startsWith('Escalation: ') && lateRow2.escalation_level === 2 && !!lateRow2.escalated_at, JSON.stringify(esc));
  taskIds.push(...esc.map((e) => e.id));
  await admin.rpc('run_reminders_now');
  check('it escalates once', (await sql`select count(*)::int as n from tasks where related_table = 'tasks' and related_id = ${late.id}`)[0].n === 1);
  const { data: partnerEsc } = await partner.from('tasks').select('id').eq('id', esc[0].id);
  check('the partner does not see the escalation', !partnerEsc?.length);
  const { data: ov } = await admin.from('task_overview').select('escalation_level, reminded_at, escalated_at').eq('id', late.id).single();
  check('the task list shows when it was reminded and escalated', ov?.escalation_level === 2 && !!ov.reminded_at && !!ov.escalated_at);
  const { error: doneErr } = await partner.from('tasks').update({ status: 'done' }).eq('id', late.id);
  const [escAfter] = await sql`select status from tasks where id = ${esc[0].id}`;
  check('when the partner finishes the task, the escalation is done too', !doneErr && escAfter.status === 'done', doneErr?.message);

  // --- customer reminders ------------------------------------------------------------------------------
  const [prop] = await sql`insert into proposals (customer_case_id, version, status, sent_at)
    values (${ccR}, 1, 'sent', now() - make_interval(days => ${Number(remindersBefore.proposal_reminder_days) + 1})) returning id`;
  const [fresh] = await sql`insert into proposals (customer_case_id, version, status, sent_at)
    values (${ccR}, 2, 'superseded', now() - interval '30 days') returning id`;
  const [app] = await sql`insert into finance_applications (customer_case_id, status, funding_type, requested_amount, submission_count, status_message, updated_at)
    values (${ccR}, 'documents_missing', 'financing', 100000, 1, 'Missing documents: quote, income_proof',
            now() - make_interval(days => ${Number(remindersBefore.documents_reminder_days) + 1})) returning id`;
  const { data: run3 } = await admin.rpc('run_reminders_now');
  const pm = await waitSent(prop.id);
  const dm = await waitSent(app.id);
  check('an unanswered proposal: one reminder to the customer, with the case link',
    run3?.result?.proposal_reminders >= 1 && pm.length === 1 && pm[0].to_address === rita.email && pm[0].to_user_id === rita.userId
    && pm[0].body.includes(`/customer/cases/${ccR}`) && pm[0].status === 'sent', JSON.stringify(pm));
  check('only proposals that are still waiting', (await emailsFor(fresh.id)).length === 0);
  check('financing waiting for documents: one reminder naming them',
    dm.length === 1 && dm[0].template === 'documents_reminder' && dm[0].body.includes('income_proof') && dm[0].status === 'sent', JSON.stringify(dm));
  await admin.rpc('run_reminders_now');
  await sleep(800);
  check('the customer is not reminded twice', (await emailsFor(prop.id)).length === 1 && (await emailsFor(app.id)).length === 1);
  // a second submission (updated_at is set by a trigger, so wait 0 days instead of back-dating)
  await sql`update finance_applications set submission_count = 2 where id = ${app.id}`;
  await sql`update app_settings set value = ${sql.json({ ...remindersBefore, documents_reminder_days: 0 })} where key = 'reminders'`;
  await admin.rpc('run_reminders_now');
  await sql`update app_settings set value = ${sql.json(remindersBefore)} where key = 'reminders'`;
  check('after a new submission that again misses documents, one new reminder', (await waitSent(app.id, 2)).length === 2);
  const { data: ritaMails } = await rita.from('email_messages').select('id, subject');
  const { data: benMails } = await ben.from('email_messages').select('id');
  check('the customer reads its own emails; another customer none', ritaMails?.length === 3 && !benMails?.length, JSON.stringify(ritaMails));

  // --- turned off, and the daily job ---------------------------------------------------------------------
  await sql`update app_settings set value = ${sql.json({ ...remindersBefore, enabled: false })} where key = 'reminders'`;
  const { data: off } = await admin.rpc('run_reminders_now');
  check('with reminders turned off the run does nothing', off?.status === 'succeeded' && !!off.result?.skipped, JSON.stringify(off));
  await sql`update app_settings set value = ${sql.json(remindersBefore)} where key = 'reminders'`;

  // --- the dashboard follows ----------------------------------------------------------------------------------
  await admin.rpc('refresh_dashboard');
  const { data: dash2 } = await admin.rpc('get_dashboard');
  check('the dashboard counts the customer case, the emails and the escalation',
    Number(dash2.metrics.customer_cases) === Number(dash0.metrics.customer_cases) + 1
    && Number(dash2.metrics.emails_sent) >= Number(dash0.metrics.emails_sent) + 4
    && Number(dash2.metrics.finance_documents_missing) === Number(dash0.metrics.finance_documents_missing) + 1
    && Number(dash2.metrics.proposals_waiting) === Number(dash0.metrics.proposals_waiting) + 1,
    JSON.stringify({ before: dash0.metrics, after: dash2.metrics }).slice(0, 400));
  const a09 = dash2.automations.find((a) => a.automation === 'AUT-09');
  check('and the reminder runs in its automation health', a09?.runs_7d >= 1 && a09.dead === 0);
} finally {
  await sql`update app_settings set value = ${sql.json(remindersBefore)} where key = 'reminders'`;
  const ccIds = (await sql`select cc.id from customer_cases cc join entities e on e.id = cc.entity_id where e.external_ref like ${PREFIX + '%'}`).map((r) => r.id);
  const caseIds = (await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${PREFIX + '%'}`).map((r) => r.id);
  const propIds = (await sql`select id from proposals where customer_case_id = any(${ccIds})`).map((r) => r.id);
  const appIds = (await sql`select id from finance_applications where customer_case_id = any(${ccIds})`).map((r) => r.id);
  const allTasks = (await sql`select id from tasks where id = any(${taskIds}) or related_id = any(${[...ccIds, ...caseIds, ...taskIds]})`).map((r) => r.id);
  const emails = (await sql`select id from email_messages where related_id = any(${[...allTasks, ...propIds, ...appIds]})`).map((r) => r.id);
  await sql`delete from automation_runs where automation = 'EMAIL' and payload ->> 'email_id' = any(${emails})`;
  await sql`delete from email_messages where id = any(${emails})`;
  await sql`delete from status_events where record_id = any(${[...ccIds, ...caseIds, ...allTasks, ...propIds]})`;
  await sql`delete from tasks where id = any(${allTasks})`;
  await sql`delete from automation_runs where event_key = any(${ccIds.map((id) => `customer_case:${id}`)})`;
  await sql`delete from finance_applications where id = any(${appIds})`;
  await sql`delete from proposals where id = any(${propIds})`;
  await sql`delete from customer_cases where id = any(${ccIds})`;
  for (const id of createdUsers) await service.auth.admin.deleteUser(id);
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  if (inactivePartner) await sql`delete from partners where id = ${inactivePartner.id}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
