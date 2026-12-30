// Day 7 acceptance check for customer registration and the customer portal
// (AUT-05): two customers register two units of one building and get two
// separate customer cases; neither sees the other's case, unit or details;
// the partner gets both, with a task each; the case moves on and the
// customer's own inquiry is converted. Test rows and test accounts get a
// unique prefix and are removed afterwards.
//
//   npm run verify:customer          (needs `npm run seed` first)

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
const PREFIX = `vc${Date.now()}-`;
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
let maxUsersBefore = null;
// sign up the way the registration page does
const signUp = async (name, phone) => {
  const email = `${PREFIX}${name.toLowerCase().replace(/\W/g, '')}@example.test`;
  const c = newClient();
  const { data, error } = await c.auth.signUp({ email, password: PASSWORD, options: { data: { full_name: name, phone } } });
  if (error) throw new Error(`sign-up ${email}: ${error.message}`);
  createdUsers.push(data.user.id);
  // a project with email confirmation gives no session; then sign in separately
  const client = data.session ? c : await signIn(email, PASSWORD);
  client.userId = data.user.id;
  client.email = email;
  return client;
};
const rpcError = async (p) => (await p).error?.message ?? null;

const [r01] = await sql`
  select r.id, extensions.st_y(extensions.st_pointonsurface(r.geom)) as lat,
         extensions.st_x(extensions.st_pointonsurface(r.geom)) as lng,
         p.id as partner_id, p.email as partner_email
    from regions r join partners p on p.region_id = r.id and p.active
   where r.code = 'R01' order by p.created_at limit 1`;
const [consent] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;

