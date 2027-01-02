// Day 11 privacy and permission test: one building with two customers in
// the same region, their partner, another partner, a visitor and the admin.
// Every role reads every table and view through the API, and the rows it
// gets are compared with the access model; then every role tries the writes
// it must not make, the files it must not open and the admin-only functions.
// Test rows and accounts get a unique prefix and are removed afterwards.
//
//   npm run verify:privacy        (needs `npm run seed`)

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
const PREFIX = `vp${Date.now()}-`;
const PASSWORD = `${randomBytes(12).toString('base64url')}!a1`; // only for the throwaway test accounts
let failures = 0;
let passes = 0;
const check = (name, ok, detail = '') => {
  if (ok) passes++;
  else { failures++; console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`); }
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

const [r01] = await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng
    from regions r where r.code = 'R01'`;
const [dp] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;
const uploaded = [];

try {
  // --- fixture ----------------------------------------------------------------
  const [bld] = await sql`
    insert into entities (external_ref, name, region_id, geom)
    values (${PREFIX + 'BLD'}, 'Privacy Building', ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(${r01.lng}, ${r01.lat}), 4326)) returning id`;
  await sql`insert into subunits (entity_id, external_ref, name, attributes)
    select ${bld.id}, g::text, 'Unit ' || g, '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}'
      from generate_series(1, 2) g`;
  const [theCase] = await sql`select id, public_slug, partner_id from cases where entity_id = ${bld.id}`;
  const units = await sql`select id from subunits where entity_id = ${bld.id} order by external_ref`;
  const [p1Row] = await sql`select id, email from partners where id = ${theCase.partner_id}`;
  const [p2Row] = await sql`select id, email from partners where active and (region_id is distinct from ${r01.id}) order by email limit 1`;

  const anon = newClient();
  const admin = await signIn('admin@example.test');
  const P1 = await signIn(p1Row.email);
  const P2 = await signIn(p2Row.email);
  const A = await signUp('Alice Private');
  const B = await signUp('Bob Private');
  const ccA = (await A.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[0].id, p_consent_text_id: dp.id })).data;
  const ccB = (await B.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[1].id, p_consent_text_id: dp.id })).data;
  if (!ccA || !ccB) throw new Error('registration failed');

  const [propA] = await sql`insert into proposals (customer_case_id, version, status, sent_at, total_price)
    values (${ccA}, 1, 'sent', now(), 118000) returning id`;
  const [propDraftB] = await sql`insert into proposals (customer_case_id, version, status, total_price)
    values (${ccB}, 1, 'draft', 99000) returning id`;
  const pathA = `${ccA}/${PREFIX}income.pdf`;
  const up = await A.storage.from('documents').upload(pathA, new Blob(['%PDF-1.4 private'], { type: 'application/pdf' }), { contentType: 'application/pdf' });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  uploaded.push(pathA);
  const docIns = await A.from('documents').insert({ customer_case_id: ccA, doc_type: 'income_proof', storage_path: pathA, file_name: 'income.pdf', size_bytes: 16 }).select('id').single();
  if (docIns.error) throw new Error(`document: ${docIns.error.message}`);
  const [appA] = await sql`insert into finance_applications (customer_case_id, status, funding_type, requested_amount)
    values (${ccA}, 'draft', 'financing', 150000) returning id`;
  await sql`insert into finance_status_events (application_id, status, source, message) values (${appA.id}, 'draft', 'customer', ${PREFIX})`;
  const [mailA] = await sql`insert into email_messages (template, to_address, to_user_id, subject, body, related_table, related_id, status)
    values ('proposal_reminder', ${A.email}, ${A.userId}, 'x', 'x', 'proposals', ${propA.id}, 'sent') returning id`;
  const [mailP1] = await sql`insert into email_messages (template, to_address, partner_id, subject, body, related_table, related_id, status)
    values ('task_reminder', ${p1Row.email}, ${p1Row.id}, 'x', 'x', 'customer_cases', ${ccA}, 'sent') returning id`;
  const inq = (await anon.rpc('submit_inquiry', { p_name: 'Ivy Inquirer', p_email: `${PREFIX}ivy@example.test`, p_consent_text_id: dp.id, p_case_slug: theCase.public_slug })).data;
  const [inqRow] = await sql`select id from inquiries where email = ${`${PREFIX}ivy@example.test`}`;
  if (!inqRow) throw new Error(`inquiry failed ${JSON.stringify(inq)}`);

  const roles = { anon, A, B, P1, P2, admin };
  const ids = {
    ccA, ccB, propA: propA.id, propDraftB: propDraftB.id, doc: docIns.data.id, app: appA.id, mailA: mailA.id, mailP1: mailP1.id,
    inq: inqRow.id, bld: bld.id, case: theCase.id, p1: p1Row.id, p2: p2Row.id,
  };

  // --- read matrix: [table, column, ids, expected count per role] -----------------
  // columns: anon, A, B, P1, P2, admin
  const reads = [
    ['customer_cases', 'id', [ccA, ccB], [0, 1, 1, 2, 0, 2]],
    ['customer_case_overview', 'id', [ccA, ccB], [0, 1, 1, 2, 0, 2]],
    ['proposals', 'id', [ids.propA, ids.propDraftB], [0, 1, 0, 2, 0, 2]],
    ['proposal_overview', 'id', [ids.propA, ids.propDraftB], [0, 1, 0, 2, 0, 2]],
    ['documents', 'id', [ids.doc], [0, 1, 0, 1, 0, 1]],
    ['finance_applications', 'id', [ids.app], [0, 1, 0, 1, 0, 1]],
    ['finance_application_overview', 'id', [ids.app], [0, 1, 0, 1, 0, 1]],
    ['finance_status_events', 'application_id', [ids.app], [0, 1, 0, 1, 0, 1]],
    ['consents', 'customer_case_id', [ccA, ccB], [0, 1, 1, 2, 0, 2]],
    ['email_messages', 'id', [ids.mailA, ids.mailP1], [0, 1, 0, 1, 0, 2]],
    ['profiles', 'id', [A.userId, B.userId], [0, 1, 1, 2, 0, 2]],
    ['entities', 'id', [ids.bld], [0, 1, 1, 1, 0, 1]],
    ['subunits', 'id', units.map((u) => u.id), [0, 1, 1, 2, 0, 2]],
    ['opportunities', 'entity_id', [ids.bld], [0, 0, 0, 1, 0, 1]],
    ['cases', 'id', [ids.case], [0, 0, 0, 1, 0, 1]],
    ['case_overview', 'id', [ids.case], [0, 0, 0, 1, 0, 1]],
    ['inquiries', 'id', [ids.inq], [0, 0, 0, 1, 0, 1]],
    ['inquiry_overview', 'id', [ids.inq], [0, 0, 0, 1, 0, 1]],
    ['partners', 'id', [ids.p1, ids.p2], [0, 0, 0, 1, 1, 2]],
    ['tasks', 'related_id', [ccA, ccB], [0, 0, 0, 2, 0, 2]],
    ['task_overview', 'related_id', [ccA, ccB], [0, 0, 0, 2, 0, 2]],
    ['automation_runs', 'event_key', [`customer_case:${ccA}`, `customer_case:${ccB}`], [0, 0, 0, 0, 0, 2]],
  ];
  const names = Object.keys(roles);
  for (const [table, col, list, expected] of reads) {
    for (const [i, role] of names.entries()) {
      const { data, error } = await roles[role].from(table).select(col).in(col, list);
      // a permission error counts as 0 rows; for tasks/events several rows per key are fine
      const n = error ? 0 : new Set((data ?? []).map((r) => r[col])).size;
      check(`${role} reads ${table}: ${expected[i]}`, n === expected[i], `got ${n}${error ? `, ${error.message}` : ''}`);
    }
  }
  // whole-table reads that must be empty for the non-admin roles
  for (const table of ['app_settings', 'scoring_rules', 'import_batches', 'import_review_rows', 'automation_runs', 'email_messages', 'status_events']) {
    for (const role of ['anon', 'A', 'B']) {
      const { data, error } = await roles[role].from(table).select('*').limit(50);
      const others = (data ?? []).filter((r) => table !== 'email_messages' || r.to_user_id !== roles[role].userId);
      check(`${role} reads nothing (else) in ${table}`, !!error || others.length === 0, `${others.length} rows`);
    }
  }
  const { data: p1Events } = await P1.from('status_events').select('partner_id').limit(500);
  check('a partner reads only its own history', (p1Events ?? []).every((e) => e.partner_id === ids.p1));
  const { data: p1Ents } = await P1.from('entities').select('region_id').limit(1000);
  check('a partner reads only entities of its region', (p1Ents ?? []).length > 0 && p1Ents.every((e) => e.region_id === r01.id));

  // --- writes that must not happen ---------------------------------------------------
  const rowsChanged = async (p) => {
    const { data, error } = await p;
    return error ? 0 : (data ?? []).length;
  };
  const attempts = [
    ['A moves its case to another partner', () => A.from('customer_cases').update({ partner_id: ids.p2 }).eq('id', ccA).select()],
    ['A approves its own financing', () => A.from('finance_applications').update({ status: 'approved_in_simulation' }).eq('id', ids.app).select()],
    ['A writes a proposal', () => A.from('proposals').insert({ customer_case_id: ccA, version: 9, status: 'accepted' }).select()],
    ['A makes itself admin', () => A.from('profiles').update({ role: 'admin' }).eq('id', A.userId).select()],
    ['A deletes its consent', () => A.from('consents').delete().eq('customer_case_id', ccA).select()],
    ['A changes a setting', () => A.from('app_settings').update({ value: {} }).eq('key', 'pricing').select()],
    ['A writes a status history row', () => A.from('status_events').insert({ record_table: 'customer_cases', record_id: ccA, to_status: 'closed' }).select()],
    ['B adds a document to A\'s case', () => B.from('documents').insert({ customer_case_id: ccA, doc_type: 'other', storage_path: `${ccA}/${PREFIX}b.pdf` }).select()],
    ['A registers a document without uploading the file', () => A.from('documents').insert({ customer_case_id: ccA, doc_type: 'quote', storage_path: `${ccA}/${PREFIX}nofile.pdf` }).select()],
    ['A registers a document path in another case\'s folder', () => A.from('documents').insert({ customer_case_id: ccA, doc_type: 'quote', storage_path: `${ccB}/${PREFIX}x.pdf` }).select()],
    ['B deletes A\'s document', () => B.from('documents').delete().eq('id', ids.doc).select()],
    ['B reads A\'s case through a customer case update', () => B.from('customer_cases').update({ status: 'closed' }).eq('id', ccA).select()],
    ['P1 changes its own region', () => P1.from('partners').update({ region_id: null }).eq('id', ids.p1).select()],
    ['P1 reassigns the inquiry to P2', () => P1.from('inquiries').update({ partner_id: ids.p2 }).eq('id', ids.inq).select()],
    ['P1 edits the customer\'s profile', () => P1.from('profiles').update({ full_name: 'x' }).eq('id', A.userId).select()],
    ['P1 writes a proposal directly', () => P1.from('proposals').insert({ customer_case_id: ccA, version: 9 }).select()],
    ['P1 sends an email', () => P1.from('email_messages').insert({ template: 'x', to_address: 'x@example.test', subject: 'x', body: 'x' }).select()],
    ['P2 updates P1\'s inquiry', () => P2.from('inquiries').update({ status: 'contacted' }).eq('id', ids.inq).select()],
    ['P2 updates P1\'s case', () => P2.from('cases').update({ status: 'won' }).eq('id', ids.case).select()],
    ['P2 adds a document to A\'s case', () => P2.from('documents').insert({ customer_case_id: ccA, doc_type: 'other', storage_path: `${ccA}/${PREFIX}p2.pdf` }).select()],
    ['a visitor writes an inquiry row directly', () => anon.from('inquiries').insert({ name: 'x', email: 'x@example.test' }).select()],
    ['a visitor reads profiles by updating them', () => anon.from('profiles').update({ full_name: 'x' }).neq('id', '00000000-0000-0000-0000-000000000000').select()],
  ];
  for (const [name, fn] of attempts) check(`refused: ${name}`, (await rowsChanged(fn())) === 0);
  const [{ role: aRole }] = await sql`select role from profiles where id = ${A.userId}`;
  const [{ partner_id: ccPartner }] = await sql`select partner_id from customer_cases where id = ${ccA}`;
  const [{ status: appStatus }] = await sql`select status from finance_applications where id = ${ids.app}`;
  check('and nothing changed in the database', aRole === 'customer' && ccPartner === ids.p1 && appStatus === 'draft');
  const own = await A.from('profiles').update({ full_name: 'Alice P.' }).eq('id', A.userId).select();
  check('a customer may change its own name (allowed write still works)', own.data?.length === 1, own.error?.message);

  // --- files ---------------------------------------------------------------------------
  for (const [role, allowed] of [['anon', false], ['A', true], ['B', false], ['P1', true], ['P2', false], ['admin', true]]) {
    const { data, error } = await roles[role].storage.from('documents').download(pathA);
    check(`${role} ${allowed ? 'opens' : 'cannot open'} A's document file`, allowed ? !error && !!data : !!error);
  }
  for (const role of ['B', 'P2', 'anon']) {
    const p = `${ccA}/${PREFIX}${role}-upload.pdf`;
    const { error } = await roles[role].storage.from('documents').upload(p, new Blob(['x'], { type: 'application/pdf' }), { contentType: 'application/pdf' });
    if (!error) uploaded.push(p);
    check(`${role} cannot upload into A's folder`, !!error);
  }
  const rm = await B.storage.from('documents').remove([pathA]);
  const stillThere = await A.storage.from('documents').download(pathA);
  check("B cannot delete A's file", !stillThere.error, JSON.stringify(rm.data));
  for (const role of ['A', 'P1', 'anon']) {
    const { error } = await roles[role].storage.from('imports').list();
    const { data: listed } = await roles[role].storage.from('imports').list();
    check(`${role} cannot list the import files`, !!error || (listed ?? []).length === 0);
  }

  // --- admin-only functions ----------------------------------------------------------------
  const z = '00000000-0000-0000-0000-000000000000';
  const adminOnly = [
    ['get_dashboard', {}], ['refresh_dashboard', {}], ['run_reminders_now', {}], ['rescore_all', {}], ['regenerate_qr_codes', {}],
    ['set_pricing', { p_pricing: {} }], ['set_region', { p_id: z, p_code: 'X', p_name: 'X', p_geojson: {} }],
    ['update_partner', { p_id: ids.p1, p_name: 'x', p_email: 'x@example.test', p_region_id: null, p_active: false }],
    ['simulate_provider_status', { p_id: ids.app, p_status: 'approved_in_simulation' }],
    ['resolve_import_review', { p_id: z }], ['generate_case', { p_entity_id: ids.bld }],
    ['reassign_inquiry', { p_id: ids.inq, p_partner_id: ids.p2 }],
  ];
  for (const [fn, args] of adminOnly) {
    for (const role of ['anon', 'A', 'P1']) {
      const { error } = await roles[role].rpc(fn, args);
      check(`${role} cannot call ${fn}`, !!error && (error.code === '42501' || /permission denied|only an admin|only the admin|sign in/i.test(error.message)),
        error ? `${error.code} ${error.message}` : 'no error');
    }
  }
  const { data: geo } = await P1.rpc('region_geojson', { p_id: r01.id });
  check('a partner gets no region boundary from the admin function', geo === null);
  const { data: p1Inq } = await sql`select partner_id from inquiries where id = ${ids.inq}`.then((r) => ({ data: r[0] }));
  const [{ active: p1Active }] = await sql`select active from partners where id = ${ids.p1}`;
  check('and the refused calls changed nothing', p1Inq.partner_id === ids.p1 && p1Active === true);

  // --- other customers' functions --------------------------------------------------------------
  const customerFns = [
    ['finance_defaults', { p_customer_case_id: ccA }],
    ['save_finance_application', { p_customer_case_id: ccA, p_funding_type: 'financing', p_requested_amount: 100000 }],
    ['submit_finance_application', { p_id: ids.app }],
    ['cancel_finance_application', { p_id: ids.app }],
    ['respond_to_proposal', { p_id: ids.propA, p_accept: false }],
    ['proposal_defaults', { p_customer_case_id: ccA }],
  ];
  for (const [fn, args] of customerFns) {
    for (const role of ['B', 'P2', 'anon']) {
      const { error } = await roles[role].rpc(fn, args);
      check(`${role} cannot use ${fn} on A's case`, !!error, 'no error');
    }
  }

  // --- the public inquiry form cannot be flooded ---------------------------------------------------
  const flood = `${PREFIX}flood@example.test`;
  await sql`insert into inquiries (name, email, created_at) select 'Flood', ${flood}, now() - make_interval(mins => g * 11) from generate_series(1, 5) g`;
  const f1 = await anon.rpc('submit_inquiry', { p_name: 'Flood', p_email: flood, p_consent_text_id: dp.id, p_case_slug: theCase.public_slug });
  check('one email address can send at most 5 inquiries an hour', /Too many (requests|inquiries)/.test(f1.error?.message ?? ''), f1.error?.message ?? 'accepted');
  const [{ value: limits }] = await sql`select value from app_settings where key = 'inquiry_limits'`;
  const [{ n: lastHour }] = await sql`select count(*)::int as n from inquiries where created_at > now() - interval '1 hour'`;
  await sql`update app_settings set value = ${sql.json({ ...limits, total_per_hour: lastHour })} where key = 'inquiry_limits'`;
  const f2 = await anon.rpc('submit_inquiry', { p_name: 'Someone New', p_email: `${PREFIX}new@example.test`, p_consent_text_id: dp.id, p_case_slug: theCase.public_slug });
  await sql`update app_settings set value = ${sql.json(limits)} where key = 'inquiry_limits'`;
  check('and everyone together at most total_per_hour (a setting)', /Too many requests/.test(f2.error?.message ?? ''), f2.error?.message ?? 'accepted');
  const f3 = await anon.rpc('submit_inquiry', { p_name: 'Someone New', p_email: `${PREFIX}new@example.test`, p_consent_text_id: dp.id, p_case_slug: theCase.public_slug });
  check('below the limits the form works', !f3.error, f3.error?.message);

  // --- deleting an account removes that person's data ----------------------------------------------
  const { error: delErr } = await service.auth.admin.deleteUser(A.userId);
  const [gone] = await sql`select (select count(*) from customer_cases where id = ${ccA})::int as cc,
    (select count(*) from email_messages where id = ${ids.mailA})::int as mail,
    (select count(*) from finance_applications where id = ${ids.app})::int as app,
    (select count(*) from consents where customer_case_id = ${ccA})::int as consents,
    (select count(*) from documents where id = ${ids.doc})::int as docs`;
  check("deleting a customer's account deletes its case, application, documents, consents and emails",
    !delErr && Object.values(gone).every((n) => n === 0), delErr?.message ?? JSON.stringify(gone));

  // --- the public page --------------------------------------------------------------------------
  const { data: pub } = await anon.rpc('get_public_case', { p_slug: theCase.public_slug });
  const text = JSON.stringify(pub ?? {});
  check('the public QR page shows the case number and general info only',
    !!pub?.case_number && ![A.email, B.email, 'Alice', 'Bob', 'Ivy', 'income', '118000', '150000'].some((s) => text.includes(s)), text.slice(0, 200));
} finally {
  const like = PREFIX + '%';
  const ccIds = (await sql`select cc.id from customer_cases cc join entities e on e.id = cc.entity_id where e.external_ref like ${like}`).map((r) => r.id);
  const caseIds = (await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${like}`).map((r) => r.id);
  const inqIds = (await sql`select id from inquiries where email like ${like}`).map((r) => r.id);
  const taskIds = (await sql`select id from tasks where related_id = any(${[...ccIds, ...caseIds, ...inqIds]})`).map((r) => r.id);
  await sql`delete from email_messages where related_id = any(${[...ccIds, ...(await sql`select id from proposals where customer_case_id = any(${ccIds})`).map((r) => r.id)]})`;
  await sql`delete from status_events where record_id = any(${[...ccIds, ...caseIds, ...inqIds, ...taskIds]})`;
  await sql`delete from tasks where id = any(${taskIds})`;
  await sql`delete from automation_runs where event_key = any(${[...ccIds.map((id) => `customer_case:${id}`), ...inqIds.map((id) => `inquiry:${id}`)]})`;
  await sql`delete from finance_applications where customer_case_id = any(${ccIds})`;
  await sql`delete from customer_cases where id = any(${ccIds})`;
  await sql`delete from inquiries where id = any(${inqIds})`;
  if (uploaded.length) await service.storage.from('documents').remove(uploaded);
  for (const id of createdUsers) await service.auth.admin.deleteUser(id);
  await sql`delete from entities where external_ref like ${like}`;
  await sql.end();
}

console.log(`\n${passes} checks passed${failures ? `, ${failures} failed` : ''}`);
process.exit(failures ? 1 : 0);
