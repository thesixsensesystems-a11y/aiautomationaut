// Day 5 acceptance check for AUT-03 (digital case, page, QR code) and AUT-04
// (inquiry assignment). Every test row gets a unique prefix and is removed
// afterwards, QR images included.
//
//   npm run verify:cases          (needs `npm run seed` first)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `vc${Date.now()}-`;
const [{ now: startedAt }] = await sql`select now()`;
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const newClient = () => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const signIn = async (email) => {
  const c = newClient();
  const { error } = await c.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  return c;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A point inside a region, and that region's partner
const regionInfo = async (code) => (await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng,
         p.id as partner_id, p.email as partner_email
    from regions r left join partners p on p.region_id = r.id and p.active
   where r.code = ${code}
   order by p.created_at limit 1`)[0];

const r01 = await regionInfo('R01');
const r05 = await regionInfo('R05');

async function makeEntity(ref, region, entityAttrs, subunits) {
  const [e] = await sql`
    insert into entities (external_ref, name, address, municipality, region_id, geom, attributes)
    values (${PREFIX + ref}, ${'Test ' + ref}, 'Teststraat 1', 'Testdorp', ${region.id},
            extensions.st_setsrid(extensions.st_makepoint(${region.lng}, ${region.lat}), 4326),
            ${sql.json(entityAttrs)})
    returning id`;
  if (subunits.length) {
    await sql`insert into subunits ${sql(subunits.map((a, i) => ({ entity_id: e.id, external_ref: String(i + 1), name: `Unit ${i + 1}`, attributes: a })))}`;
  }
  return e.id;
}
const caseOf = async (entityId) => (await sql`select * from cases where entity_id = ${entityId}`)[0];
const inquiry = async (id) => (await sql`select * from inquiries where id = ${id}`)[0];
const lastRun = async (automation, like) => (await sql`
  select status, result, last_error from automation_runs
   where automation = ${automation} and created_at >= ${startedAt} and event_key like ${like}
   order by created_at desc limit 1`)[0];

const anon = newClient();
const [consent] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;
const submit = (args) => anon.rpc('submit_inquiry', { p_consent_text_id: consent.id, ...args });
const slugs = [];

try {
  check('region R01 and R05 each have a partner', !!r01?.partner_id && !!r05?.partner_id);

  // --- AUT-03: a case for every new opportunity ----------------------------
  // every criterion at its best value: score 100
  const hot = await makeEntity('HOT', r01, { building_year: 1950 },
    [{ area_m2: 5000, annual_consumption: 500000, energy_label: 'G' }]);
  const cold = await makeEntity('COLD', r01, {}, []);
  const c = await caseOf(hot);
  check('an opportunity gets a case automatically', !!c);
  check('case number and public slug', /^CASE-\d{6}$/.test(c?.case_number ?? '') && /^[0-9a-f]{18}$/.test(c?.public_slug ?? ''),
    `${c?.case_number} ${c?.public_slug}`);
  check('the case gets the partner of its region', c?.partner_id === r01.partner_id);
  const run03 = await lastRun('AUT-03', 'opportunities:%');
  check('AUT-03 run logged and succeeded', run03?.status === 'succeeded' && run03.result?.created >= 1, JSON.stringify(run03));
  check('an entity below the threshold gets no case', !(await caseOf(cold)));
  if (c) slugs.push(c.public_slug);

  // rescoring an entity that already has a case does not create a second one
  await sql`update subunits set attributes = attributes || '{"area_m2": 4900}' where entity_id = ${hot}`;
  check('rescoring keeps the one case', (await sql`select count(*)::int as n from cases where entity_id = ${hot}`)[0].n === 1
    && (await caseOf(hot)).case_number === c.case_number);

  // --- AUT-03-QR ------------------------------------------------------------
  let qr;
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(500)) {
    qr = await caseOf(hot);
    if (qr.qr_path) break;
  }
  const runQr = await lastRun('AUT-03-QR', 'cases:%');
  check('QR code drawn and stored', !!qr?.qr_path, JSON.stringify(runQr));
  if (qr?.qr_path) {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/public/qr-codes/${qr.qr_path}`);
    const body = await res.text();
    check('QR image is public and is an SVG', res.ok && body.includes('<svg'), `${res.status}`);
  }
  check('AUT-03-QR run succeeded', runQr?.status === 'succeeded' && runQr.result?.generated >= 1, JSON.stringify(runQr));

  // --- the public page --------------------------------------------------------
  const { data: page, error: pageError } = await anon.rpc('get_public_case', { p_slug: c.public_slug });
  check('a visitor opens the case page without signing in', !pageError && page?.case_number === c.case_number, pageError?.message);
  const [{ value: allowed }] = await sql`select value from app_settings where key = 'public_case_fields'`;
  check('the page shows only the allowed fields', page && allowed.every((f) => f in page)
    && Object.keys(page).every((k) => allowed.includes(k) || ['case_number', 'slug', 'qr_path', 'consent'].includes(k))
    && !('address' in page) && !('score' in page) && !('partner_name' in page), JSON.stringify(page));
  check('the page carries the consent text', page?.consent?.id === consent.id);
  const { data: none } = await anon.rpc('get_public_case', { p_slug: 'does-not-exist' });
  check('an unknown slug shows nothing', none === null);
  const { data: rawCases } = await anon.from('cases').select('id').limit(1);
  check('a visitor cannot read the cases table', !rawCases?.length);

  // --- AUT-04: inquiry from the case page -----------------------------------
  const qrEmail = `${PREFIX}qr@example.test`;
  const { data: sentQr, error: qrErr } = await submit({ p_name: 'QR Visitor', p_email: qrEmail, p_case_slug: c.public_slug, p_message: 'Interested' });
  check('a visitor sends an inquiry from the case page', !qrErr && !!sentQr?.inquiry_id, qrErr?.message);
  const iq = sentQr && await inquiry(sentQr.inquiry_id);
  check('assigned to the case partner', iq?.partner_id === r01.partner_id && iq.status === 'assigned'
    && iq.region_id === r01.id && iq.source === 'qr_page' && iq.consent_text_id === consent.id, JSON.stringify(iq));
  const run04 = await lastRun('AUT-04', `inquiry:${sentQr?.inquiry_id}`);
  check('AUT-04 run logged and succeeded', run04?.status === 'succeeded' && run04.result?.assigned === true, JSON.stringify(run04));
  const [task] = await sql`select * from tasks where related_table = 'inquiries' and related_id = ${sentQr?.inquiry_id ?? null}`;
  check('the partner gets a follow-up task with a due date', task?.partner_id === r01.partner_id && task.assignee_role === 'partner'
    && task.due_at > new Date(), JSON.stringify(task));
  const { data: again } = await submit({ p_name: 'QR Visitor', p_email: qrEmail, p_case_slug: c.public_slug });
  check('sending the same form twice keeps one inquiry', again?.duplicate === true && again.inquiry_id === sentQr?.inquiry_id);

  // --- AUT-04: website inquiry, partner found by location (PostGIS) --------
  const { data: sentWeb, error: webErr } = await submit({ p_name: 'Web Visitor', p_email: `${PREFIX}web@example.test`,
    p_lat: r05.lat, p_lng: r05.lng, p_address: 'Somewhere in R05' });
  const iw = sentWeb && await inquiry(sentWeb.inquiry_id);
  check('a website inquiry goes to the partner of the region it is in', !webErr && iw?.partner_id === r05.partner_id
    && iw.region_id === r05.id && iw.source === 'website' && iw.status === 'assigned', webErr?.message ?? JSON.stringify(iw));

  const { data: sentOut } = await submit({ p_name: 'Far Visitor', p_email: `${PREFIX}far@example.test`, p_lat: 0, p_lng: 0 });
  const io = sentOut && await inquiry(sentOut.inquiry_id);
  const [adminTask] = await sql`select * from tasks where related_table = 'inquiries' and related_id = ${sentOut?.inquiry_id ?? null}`;
  check('a location outside every region stays unassigned and makes an admin task',
    io?.partner_id === null && io.status === 'new' && adminTask?.assignee_role === 'admin', JSON.stringify({ io, adminTask }));

  // --- validation -------------------------------------------------------------
  const bad = async (args) => !!(await submit({ p_name: 'Bad Visitor', p_email: `${PREFIX}bad@example.test`, p_lat: r05.lat, p_lng: r05.lng, ...args })).error;
  check('rejects an invalid email', await bad({ p_email: 'not-an-email' }));
  check('rejects a missing consent', await bad({ p_consent_text_id: null }));
  check('rejects a website inquiry without location or address', await bad({ p_lat: null, p_lng: null }));
  check('rejects an unknown case page', await bad({ p_case_slug: 'nope' }));
  check('rejects a location out of range', await bad({ p_lat: 123 }));

  // --- who sees what ------------------------------------------------------------
  const p01 = await signIn(r01.partner_email);
  const p05 = await signIn(r05.partner_email);
  const cust = await signIn('customer1@example.test');
  const admin = await signIn('admin@example.test');
  const ids = [sentQr?.inquiry_id, sentWeb?.inquiry_id, sentOut?.inquiry_id].filter(Boolean);
  const seen = async (client) => ((await client.from('inquiry_overview').select('id').in('id', ids)).data ?? []).map((r) => r.id);
  const s01 = await seen(p01), s05 = await seen(p05), sAdmin = await seen(admin), sCust = await seen(cust), sAnon = await seen(anon);
  check('the R01 partner sees only its inquiry', s01.length === 1 && s01[0] === sentQr?.inquiry_id, JSON.stringify(s01));
  check('the R05 partner sees only its inquiry', s05.length === 1 && s05[0] === sentWeb?.inquiry_id, JSON.stringify(s05));
  check('the admin sees all three', sAdmin.length === 3);
  check('a customer and a visitor see none', sCust.length === 0 && sAnon.length === 0);
  const { data: p01Case } = await p01.from('case_overview').select('id, inquiry_count').eq('id', c.id);
  const { data: p05Case } = await p05.from('case_overview').select('id').eq('id', c.id);
  check('the case is visible to its partner only', p01Case?.length === 1 && p01Case[0].inquiry_count === 1 && p05Case?.length === 0);

  // --- admin actions ------------------------------------------------------------
  const { error: pGen } = await p01.rpc('generate_case', { p_entity_id: cold });
  check('a partner cannot create cases', !!pGen);
  const { data: coldCase, error: aGen } = await admin.rpc('generate_case', { p_entity_id: cold });
  check('the admin creates a case for any entity', !aGen && !!coldCase && (await caseOf(cold))?.id === coldCase, aGen?.message);
  const cc = await caseOf(cold);
  if (cc) slugs.push(cc.public_slug);
  const { error: pRegen } = await p01.rpc('regenerate_qr_codes');
  check('a partner cannot regenerate QR codes', !!pRegen);
  // let the QR run of the manual case finish before cleaning up
  for (const end = Date.now() + 15_000; Date.now() < end && !(await caseOf(cold))?.qr_path; await sleep(500));
} finally {
  const inq = await sql`select id from inquiries where email like ${PREFIX + '%'}`;
  const inqIds = inq.map((r) => r.id);
  if (inqIds.length) {
    await sql`delete from tasks where related_table = 'inquiries' and related_id = any(${inqIds})`;
    await sql`delete from automation_runs where automation = 'AUT-04' and event_key = any(${inqIds.map((id) => `inquiry:${id}`)})`;
    await sql`delete from inquiries where id = any(${inqIds})`;
  }
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  if (slugs.length && SUPABASE_SERVICE_ROLE_KEY) {
    const service = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    await service.storage.from('qr-codes').remove(slugs.map((s) => `${s}.svg`));
  }
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