try {
  // --- test data: a building in R01 with three units, and its case ---------
  const [bld] = await sql`
    insert into entities (external_ref, name, region_id, geom, attributes)
    values (${PREFIX + 'BLD'}, 'Test Building', ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(${r01.lng}, ${r01.lat}), 4326), '{"building_year": 1950}')
    returning id`;
  await sql`insert into subunits (entity_id, external_ref, name, attributes) values
    (${bld.id}, '1', 'Unit 1', '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}'),
    (${bld.id}, '2', 'Unit 2', '{"area_m2": 4000, "annual_consumption": 400000, "energy_label": "F"}'),
    (${bld.id}, '3', 'Unit 3', '{"area_m2": 3000, "annual_consumption": 300000, "energy_label": "E"}')`;
  const [theCase] = await sql`select * from cases where entity_id = ${bld.id}`;
  check('the building has a case for the R01 partner', theCase?.partner_id === r01.partner_id);
  const slug = theCase.public_slug;

  // --- sign-up: the profile gets name and phone, role customer -------------
  const anna = await signUp('Anna Test', '+31 6 1111 1111');
  const ben = await signUp('Ben Test', '+31 6 2222 2222');
  const cara = await signUp('Cara Test', '+31 6 3333 3333');
  const [{ value: maxUsers }] = await sql`select value from app_settings where key = 'max_users_per_unit'`;
  maxUsersBefore = maxUsers;
  const [annaProfile] = await sql`select * from profiles where id = ${anna.userId}`;
  check('sign-up creates a customer profile with name and phone',
    annaProfile?.role === 'customer' && annaProfile.full_name === 'Anna Test' && annaProfile.phone === '+31 6 1111 1111');

  // Anna asked a question first, from the case page
  const visitor = newClient();
  const { data: inq } = await visitor.rpc('submit_inquiry', {
    p_name: 'Anna Test', p_email: anna.email.toUpperCase(), p_case_slug: slug, p_consent_text_id: consent.id });

  // --- choosing a unit -------------------------------------------------------
  const { data: units, error: unitsErr } = await anna.rpc('get_case_units', { p_slug: slug });
  check('a signed-in customer sees the 3 units of the building', !unitsErr && units?.length === 3, unitsErr?.message);
  const u1 = units.find((u) => u.external_ref === '1');
  const u2 = units.find((u) => u.external_ref === '2');
  check('a visitor without an account cannot list units',
    (await rpcError(visitor.rpc('get_case_units', { p_slug: slug }))) !== null);

  // --- two customers, two cases, one building -------------------------------
  const { data: ccA, error: errA } = await anna.rpc('register_customer_case', {
    p_slug: slug, p_subunit_id: u1.id, p_consent_text_id: consent.id });
  const { data: ccB, error: errB } = await ben.rpc('register_customer_case', {
    p_slug: slug, p_subunit_id: u2.id, p_consent_text_id: consent.id });
  check('customer A registers unit 1', !errA && !!ccA, errA?.message);
  check('customer B registers unit 2 of the same building', !errB && !!ccB, errB?.message);
  const rows = await sql`select * from customer_cases where entity_id = ${bld.id} order by created_at`;
  check('two separate customer cases under one entity',
    rows.length === 2 && rows[0].customer_id !== rows[1].customer_id && rows.every((r) => r.case_id === theCase.id));

  const { data: again } = await anna.rpc('register_customer_case', { p_slug: slug, p_subunit_id: u1.id, p_consent_text_id: consent.id });
  check('registering the same unit again returns the same case', again === ccA);
  const [otherBld] = await sql`insert into entities (external_ref, name, region_id) values (${PREFIX + 'OTHER'}, 'Other', ${r01.id}) returning id`;
  const [{ id: other }] = await sql`insert into subunits (entity_id, external_ref) values (${otherBld.id}, '1') returning id`;
  check('a unit of another building is refused',
    (await rpcError(anna.rpc('register_customer_case', { p_slug: slug, p_subunit_id: other, p_consent_text_id: consent.id }))) !== null);
  check('registering needs the consent text',
    (await rpcError(anna.rpc('register_customer_case', { p_slug: slug, p_subunit_id: units[2].id, p_consent_text_id: theCase.id }))) !== null);
  const partner = await signIn(r01.partner_email);
  check('a partner account cannot register a unit',
    (await rpcError(partner.rpc('register_customer_case', { p_slug: slug, p_subunit_id: units[2].id, p_consent_text_id: consent.id }))) !== null);
  const [{ n: consents }] = await sql`select count(*)::int as n from consents where customer_case_id = any(${[ccA, ccB]})`;
  check('each registration records the accepted consent', consents === 2);

  // --- AUT-05 ----------------------------------------------------------------
  const runs = await sql`select status from automation_runs where automation = 'AUT-05' and event_key = any(${[`customer_case:${ccA}`, `customer_case:${ccB}`]})`;
  check('AUT-05 ran once per customer case, successfully', runs.length === 2 && runs.every((r) => r.status === 'succeeded'),
    JSON.stringify(runs));
  const after = await sql`select * from customer_cases where id = any(${[ccA, ccB]})`;
  check('both customer cases get the R01 partner', after.every((r) => r.partner_id === r01.partner_id));
  check('the case moves to in progress', (await sql`select status from cases where id = ${theCase.id}`)[0].status === 'in_progress');
  const [annaInq] = await sql`select status from inquiries where id = ${inq.inquiry_id}`;
  check("the customer's own inquiry is converted (email case ignored)", annaInq.status === 'converted');
  const [{ n: inqOpen }] = await sql`select count(*)::int as n from tasks where related_table = 'inquiries' and related_id = ${inq.inquiry_id} and status = 'open'`;
  check('and its follow-up task is closed', inqOpen === 0);
  const ccTasks = await sql`select * from tasks where related_table = 'customer_cases' and related_id = any(${[ccA, ccB]})`;
  check('the partner gets one task per new customer',
    ccTasks.length === 2 && ccTasks.every((t) => t.partner_id === r01.partner_id && t.status === 'open' && t.due_at));

  // --- separation ----------------------------------------------------------------
  const { data: annaCases } = await anna.rpc('my_cases');
  check('customer A sees only its own case, with its partner',
    annaCases?.length === 1 && annaCases[0].id === ccA && annaCases[0].unit_name === 'Unit 1' && annaCases[0].partner_email === r01.partner_email);
  const { data: annaTable } = await anna.from('customer_cases').select('id');
  check('also through the table', annaTable?.length === 1 && annaTable[0].id === ccA);
  const { data: annaUnits } = await anna.from('subunits').select('id');
  check("customer A cannot read customer B's unit", annaUnits?.length === 1 && annaUnits[0].id === u1.id);
  const { data: annaProfiles } = await anna.from('profiles').select('id');
  check("customer A cannot read customer B's profile", annaProfiles?.length === 1 && annaProfiles[0].id === anna.userId);
  const { data: annaConsents } = await anna.from('consents').select('customer_case_id');
  check("customer A cannot read customer B's consent", annaConsents?.length === 1 && annaConsents[0].customer_case_id === ccA);
  const { data: annaOverview } = await anna.from('customer_case_overview').select('id');
  check('in the overview too', annaOverview?.length === 1);
  const { data: annaTasks } = await anna.from('tasks').select('id');
  const { data: annaInqs } = await anna.from('inquiries').select('id');
  check('a customer sees no tasks or inquiries', !annaTasks?.length && !annaInqs?.length);

  // --- several authorised users on one unit ------------------------------------
  await sql`update app_settings set value = '2' where key = 'max_users_per_unit'`;
  const { data: ccC, error: errC } = await cara.rpc('register_customer_case', {
    p_slug: slug, p_subunit_id: u1.id, p_consent_text_id: consent.id });
  check('a second user registers the same unit and gets an own case', !errC && !!ccC && ccC !== ccA, errC?.message);
  const { data: caraCases } = await cara.rpc('my_cases');
  const { data: caraTable } = await cara.from('customer_cases').select('id');
  const { data: caraProfiles } = await cara.from('profiles').select('id');
  const { data: caraConsents } = await cara.from('consents').select('customer_case_id');
  check("the second user of a unit sees only its own case, not the first user's",
    caraCases?.length === 1 && caraCases[0].id === ccC && caraTable?.length === 1
    && caraProfiles?.length === 1 && caraConsents?.length === 1 && caraConsents[0].customer_case_id === ccC);
  const { data: annaAfter } = await anna.from('customer_cases').select('id');
  check('and the first user does not see the second', annaAfter?.length === 1 && annaAfter[0].id === ccA);
  const [caraTask] = await sql`select description from tasks where related_table = 'customer_cases' and related_id = ${ccC}`;
  check("the partner's task says the unit has another registered user", /1 other registered user/.test(caraTask?.description ?? ''),
    caraTask?.description);
  check('the unit limit is enforced',
    /maximum number of registered users/.test(await rpcError(ben.rpc('register_customer_case', { p_slug: slug, p_subunit_id: u1.id, p_consent_text_id: consent.id })) ?? ''));
  const { data: units2 } = await ben.rpc('get_case_units', { p_slug: slug });
  check('the unit list shows a full unit as taken to others, without saying by whom',
    units2.find((u) => u.id === u1.id)?.taken === true && units2.find((u) => u.id === u2.id)?.mine === true
    && Object.keys(units2[0]).sort().join() === 'external_ref,id,mine,name,taken');
  const { data: units3 } = await anna.rpc('get_case_units', { p_slug: slug });
  check('a full unit is not "taken" for its own users', units3.find((u) => u.id === u1.id)?.taken === false
    && units3.find((u) => u.id === u1.id)?.mine === true);

  const { data: pList } = await partner.from('customer_case_overview').select('*').eq('entity_id', bld.id);
  check('the partner sees all three customers with contact details',
    pList?.length === 3 && pList.every((r) => r.customer_email && r.customer_phone && r.customers_in_entity === 3));
  const other05 = await signIn((await sql`select email from partners where active and region_id <> ${r01.id} order by email limit 1`)[0].email);
  const { data: oList } = await other05.from('customer_case_overview').select('id').eq('entity_id', bld.id);
  const { data: oProf } = await other05.from('profiles').select('id').in('id', [anna.userId, ben.userId]);
  check('another partner sees none of the customers', !oList?.length && !oProf?.length);
  const { data: vList } = await visitor.from('customer_case_overview').select('id');
  check('a visitor sees nothing', !vList?.length);
  const { data: summary } = await partner.from('partner_summary').select('customer_cases');
  check('the partner summary counts its customer cases', summary?.[0]?.customer_cases >= 2);

  // --- customers cannot change what they should not --------------------------
  await anna.from('customer_cases').update({ status: 'accepted', partner_id: null }).eq('id', ccA);
  const [stillA] = await sql`select status, partner_id from customer_cases where id = ${ccA}`;
  check('a customer cannot change its case status or partner', stillA.status === 'open' && stillA.partner_id === r01.partner_id);
  await anna.from('profiles').update({ role: 'admin' }).eq('id', anna.userId);
  const { error: nameErr } = await anna.from('profiles').update({ phone: '+31 6 9999 9999' }).eq('id', anna.userId);
  const [prof] = await sql`select role, phone from profiles where id = ${anna.userId}`;
  check('a customer can update its phone but not its role', !nameErr && prof.role === 'customer' && prof.phone === '+31 6 9999 9999');
} finally {
  if (maxUsersBefore !== null) await sql`update app_settings set value = ${sql.json(maxUsersBefore)} where key = 'max_users_per_unit'`;
  const ccs = await sql`select cc.id from customer_cases cc join entities e on e.id = cc.entity_id where e.external_ref like ${PREFIX + '%'}`;
  const ccIds = ccs.map((r) => r.id);
  const inq = await sql`select id from inquiries where email ilike ${PREFIX + '%'}`;
  const inqIds = inq.map((r) => r.id);
  const cases = await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${PREFIX + '%'}`;
  const caseIds = cases.map((r) => r.id);
  const taskIds = (await sql`select id from tasks where related_id = any(${[...ccIds, ...inqIds]})`).map((r) => r.id);
  await sql`delete from status_events where record_id = any(${[...inqIds, ...caseIds, ...taskIds]})`;
  await sql`delete from tasks where id = any(${taskIds})`;
  await sql`delete from automation_runs where event_key = any(${[...ccIds.map((id) => `customer_case:${id}`), ...inqIds.map((id) => `inquiry:${id}`)]})`;
  await sql`delete from inquiries where id = any(${inqIds})`;
  await sql`delete from customer_cases where id = any(${ccIds})`;
  for (const id of createdUsers) await service.auth.admin.deleteUser(id);
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
