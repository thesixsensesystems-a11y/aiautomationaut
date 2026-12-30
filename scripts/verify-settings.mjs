// Check of the client's pilot settings (30 Dec 2026): ILS pricing with fixed
// demo prices, the financing average, temporary consent texts, a public QR
// page with the case ID and general information only, branding, and admin
// editing of scoring, partners and regions (others are refused). Test rows get
// a unique prefix and every changed setting is restored afterwards.
//
//   npm run verify:settings          (needs `npm run seed` first)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `vs${Date.now()}-`;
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
const err = async (p) => (await p).error?.message ?? null;
const setting = async (key) => (await sql`select value from app_settings where key = ${key}`)[0]?.value;

const admin = await signIn('admin@example.test');
const partner = await signIn('partner01@example.test');
const visitor = newClient();
const restore = []; // [key, value] of changed settings
let testRegion = null;
let partnerBefore = null;

try {
  // --- pricing and financing -----------------------------------------------
  const pricing = await setting('pricing');
  const prices = Object.fromEntries(pricing.scenarios.map((s) => [s.key, s.fixed_fee]));
  check('pricing is in ILS with Israeli VAT 18%', pricing.currency === 'ILS' && pricing.vat_pct === 18);
  check('products: Basic 100,000, Comfort 150,000, Complete 50,000',
    prices.basic === 100000 && prices.comfort === 150000 && prices.complete === 50000, JSON.stringify(prices));
  const [{ r: calc }] = await sql`select public.price_proposal(${sql.json({ ...pricing, annual_consumption_kwh: 10000, energy_label: 'D' })}) as r`;
  check('a product is priced without a floor area, VAT added',
    calc.ok && Number(calc.scenarios.find((s) => s.key === 'basic').price_incl_vat) === 118000, JSON.stringify(calc.missing));
  const financing = await setting('financing');
  check('financing: average demo amount ILS 100,000, mock provider',
    financing?.average_amount === 100000 && financing.currency === 'ILS' && financing.provider === 'mock');
  check('email sending is simulated until a provider is configured', (await setting('email'))?.provider === 'simulated');
  check('import duplicate key is the record ID, missing ones go to review',
    JSON.stringify(await setting('import_rules')) === JSON.stringify({ key_column: 'external_ref', missing_key: 'review' }));

  // --- consent texts ---------------------------------------------------------
  for (const type of ['data_processing', 'proposal_acceptance', 'finance_application']) {
    const { data } = await visitor.rpc('get_consent_text', { p_type: type });
    check(`${type}: the current text is marked as temporary test text`, /^TEMPORARY TEST TEXT/.test(data?.body ?? ''), data?.body);
  }

  // --- public QR page --------------------------------------------------------
  const [r01] = await sql`select id, extensions.st_y(extensions.st_pointonsurface(geom)) as lat,
                                 extensions.st_x(extensions.st_pointonsurface(geom)) as lng
                            from regions where code = 'R01'`;
  const [bld] = await sql`
    insert into entities (external_ref, name, address, region_id, geom)
    values (${PREFIX + 'BLD'}, 'Private Street 1', 'Private Street 1, Town', ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(${r01.lng}, ${r01.lat}), 4326))
    returning id`;
  await sql`insert into subunits (entity_id, external_ref, attributes) values (${bld.id}, '1', '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}')`;
  const [theCase] = await sql`select public_slug from cases where entity_id = ${bld.id}`;
  if (!theCase) {
    check('the test building gets a case', false);
  } else {
    const { data: page } = await visitor.rpc('get_public_case', { p_slug: theCase.public_slug });
    const keys = Object.keys(page ?? {}).sort().join();
    check('the public QR page shows the case ID and general information only',
      keys === 'case_number,consent,qr_path,region_name,slug,subunit_count' && /^CASE-/.test(page.case_number), keys);
  }

  // --- branding --------------------------------------------------------------
  const { data: branding, error: brandErr } = await visitor.rpc('get_branding');
  check('branding (name, logo, colour) is readable on public pages', !brandErr && !!branding?.app_name && 'logo_url' in branding);

  // --- settings and scoring: admin only ---------------------------------------
  restore.push(['opportunity_threshold', await setting('opportunity_threshold')]);
  const { error: thErr } = await admin.from('app_settings').update({ value: 61 }).eq('key', 'opportunity_threshold');
  check('the admin changes the opportunity threshold', !thErr && Number(await setting('opportunity_threshold')) === 61, thErr?.message);
  await partner.from('app_settings').update({ value: 1 }).eq('key', 'opportunity_threshold');
  check('a partner cannot change settings', Number(await setting('opportunity_threshold')) === 61);
  const [rule] = await sql`select id, weight from scoring_rules order by criterion limit 1`;
  const { error: wErr } = await admin.from('scoring_rules').update({ weight: Number(rule.weight) + 0.5 }).eq('id', rule.id);
  const [ruleAfter] = await sql`select weight from scoring_rules where id = ${rule.id}`;
  check('the admin changes a scoring weight', !wErr && Number(ruleAfter.weight) === Number(rule.weight) + 0.5, wErr?.message);
  await partner.from('scoring_rules').update({ weight: 99 }).eq('id', rule.id);
  check('a partner cannot change scoring rules', Number((await sql`select weight from scoring_rules where id = ${rule.id}`)[0].weight) !== 99);
  await sql`update scoring_rules set weight = ${rule.weight} where id = ${rule.id}`;

  // --- partners --------------------------------------------------------------
  [partnerBefore] = await sql`select id, name, email, region_id, active from partners order by email desc limit 1`;
  const { error: upErr } = await admin.rpc('update_partner', {
    p_id: partnerBefore.id, p_name: `${PREFIX}Renamed`, p_email: `${PREFIX}NEW@Example.test`, p_region_id: partnerBefore.region_id, p_active: true });
  const [pAfter] = await sql`select name, email from partners where id = ${partnerBefore.id}`;
  check('the admin changes a partner name and email', !upErr && pAfter.name === `${PREFIX}Renamed` && pAfter.email === `${PREFIX}new@example.test`, upErr?.message);
  check('an invalid email is refused',
    (await err(admin.rpc('update_partner', { p_id: partnerBefore.id, p_name: 'x', p_email: 'nope', p_region_id: null }))) !== null);
  check('a partner cannot change partners',
    (await err(partner.rpc('update_partner', { p_id: partnerBefore.id, p_name: 'x', p_email: 'x@example.test', p_region_id: null }))) !== null);

  // --- regions ---------------------------------------------------------------
  // A test building in the open sea belongs to no region until one is drawn around it
  const [sea] = await sql`
    insert into entities (external_ref, name, geom)
    values (${PREFIX + 'SEA'}, 'Sea', extensions.st_setsrid(extensions.st_makepoint(-30, 0), 4326)) returning id`;
  const square = (d) => ({ type: 'Polygon', coordinates: [[[-30 - d, -d], [-30 + d, -d], [-30 + d, d], [-30 - d, d], [-30 - d, -d]]] });
  const { data: created, error: cErr } = await admin.rpc('set_region', {
    p_id: null, p_code: `${PREFIX}R`, p_name: 'Test sea', p_geojson: { type: 'Feature', geometry: square(1), properties: {} } });
  testRegion = created?.id ?? null;
  const [seaAfter] = await sql`select region_id from entities where id = ${sea.id}`;
  check('the admin adds a region from GeoJSON; entities inside it move to it',
    !cErr && seaAfter.region_id === testRegion && created.entities_moved >= 1, cErr?.message);
  const away = { type: 'Polygon', coordinates: [[[-40, -1], [-39, -1], [-39, 1], [-40, 1], [-40, -1]]] };
  const { data: moved, error: mErr } = await admin.rpc('set_region', { p_id: testRegion, p_code: `${PREFIX}R`, p_name: 'Test sea 2', p_geojson: away });
  const [seaGone] = await sql`select region_id from entities where id = ${sea.id}`;
  const [renamed] = await sql`select name from regions where id = ${testRegion}`;
  check('a new boundary moves entities out of the region', !mErr && seaGone.region_id === null && moved.entities_moved >= 1 && renamed.name === 'Test sea 2', mErr?.message);
  const { data: geo } = await admin.rpc('region_geojson', { p_id: testRegion });
  check('the admin reads a region boundary as GeoJSON', geo?.type === 'MultiPolygon');
  check('invalid GeoJSON is refused',
    (await err(admin.rpc('set_region', { p_id: testRegion, p_code: 'x', p_name: 'x', p_geojson: { type: 'Point', coordinates: [0, 0] } }))) !== null);
  check('a partner cannot change regions',
    (await err(partner.rpc('set_region', { p_id: testRegion, p_code: 'x', p_name: 'x', p_geojson: null }))) !== null);
  const { data: pGeo } = await partner.rpc('region_geojson', { p_id: testRegion });
  check('a partner cannot read the boundary through the editor function', pGeo === null);
} finally {
  for (const [key, value] of restore) await sql`update app_settings set value = ${sql.json(value)} where key = ${key}`;
  if (partnerBefore) {
    await sql`update partners set name = ${partnerBefore.name}, email = ${partnerBefore.email},
                region_id = ${partnerBefore.region_id}, active = ${partnerBefore.active} where id = ${partnerBefore.id}`;
  }
  const ents = await sql`select id from entities where external_ref like ${PREFIX + '%'}`;
  const cases = await sql`select id from cases where entity_id = any(${ents.map((e) => e.id)})`;
  await sql`delete from status_events where record_id = any(${cases.map((c) => c.id)})`;
  await sql`delete from tasks where related_id = any(${cases.map((c) => c.id)})`;
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  if (testRegion) await sql`delete from regions where id = ${testRegion}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
