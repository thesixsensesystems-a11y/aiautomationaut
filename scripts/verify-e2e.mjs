// Day 10 end-to-end run: one building goes through the whole pilot workflow
// with the real accounts and APIs, and all ten automations fire in order:
//
//   AUT-01 admin imports a file -> AUT-02 scored as an opportunity ->
//   AUT-03 digital case with public page and QR code -> AUT-04 a visitor's
//   inquiry goes to the region's partner -> AUT-05 two customers register
//   their own units -> AUT-06 the partner sends each a proposal; A accepts ->
//   A uploads documents and applies -> AUT-07 sent to the mock provider ->
//   AUT-08 approved in simulation -> AUT-09 B is reminded about the
//   unanswered proposal, the partner about an overdue task, then the admin
//   gets the escalation -> AUT-10 the dashboard shows all of it.
//
// Time is moved forward by back-dating due dates in the database. Everything
// gets a unique prefix and is removed afterwards.
//
//   npm run verify:e2e            (needs `npm run seed` and the Edge Functions)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { randomBytes, randomUUID } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `ve${Date.now()}-`;
const PASSWORD = `${randomBytes(12).toString('base64url')}!a1`; // only for the throwaway test accounts
let failures = 0;
let step = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const section = (title) => console.log(`\n${++step}. ${title}`);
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
const must = async (label, p) => {
  const { data, error } = await p;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 40000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = await fn();
    if (v) return v;
    await sleep(400);
  }
  return v;
};

