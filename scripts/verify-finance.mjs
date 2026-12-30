// Day 9 acceptance check for finance applications (AUT-07, AUT-08) with the
// Mock Provider: two customers in one building make two separate
// applications that get different provider responses (documents missing then
// approved, and declined); neither sees the other's financial information;
// self-funding, cancelling, the signed webhook (bad signature, replay, old
// events) and the admin's simulated statuses. Test rows and accounts get a
// unique prefix and are removed afterwards.
//
//   npm run verify:finance          (needs `npm run seed` and the Edge Functions)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `vf${Date.now()}-`;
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
const statusOf = async (id) => (await sql`select status from finance_applications where id = ${id}`)[0]?.status;
const waitFor = async (id, statuses, ms = 30000) => {
  const end = Date.now() + ms;
  let s;
  while (Date.now() < end) {
    s = await statusOf(id);
    if (statuses.includes(s)) return s;
    await sleep(400);
  }
  return s;
};
const webhook = (body, signature) => fetch(`${SUPABASE_URL}/functions/v1/finance-webhook`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(signature ? { 'x-provider-signature': signature } : {}) }, body,
});

const [r01] = await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng,
         p.id as partner_id, p.email as partner_email
    from regions r join partners p on p.region_id = r.id and p.active
   where r.code = 'R01' order by p.created_at limit 1`;
const [dp] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;
const [fc] = await sql`select id from consent_texts where consent_type = 'finance_application' and active order by version desc limit 1`;
const [{ value: mockBefore }] = await sql`select value from app_settings where key = 'mock_provider'`;
const appIds = [];

try {
  await sql`update app_settings set value = ${sql.json({ ...mockBefore, delay_seconds: 0 })} where key = 'mock_provider'`;

  // --- a building in R01 with four units, four customers ----------------------
  const [bld] = await sql`
    insert into entities (external_ref, name, region_id, geom)
    values (${PREFIX + 'BLD'}, 'Finance Building', ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(${r01.lng}, ${r01.lat}), 4326)) returning id`;
  await sql`insert into subunits (entity_id, external_ref, name, attributes)
    select ${bld.id}, g::text, 'Unit ' || g, '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}'
      from generate_series(1, 4) g`;
  const [theCase] = await sql`select id, public_slug from cases where entity_id = ${bld.id}`;
  const units = await sql`select id from subunits where entity_id = ${bld.id} order by external_ref`;
  const [anna, ben, cara, dan] = await Promise.all(['Anna Fin', 'Ben Fin', 'Cara Fin', 'Dan Fin'].map(signUp));
  const cc = {};
  for (const [i, c] of [anna, ben, cara, dan].entries()) {
    const { data, error } = await c.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[i].id, p_consent_text_id: dp.id });
    if (error) throw new Error(`register: ${error.message}`);
    cc[c.email] = data;
  }
  const ccA = cc[anna.email], ccB = cc[ben.email], ccC = cc[cara.email], ccD = cc[dan.email];
  const partner = await signIn(r01.partner_email);
  const admin = await signIn('admin@example.test');

  // --- the form ------------------------------------------------------------------
  const { data: def } = await anna.rpc('finance_defaults', { p_customer_case_id: ccA });
  check('the form gets ILS, the average demo amount and the required documents',
    def?.currency === 'ILS' && Number(def.average_amount) === 100000 && Number(def.suggested_amount) === 100000
    && def.required_documents.includes('income_proof'), JSON.stringify(def));
  check("a customer cannot read another customer's finance form",
    (await err(ben.rpc('finance_defaults', { p_customer_case_id: ccA }))) !== null);

  // --- Anna: documents missing, then approved --------------------------------------
  check('financing needs an amount',
    /amount/.test((await err(anna.rpc('save_finance_application', { p_customer_case_id: ccA, p_funding_type: 'financing' }))) ?? ''));
  check('the amount must be within the limits',
    /between/.test((await err(anna.rpc('save_finance_application', { p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 9e6 }))) ?? ''));
  const { data: appA, error: saveErr } = await anna.rpc('save_finance_application', {
    p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 120000, p_note: 'Test' });
  appIds.push(appA);
  check('customer A saves a draft application', !saveErr && (await statusOf(appA)) === 'draft', saveErr?.message);
  const { data: again } = await anna.rpc('save_finance_application', {
    p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 110000 });
  const [rowA] = await sql`select requested_amount from finance_applications where id = ${appA}`;
  check('saving again changes the same draft (one application per user and unit)', again === appA && Number(rowA.requested_amount) === 110000);

  const ins = await anna.from('finance_applications').insert({ customer_case_id: ccA, payload: {} });
  await anna.from('finance_applications').update({ status: 'approved_in_simulation' }).eq('id', appA);
  check('a customer cannot write applications or set a status directly', !!ins.error && (await statusOf(appA)) === 'draft');
  check('submitting financing needs the financing consent',
    /consent/.test((await err(anna.rpc('submit_finance_application', { p_id: appA, p_consent_text_id: dp.id }))) ?? ''));
  check('another customer cannot submit it',
    (await err(ben.rpc('submit_finance_application', { p_id: appA, p_consent_text_id: fc.id }))) !== null);

  const subErr = await err(anna.rpc('submit_finance_application', { p_id: appA, p_consent_text_id: fc.id }));
  check('customer A submits', !subErr, subErr);
  const s1 = await waitFor(appA, ['documents_missing', 'approved_in_simulation', 'declined_in_simulation']);
  check('without the required documents the provider answers "documents missing"', s1 === 'documents_missing', s1);
  const [run7] = await sql`select status, payload, result from automation_runs where automation = 'AUT-07' and event_key = ${`finance_submit:${appA}:1`}`;
  check('AUT-07 sent it once and the provider acknowledged it', run7?.status === 'succeeded' && /^MOCK-/.test(run7.result?.provider_ref ?? ''),
    JSON.stringify(run7?.result));
  const payloadText = JSON.stringify(run7?.payload ?? {});
  check('the provider gets no name, email or phone', !payloadText.includes(anna.email) && !/Anna|phone|email/i.test(payloadText), payloadText);
  const [consentRow] = await sql`select c.id from consents c join consent_texts t on t.id = c.consent_text_id
    where c.customer_case_id = ${ccA} and t.consent_type = 'finance_application'`;
  const [appRow] = await sql`select provider_ref, consent_id, submitted_at from finance_applications where id = ${appA}`;
  check('the financing consent is recorded with the application', !!consentRow && appRow.consent_id === consentRow.id && !!appRow.submitted_at);
  check('the customer case moves to financing', (await sql`select status from customer_cases where id = ${ccA}`)[0].status === 'financing');
  const [missTask] = await sql`select partner_id, status from tasks where related_id = ${ccA} and title like 'Financing: documents missing%'`;
  check('the partner gets a "documents missing" task', missTask?.partner_id === r01.partner_id && missTask.status === 'open');

  await sql`insert into documents (customer_case_id, doc_type, storage_path, uploaded_by) values
    (${ccA}, 'quote', ${`${ccA}/${PREFIX}q.pdf`}, ${anna.userId}), (${ccA}, 'income_proof', ${`${ccA}/${PREFIX}i.pdf`}, ${anna.userId})`;
  check('with missing documents the customer may still change and resubmit',
    !(await err(anna.rpc('save_finance_application', { p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 110000 }))));
  await anna.rpc('submit_finance_application', { p_id: appA, p_consent_text_id: fc.id });
  const s2 = await waitFor(appA, ['approved_in_simulation', 'declined_in_simulation']);
  check('after uploading the documents it is approved in simulation', s2 === 'approved_in_simulation', s2);
  const events = await sql`select status, source from finance_status_events where application_id = ${appA} order by received_at, id`;
  const seq = events.map((e) => e.status).join('>');
  check('every status change is in the history',
    seq === 'draft>submitted>under_review>documents_missing>submitted>under_review>approved_in_simulation', seq);
  check('with who caused it', events[0].source === 'customer' && events.at(-1).source === 'provider');
  const tasksA = await sql`select title, status from tasks where related_id = ${ccA} and title like 'Financing:%' order by created_at`;
  check('the partner task moves on to "approved" (the old one is done)',
    tasksA.length === 2 && tasksA[0].status === 'done' && /approved/.test(tasksA[1].title) && tasksA[1].status === 'open', JSON.stringify(tasksA));
  check('a decided application cannot be changed or cancelled',
    (await err(anna.rpc('save_finance_application', { p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 1000 }))) !== null
    && (await err(anna.rpc('cancel_finance_application', { p_id: appA }))) !== null);

  // --- Ben: a different response -----------------------------------------------------
  await sql`insert into documents (customer_case_id, doc_type, storage_path, uploaded_by) values
    (${ccB}, 'quote', ${`${ccB}/${PREFIX}q.pdf`}, ${ben.userId}), (${ccB}, 'income_proof', ${`${ccB}/${PREFIX}i.pdf`}, ${ben.userId})`;
  const { data: appB } = await ben.rpc('save_finance_application', { p_customer_case_id: ccB, p_funding_type: 'financing', p_requested_amount: 400000 });
  appIds.push(appB);
  await ben.rpc('submit_finance_application', { p_id: appB, p_consent_text_id: fc.id });
  const sB = await waitFor(appB, ['approved_in_simulation', 'declined_in_simulation', 'documents_missing']);
  check('a second application in the same building gets its own answer: declined in simulation', sB === 'declined_in_simulation' && appB !== appA, sB);

  // --- separation of financial information ---------------------------------------------
  const { data: aApps } = await anna.from('finance_applications').select('id, requested_amount');
  const { data: aOver } = await anna.from('finance_application_overview').select('id');
  const { data: aEvents } = await anna.from('finance_status_events').select('application_id');
  check('customer A sees only its own application and history',
    aApps?.length === 1 && aApps[0].id === appA && aOver?.length === 1 && aEvents?.length > 0 && aEvents.every((e) => e.application_id === appA));
  const { data: bSees } = await ben.from('finance_applications').select('id').eq('id', appA);
  const { data: bEv } = await ben.from('finance_status_events').select('id').eq('application_id', appA);
  check("customer B cannot see A's application, amount or history", !bSees?.length && !bEv?.length);
  const { data: pApps } = await partner.from('finance_application_overview').select('id, customer_name').in('id', [appA, appB]);
  check('the partner sees both applications of its customers', pApps?.length === 2 && pApps.every((r) => r.customer_name));
  const other = await signIn((await sql`select email from partners where active and region_id <> ${r01.id} order by email limit 1`)[0].email);
  const { data: oApps } = await other.from('finance_application_overview').select('id').in('id', [appA, appB]);
  const { data: vApps } = await newClient().from('finance_applications').select('id');
  check('another partner and a visitor see none', !oApps?.length && !vApps?.length);

  // --- Cara: self-funding, cancel ----------------------------------------------------------
  const { data: appC } = await cara.rpc('save_finance_application', { p_customer_case_id: ccC, p_funding_type: 'self_funding', p_requested_amount: 5 });
  appIds.push(appC);
  const [cRow] = await sql`select requested_amount from finance_applications where id = ${appC}`;
  check('self-funding has no amount', cRow.requested_amount === null);
  check('self-funding is submitted without the financing consent',
    !(await err(cara.rpc('submit_finance_application', { p_id: appC }))) && (await statusOf(appC)) === 'submitted');
  await sleep(500);
  const [run7c] = await sql`select count(*)::int as n from automation_runs where automation = 'AUT-07' and event_key like ${`finance_submit:${appC}:%`}`;
  const [selfTask] = await sql`select id from tasks where related_id = ${ccC} and title like 'Financing:%self-funding'`;
  check('self-funding goes to no provider; the partner gets a task', run7c.n === 0 && !!selfTask);
  check('the customer cancels', !(await err(cara.rpc('cancel_finance_application', { p_id: appC }))) && (await statusOf(appC)) === 'cancelled');
  const { data: appC2, error: c2Err } = await cara.rpc('save_finance_application', { p_customer_case_id: ccC, p_funding_type: 'financing', p_requested_amount: 50000 });
  appIds.push(appC2);
  check('after cancelling a new application can be started', !c2Err && appC2 !== appC, c2Err?.message);

  // --- the webhook -------------------------------------------------------------------
  const [{ s: secret }] = await sql`select decrypted_secret as s from vault.decrypted_secrets where name = 'finance_webhook_secret'`;
  const sign = (body) => createHmac('sha256', secret).update(body).digest('hex');
  const forged = JSON.stringify({ event_id: randomUUID(), application_id: appB, status: 'approved_in_simulation', sent_at: new Date().toISOString() });
  const r1 = await webhook(forged, 'deadbeef');
  const r2 = await webhook(forged);
  check('the webhook refuses a wrong or missing signature', r1.status === 401 && r2.status === 401 && (await statusOf(appB)) === 'declined_in_simulation');
  const old = JSON.stringify({ event_id: randomUUID(), application_id: appB, status: 'under_review', sent_at: new Date(Date.now() - 3600e3).toISOString() });
  check('the webhook refuses an old event', (await webhook(old, sign(old))).status === 400);
  const late = JSON.stringify({ event_id: randomUUID(), application_id: appB, status: 'approved_in_simulation', message: 'late', sent_at: new Date().toISOString() });
  const l1 = await (await webhook(late, sign(late))).json();
  const l2 = await (await webhook(late, sign(late))).json();
  check('a repeated event is processed once', l1.accepted && !l1.duplicate && l2.duplicate === true, JSON.stringify([l1, l2]));
  const [ignored] = await sql`select message from finance_status_events where application_id = ${appB} and message like 'Ignored%'`;
  check('a late event cannot change a decided application', (await statusOf(appB)) === 'declined_in_simulation' && !!ignored);

  // --- the admin simulates provider answers ---------------------------------------------
  await sql`update app_settings set value = ${sql.json({ ...mockBefore, delay_seconds: 0, required_documents: ['floor_plan'] })} where key = 'mock_provider'`;
  const { data: appD } = await dan.rpc('save_finance_application', { p_customer_case_id: ccD, p_funding_type: 'financing', p_requested_amount: 80000 });
  appIds.push(appD);
  await dan.rpc('submit_finance_application', { p_id: appD, p_consent_text_id: fc.id });
  check('the provider rules are settings (here: a floor plan is required)', (await waitFor(appD, ['documents_missing'])) === 'documents_missing');
  check('a partner or customer cannot simulate provider answers',
    (await err(partner.rpc('simulate_provider_status', { p_id: appD, p_status: 'approved_in_simulation' }))) !== null
    && (await err(dan.rpc('simulate_provider_status', { p_id: appD, p_status: 'approved_in_simulation' }))) !== null);
  await admin.rpc('simulate_provider_status', { p_id: appD, p_status: 'under_review', p_message: 'Checking' });
  const d1 = await waitFor(appD, ['under_review']);
  await admin.rpc('simulate_provider_status', { p_id: appD, p_status: 'declined_in_simulation' });
  const d2 = await waitFor(appD, ['declined_in_simulation']);
  check('the admin makes the mock provider send any status', d1 === 'under_review' && d2 === 'declined_in_simulation', `${d1} ${d2}`);
  const { data: dApp } = await dan.from('finance_applications').select('status, status_message').eq('id', appD).single();
  check('the customer sees the provider status and message', dApp?.status === 'declined_in_simulation' && !!dApp.status_message);
} finally {
  await sql`update app_settings set value = ${sql.json(mockBefore)} where key = 'mock_provider'`;
  const ccs = await sql`select cc.id from customer_cases cc join entities e on e.id = cc.entity_id where e.external_ref like ${PREFIX + '%'}`;
  const ccIds = ccs.map((r) => r.id);
  const cases = await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${PREFIX + '%'}`;
  const caseIds = cases.map((r) => r.id);
  const allApps = (await sql`select id from finance_applications where customer_case_id = any(${ccIds})`).map((r) => r.id);
  const taskIds = (await sql`select id from tasks where related_id = any(${[...ccIds, ...caseIds]})`).map((r) => r.id);
  await sql`delete from status_events where record_id = any(${[...ccIds, ...caseIds, ...taskIds]})`;
  await sql`delete from tasks where id = any(${taskIds})`;
  await sql`delete from automation_runs where (automation = 'AUT-07' and payload ->> 'application_id' = any(${allApps}))
                                           or (automation = 'AUT-08' and payload ->> 'application_id' = any(${allApps}))
                                           or event_key = any(${ccIds.map((id) => `customer_case:${id}`)})`;
  await sql`delete from finance_applications where id = any(${allApps})`;
  await sql`delete from documents where customer_case_id = any(${ccIds})`;
  await sql`delete from customer_cases where id = any(${ccIds})`;
  for (const id of createdUsers) await service.auth.admin.deleteUser(id);
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