const startedAt = new Date();
const [r01] = await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng
    from regions r where r.code = 'R01'`;
const consent = async (type) => (await sql`select id from consent_texts where consent_type = ${type} and active order by version desc limit 1`)[0].id;
const [dp, pa, fc] = [await consent('data_processing'), await consent('proposal_acceptance'), await consent('finance_application')];
const [{ value: pricing }] = await sql`select value from app_settings where key = 'pricing'`;
const [{ value: mockBefore }] = await sql`select value from app_settings where key = 'mock_provider'`;
const [{ value: reminders }] = await sql`select value from app_settings where key = 'reminders'`;
const files = { imports: [], documents: [], 'qr-codes': [] };
let batchId;

try {
  await sql`update app_settings set value = ${sql.json({ ...mockBefore, delay_seconds: 0 })} where key = 'mock_provider'`;
  const admin = await signIn('admin@example.test');
  await admin.rpc('refresh_dashboard');
  const { data: dash0 } = await admin.rpc('get_dashboard');

  // ---------------------------------------------------------------------------------
  section('AUT-01 import, AUT-02 scoring, AUT-03 digital case');
  const header = 'external_ref,entity_name,subunit_ref,subunit_name,address,postal_code,municipality,lat,lng,building_year,area_m2,annual_consumption,energy_label,contact_email';
  const row = (u) => [`${PREFIX}B1`, 'E2E Tower', `${PREFIX}B1-${u}`, `Unit ${u}`, '1 Test Street', '1000 AA', 'Testville',
    r01.lat, r01.lng, 1955, 4000, 400000, 'G', `${PREFIX}owner@example.test`].join(',');
  const path = `${randomUUID()}.csv`;
  await must('upload', admin.storage.from('imports').upload(path, new Blob([[header, row(1), row(2)].join('\n')], { type: 'text/csv' }), { contentType: 'text/csv' }));
  files.imports.push(path);
  ({ id: batchId } = await must('batch', admin.from('import_batches').insert({ file_path: path, file_name: 'e2e.csv', file_format: 'csv' }).select('id').single()));
  const batch = await until(async () => {
    const { data } = await admin.from('import_batches').select('*').eq('id', batchId).single();
    return ['completed', 'failed'].includes(data?.status) && data;
  });
  check('the admin imports a file: 1 building with 2 units', batch?.status === 'completed' && batch.rows_total === 2 && batch.rows_rejected === 0,
    JSON.stringify(batch));
  const [ent] = await sql`select e.id, e.region_id, o.score, o.is_opportunity
    from entities e left join opportunities o on o.entity_id = e.id where e.external_ref = ${`${PREFIX}B1`}`;
  check('the building lies in region R01 and scores as an opportunity', ent?.region_id === r01.id && ent.is_opportunity === true, JSON.stringify(ent));
  const theCase = await until(async () => (await sql`select * from cases where entity_id = ${ent.id} and qr_path is not null`)[0]);
  check('it gets a digital case with a partner, a public page and a QR code', !!theCase?.partner_id && !!theCase.public_slug && !!theCase.qr_path);
  if (theCase?.qr_path) files['qr-codes'].push(theCase.qr_path);
  const [{ email: partnerEmail }] = await sql`select email from partners where id = ${theCase.partner_id}`;
  const partner = await signIn(partnerEmail);
  const visitor = newClient();
  const { data: pub } = await visitor.rpc('get_public_case', { p_slug: theCase.public_slug });
  check('a visitor opens the public page (case number and general info only)', pub?.case_number === theCase.case_number && !JSON.stringify(pub).includes('owner@'));

  // ---------------------------------------------------------------------------------
  section('AUT-04 inquiry from the case page');
  await must('inquiry', visitor.rpc('submit_inquiry', {
    p_name: 'Eve Visitor', p_email: `${PREFIX}eve@example.test`, p_consent_text_id: dp, p_case_slug: theCase.public_slug, p_message: 'Interested' }));
  const [inq] = await sql`select id, partner_id, status from inquiries where email = ${`${PREFIX}eve@example.test`}`;
  check("the inquiry is assigned to the case's partner", inq?.partner_id === theCase.partner_id && inq.status === 'assigned', JSON.stringify(inq));
  const { data: pInq } = await partner.from('inquiries').select('id').eq('id', inq.id);
  check('the partner sees it in the portal', pInq?.length === 1);

  // ---------------------------------------------------------------------------------
  section('AUT-05 two customers register their units');
  const anna = await signUp('Anna Endtoend');
  const ben = await signUp('Ben Endtoend');
  const units = await must('units', anna.rpc('get_case_units', { p_slug: theCase.public_slug }));
  const ccA = await must('register A', anna.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[0].id, p_consent_text_id: dp }));
  const ccB = await must('register B', ben.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[1].id, p_consent_text_id: dp }));
  const ccs = await sql`select id, partner_id, status from customer_cases where id in ${sql([ccA, ccB])}`;
  check('two separate customer cases under the same building, both with the partner',
    ccs.length === 2 && ccs.every((c) => c.partner_id === theCase.partner_id && c.status === 'open'));
  const [{ n: newTasks }] = await sql`select count(*)::int as n from tasks where related_id in ${sql([ccA, ccB])} and status = 'open'`;
  check('the partner gets a task per new customer', newTasks === 2);
  const { data: aSeesB } = await anna.from('customer_cases').select('id').eq('id', ccB);
  check('a customer sees only its own case', !aSeesB?.length);

  // ---------------------------------------------------------------------------------
  section('AUT-06 proposals');
  const propA = await must('save A', partner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: {} }));
  const propB = await must('save B', partner.rpc('save_proposal', { p_customer_case_id: ccB, p_overrides: { discount_pct: 3 } }));
  await must('send A', partner.rpc('send_proposal', { p_id: propA }));
  await must('send B', partner.rpc('send_proposal', { p_id: propB }));
  const { data: annaProps } = await anna.from('proposal_overview').select('id, status');
  check('each customer receives its own proposal', annaProps?.length === 1 && annaProps[0].id === propA && annaProps[0].status === 'sent');
  await must('accept', anna.rpc('respond_to_proposal', { p_id: propA, p_accept: true, p_scenario_key: pricing.scenarios[0].key, p_consent_text_id: pa }));
  const [accA] = await sql`select p.status, cc.status as cc_status from proposals p join customer_cases cc on cc.id = p.customer_case_id where p.id = ${propA}`;
  check('customer A accepts (with the consent recorded)', accA.status === 'accepted' && accA.cc_status === 'accepted');

  // ---------------------------------------------------------------------------------
  section('AUT-07 / AUT-08 financing with the mock provider');
  const pdf = new Blob(['%PDF-1.4 e2e'], { type: 'application/pdf' });
  for (const type of ['quote', 'income_proof']) {
    const p = `${ccA}/${PREFIX}${type}.pdf`;
    await must(`upload ${type}`, anna.storage.from('documents').upload(p, pdf, { contentType: 'application/pdf' }));
    files.documents.push(p);
    await must(`document ${type}`, anna.from('documents').insert({ customer_case_id: ccA, doc_type: type, storage_path: p, file_name: `${type}.pdf`, size_bytes: 12 }));
  }
  const app = await must('save application', anna.rpc('save_finance_application', { p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 100000 }));
  await must('submit', anna.rpc('submit_finance_application', { p_id: app, p_consent_text_id: fc }));
  const decided = await until(async () => {
    const [r] = await sql`select status from finance_applications where id = ${app}`;
    return ['approved_in_simulation', 'declined_in_simulation', 'documents_missing'].includes(r.status) && r.status;
  });
  check('with both documents the application is approved in simulation', decided === 'approved_in_simulation', decided);
  const { data: bSeesApp } = await ben.from('finance_applications').select('id').eq('id', app);
  check("customer B cannot see A's financial information", !bSeesApp?.length);

  // ---------------------------------------------------------------------------------
  section('AUT-09 reminders and escalation');
  // a week passes: B has not answered, the partner has not followed up A's approval
  await sql`update proposals set sent_at = now() - make_interval(days => ${Number(reminders.proposal_reminder_days) + 2}) where id = ${propB}`;
  const [follow] = await sql`select id, title from tasks where related_id = ${ccA} and status = 'open' and title like 'Financing:%' order by created_at desc limit 1`;
  check('the approval left the partner a follow-up task', !!follow, 'no open Financing: task');
  await sql`update tasks set due_at = now() - interval '1 day' where id = ${follow.id}`;
  const r1 = await must('reminders', admin.rpc('run_reminders_now'));
  const mails = await until(async () => {
    const rows = await sql`select related_id, template, to_address, status from email_messages where related_id in ${sql([propB, follow.id])}`;
    return rows.length === 2 && rows.every((r) => r.status === 'sent') && rows;
  }, 20000);
  check('customer B is reminded about the proposal (simulated email)',
    !!mails && mails.some((m) => m.related_id === propB && m.to_address === ben.email), JSON.stringify(r1));
  check('the partner is reminded about the overdue task',
    !!mails && mails.some((m) => m.related_id === follow.id && m.to_address === partnerEmail));
  await sql`update tasks set reminded_at = now() - make_interval(hours => ${Number(reminders.escalate_after_hours) + 1}) where id = ${follow.id}`;
  await must('reminders 2', admin.rpc('run_reminders_now'));
  const [esc] = await sql`select id, assignee_role from tasks where related_table = 'tasks' and related_id = ${follow.id}`;
  check('a day later it is still open: the admin gets the escalation', esc?.assignee_role === 'admin');
  const { data: adminTasks } = await admin.from('task_overview').select('id').eq('id', esc?.id);
  check('the escalation is in the admin task list', adminTasks?.length === 1);

  // ---------------------------------------------------------------------------------
  section('AUT-10 dashboard');
  await sql`select automation.dashboard_tick()`;
  const { data: dash } = await admin.rpc('get_dashboard');
  const d = (k) => Number(dash.metrics[k] ?? 0) - Number(dash0.metrics[k] ?? 0);
  const deltas = ['entities', 'subunits', 'opportunities', 'cases', 'inquiries', 'customer_cases', 'proposals_sent',
    'proposals_accepted', 'proposals_waiting', 'finance_approved_in_simulation', 'tasks_escalated'].map((k) => `${k}:${d(k)}`).join(' ');
  check('the dashboard shows the whole flow', deltas ===
    'entities:1 subunits:2 opportunities:1 cases:1 inquiries:1 customer_cases:2 proposals_sent:2 proposals_accepted:1 proposals_waiting:1 finance_approved_in_simulation:1 tasks_escalated:1',
    deltas);
  check('and the approved amount', d('finance_approved_amount') === 100000);

  // ---------------------------------------------------------------------------------
  section('the automation log');
  const runs = await sql`select automation, status, count(*)::int as n from automation_runs
    where created_at >= ${startedAt} group by automation, status order by automation`;
  const ok = (a) => runs.some((r) => r.automation === a && r.status === 'succeeded');
  const all = ['AUT-01', 'AUT-02', 'AUT-03', 'AUT-03-QR', 'AUT-04', 'AUT-05', 'AUT-06', 'AUT-07', 'AUT-08', 'AUT-09', 'EMAIL', 'AUT-10'];
  check('every automation ran and succeeded', all.every(ok), all.filter((a) => !ok(a)).join());
  const bad = runs.filter((r) => ['failed', 'dead'].includes(r.status));
  check('no run failed', bad.length === 0, JSON.stringify(bad));
  const a = dash.automations.filter((x) => all.includes(x.automation) && x.runs_7d > 0).length;
  check('the dashboard lists them in its automation health', a === all.length, String(a));
} finally {
  await sql`update app_settings set value = ${sql.json(mockBefore)} where key = 'mock_provider'`;
  const like = PREFIX + '%';
  const ccIds = (await sql`select cc.id from customer_cases cc join entities e on e.id = cc.entity_id where e.external_ref like ${like}`).map((r) => r.id);
  const caseIds = (await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${like}`).map((r) => r.id);
  const inqIds = (await sql`select id from inquiries where email like ${like} or case_id = any(${caseIds})`).map((r) => r.id);
  const propIds = (await sql`select id from proposals where customer_case_id = any(${ccIds})`).map((r) => r.id);
  const appIds = (await sql`select id from finance_applications where customer_case_id = any(${ccIds})`).map((r) => r.id);
  let taskIds = (await sql`select id from tasks where related_id = any(${[...ccIds, ...caseIds, ...inqIds]})`).map((r) => r.id);
  taskIds = [...taskIds, ...(await sql`select id from tasks where related_table = 'tasks' and related_id = any(${taskIds})`).map((r) => r.id)];
  const emails = (await sql`select id from email_messages where related_id = any(${[...taskIds, ...propIds, ...appIds]})`).map((r) => r.id);
  await sql`delete from automation_runs where (automation = 'EMAIL' and payload ->> 'email_id' = any(${emails}))
    or (automation in ('AUT-07', 'AUT-08') and payload ->> 'application_id' = any(${appIds}))
    or event_key = any(${ccIds.map((id) => `customer_case:${id}`)})`;
  await sql`delete from email_messages where id = any(${emails})`;
  await sql`delete from status_events where record_id = any(${[...ccIds, ...caseIds, ...inqIds, ...taskIds, ...propIds]})`;
  await sql`delete from tasks where id = any(${taskIds})`;
  await sql`delete from finance_applications where id = any(${appIds})`;
  await sql`delete from customer_cases where id = any(${ccIds})`;
  await sql`delete from inquiries where id = any(${inqIds})`;
  for (const id of createdUsers) await service.auth.admin.deleteUser(id);
  await sql`delete from entities where external_ref like ${like}`;
  if (batchId) await sql`delete from import_batches where id = ${batchId}`;
  for (const [bucket, paths] of Object.entries(files)) if (paths.length) await service.storage.from(bucket).remove(paths);
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed: the whole workflow runs end to end');
process.exit(failures ? 1 : 0);
