// Day 8 acceptance check for pricing, versioned proposals (AUT-06), documents
// and consents: two customers in one building get different personalised
// proposals; every change is a new version; drafts stay hidden from the
// customer; acceptance records the consent; documents stay within their own
// customer case. Test rows and accounts get a unique prefix and are removed.
//
//   npm run verify:proposals          (needs `npm run seed` first)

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
const PREFIX = `vq${Date.now()}-`;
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
const uploaded = [];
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;

const [r01] = await sql`
  select r.id, p.id as partner_id, p.email as partner_email
    from regions r join partners p on p.region_id = r.id and p.active
   where r.code = 'R01' order by p.created_at limit 1`;
const [other] = await sql`select email from partners where active and region_id <> ${r01.id} order by email limit 1`;
const [dp] = await sql`select id from consent_texts where consent_type = 'data_processing' and active order by version desc limit 1`;
const [pa] = await sql`select id from consent_texts where consent_type = 'proposal_acceptance' and active order by version desc limit 1`;
const [{ value: pricing }] = await sql`select value from app_settings where key = 'pricing'`;

try {
  check('pricing and acceptance consent text are seeded', pricing?.scenarios?.length >= 2 && !!pa);

  // --- the engine, on its own ---------------------------------------------
  const a = { ...pricing, area_m2: 100, annual_consumption_kwh: 10000, energy_label: 'E', discount_pct: 10 };
  const [{ r: calc }] = await sql`select public.price_proposal(${sql.json(a)}) as r`;
  const s0 = calc.scenarios[0], p0 = pricing.scenarios[0];
  const excl = (p0.fixed_fee + p0.price_per_m2 * 100) * 0.9;
  const incl = excl * (1 + pricing.vat_pct / 100);
  const saveEur = Math.round(10000 * p0.saving_pct.E / 100) * pricing.energy_price_per_kwh;
  let factor = 0; for (let t = 0; t < pricing.years; t++) factor += (1 + pricing.energy_price_increase_pct / 100) ** t;
  check('engine: price = (fee + per m² × area) × (1 − discount) + VAT', near(s0.price_excl_vat, excl) && near(s0.price_incl_vat, incl),
    `${s0.price_excl_vat}/${s0.price_incl_vat} vs ${excl}/${incl}`);
  check('engine: saving per year from consumption, label and energy price', near(s0.annual_saving_eur, saveEur));
  check('engine: payback and net value over the years', near(s0.payback_years, Math.round(incl / saveEur * 10) / 10)
    && Math.abs(s0.net_value_eur - (saveEur * factor - incl)) < 0.05, `${s0.payback_years} ${s0.net_value_eur}`);
  check('engine: energy label improves by the scenario steps', s0.label_before === 'E' && s0.label_after === String.fromCharCode('E'.charCodeAt(0) - (p0.label_steps ?? 0)));
  check('engine: one priced row per scenario', calc.ok && calc.scenarios.length === pricing.scenarios.length);
  const [{ r: miss }] = await sql`select public.price_proposal(${sql.json({ ...pricing, area_m2: null, annual_consumption_kwh: null, energy_label: 'X' })}) as r`;
  check('engine: missing details are reported, not guessed',
    miss.ok === false && miss.missing.includes('annual_consumption_kwh') && miss.missing.includes('energy_label'));
  const perM2 = { ...pricing, scenarios: pricing.scenarios.map((x, i) => (i === 0 ? { ...x, price_per_m2: 10 } : x)) };
  const [{ r: missArea }] = await sql`select public.price_proposal(${sql.json({ ...perM2, area_m2: null, annual_consumption_kwh: 1000, energy_label: 'C' })}) as r`;
  const [{ r: noArea }] = await sql`select public.price_proposal(${sql.json({ ...pricing, scenarios: pricing.scenarios.map((x) => ({ ...x, price_per_m2: 0 })), area_m2: null, annual_consumption_kwh: 1000, energy_label: 'C' })}) as r`;
  check('engine: area is needed only when a product has a price per m²',
    missArea.ok === false && missArea.missing.includes('area_m2') && noArea.ok === true, JSON.stringify([missArea.missing, noArea.missing]));

  // --- a building with two units, two customers -----------------------------
  const [bld] = await sql`insert into entities (external_ref, name, region_id, attributes)
    values (${PREFIX + 'BLD'}, 'Test Building', ${r01.id}, '{"building_year": 1950}') returning id`;
  await sql`insert into subunits (entity_id, external_ref, name, attributes) values
    (${bld.id}, '1', 'Unit 1', '{"area_m2": 5000, "annual_consumption": 500000, "energy_label": "G"}'),
    (${bld.id}, '2', 'Unit 2', '{"area_m2": 800, "annual_consumption": 60000, "energy_label": "D"}')`;
  const [theCase] = await sql`select public_slug from cases where entity_id = ${bld.id}`;
  const units = await sql`select id, external_ref from subunits where entity_id = ${bld.id} order by external_ref`;
  const anna = await signUp('Anna Prop');
  const ben = await signUp('Ben Prop');
  const { data: ccA } = await anna.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[0].id, p_consent_text_id: dp.id });
  const { data: ccB } = await ben.rpc('register_customer_case', { p_slug: theCase.public_slug, p_subunit_id: units[1].id, p_consent_text_id: dp.id });
  check('two customer cases to work on', !!ccA && !!ccB);

  const partner = await signIn(r01.partner_email);
  const otherPartner = await signIn(other.email);

  // --- defaults and preview ---------------------------------------------------
  const { data: defA } = await partner.rpc('proposal_defaults', { p_customer_case_id: ccA });
  check('defaults come from the unit and the current pricing',
    Number(defA?.area_m2) === 5000 && defA.energy_label === 'G' && Number(defA.annual_consumption_kwh) === 500000 && defA.scenarios?.length === pricing.scenarios.length);
  check('another partner cannot read them', (await err(otherPartner.rpc('proposal_defaults', { p_customer_case_id: ccA }))) !== null);
  check('a customer cannot read them', (await err(anna.rpc('proposal_defaults', { p_customer_case_id: ccA }))) !== null);
  const { data: pv } = await partner.rpc('preview_proposal', { p_customer_case_id: ccA, p_overrides: { discount_pct: 5 } });
  check('preview calculates without saving', pv?.ok && (await sql`select count(*)::int as n from proposals where customer_case_id = ${ccA}`)[0].n === 0);
  check('a discount above the maximum is refused',
    (await err(partner.rpc('preview_proposal', { p_customer_case_id: ccA, p_overrides: { discount_pct: pricing.max_discount_pct + 1 } }))) !== null);

  // --- AUT-06: versions ---------------------------------------------------------
  const { data: a1, error: e1 } = await partner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: {}, p_note: 'first' });
  check('the partner saves version 1', !e1 && !!a1, e1?.message);
  const { data: a2 } = await partner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: { discount_pct: 5, scenario_keys: [pricing.scenarios[0].key, pricing.scenarios[1].key] } });
  const vers = await sql`select id, version, status, assumptions, scenarios from proposals where customer_case_id = ${ccA} order by version`;
  check('a change makes version 2; the older draft is superseded',
    vers.length === 2 && vers[0].status === 'superseded' && vers[1].status === 'draft' && vers[1].id === a2);
  check('each version keeps its own assumptions and scenarios',
    Number(vers[0].assumptions.discount_pct) === 0 && Number(vers[1].assumptions.discount_pct) === 5 && vers[1].scenarios.length === 2);
  const runs = await sql`select status from automation_runs where automation = 'AUT-06' and payload ->> 'customer_case_id' = ${ccA}`;
  check('AUT-06 logged one successful run per version', runs.length === 2 && runs.every((r) => r.status === 'succeeded'));
  check('another partner cannot save one', (await err(otherPartner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: {} }))) !== null);
  check('a customer cannot save one', (await err(anna.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: {} }))) !== null);
  const { error: insErr } = await partner.from('proposals').insert({ customer_case_id: ccA, version: 99, status: 'accepted' });
  check('nobody writes the proposals table directly', !!insErr);
  check('missing unit details stop the save',
    /Fill in/.test((await err(partner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: { annual_consumption_kwh: -1 } }))) ?? ''));

  // drafts stay hidden from the customer
  const { data: annaSeesDraft, error: draftErr } = await anna.from('proposal_overview').select('id, status').eq('customer_case_id', ccA);
  check('the customer does not see drafts', annaSeesDraft?.length === 0, draftErr?.message ?? JSON.stringify(annaSeesDraft));

  // a different personalised proposal for the second customer
  const { data: b1 } = await partner.rpc('save_proposal', { p_customer_case_id: ccB, p_overrides: {} });
  const [pa2] = await sql`select total_price, assumptions from proposals where id = ${a2}`;
  const [pb1] = await sql`select total_price, assumptions from proposals where id = ${b1}`;
  check('two customers in one building get different proposals',
    Number(pa2.total_price) !== Number(pb1.total_price) && pa2.assumptions.area_m2 !== pb1.assumptions.area_m2);

  // --- send -------------------------------------------------------------------------
  check('a superseded version cannot be sent', (await err(partner.rpc('send_proposal', { p_id: a1 }))) !== null);
  const { error: sendErr } = await partner.rpc('send_proposal', { p_id: a2 });
  check('the partner sends version 2', !sendErr, sendErr?.message);
  const [ccAfterSend] = await sql`select status from customer_cases where id = ${ccA}`;
  check('the customer case moves to proposal sent', ccAfterSend.status === 'proposal_sent');
  const [{ n: prepOpen }] = await sql`select count(*)::int as n from tasks where related_table = 'customer_cases' and related_id = ${ccA} and status = 'open'`;
  check('the "prepare a proposal" task is done', prepOpen === 0);
  const { data: annaSees } = await anna.from('proposal_overview').select('id, version, status').eq('customer_case_id', ccA);
  check('the customer now sees version 2 only', annaSees?.length === 1 && annaSees[0].version === 2 && annaSees[0].status === 'sent');
  const { data: benSeesA } = await ben.from('proposal_overview').select('id').eq('customer_case_id', ccA);
  const { data: benAll } = await ben.from('proposals').select('customer_case_id');
  check("customer B cannot see customer A's proposal", !benSeesA?.length && (benAll ?? []).every((r) => r.customer_case_id === ccB));
  const { data: otherSees } = await otherPartner.from('proposals').select('id').eq('customer_case_id', ccA);
  check('another partner cannot see it', !otherSees?.length);

  // a new version replaces the unanswered one
  const { data: a3 } = await partner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: { discount_pct: 8 } });
  await partner.rpc('send_proposal', { p_id: a3 });
  const st = await sql`select version, status from proposals where customer_case_id = ${ccA} order by version`;
  check('sending v3 replaces the unanswered v2', st.map((r) => `${r.version}:${r.status}`).join() === '1:superseded,2:superseded,3:sent');

  // --- respond --------------------------------------------------------------------
  const key = pricing.scenarios[1].key;
  check('another customer cannot answer it', (await err(ben.rpc('respond_to_proposal', { p_id: a3, p_accept: true, p_scenario_key: key, p_consent_text_id: pa.id }))) !== null);
  check('the partner cannot answer for the customer', (await err(partner.rpc('respond_to_proposal', { p_id: a3, p_accept: true, p_scenario_key: key, p_consent_text_id: pa.id }))) !== null);
  check('accepting needs the consent text', (await err(anna.rpc('respond_to_proposal', { p_id: a3, p_accept: true, p_scenario_key: key, p_consent_text_id: dp.id }))) !== null);
  check('accepting needs one of the offered options', (await err(anna.rpc('respond_to_proposal', { p_id: a3, p_accept: true, p_scenario_key: 'nope', p_consent_text_id: pa.id }))) !== null);
  check('a replaced version cannot be answered', (await err(anna.rpc('respond_to_proposal', { p_id: a2, p_accept: true, p_scenario_key: key, p_consent_text_id: pa.id }))) !== null);
  const { error: accErr } = await anna.rpc('respond_to_proposal', { p_id: a3, p_accept: true, p_scenario_key: key, p_consent_text_id: pa.id, p_note: 'Go ahead' });
  check('the customer accepts an option', !accErr, accErr?.message);
  const [acc] = await sql`select p.status, p.accepted_scenario, p.total_price, p.scenarios, c.consent_text_id, c.user_id, c.given_at
    from proposals p join consents c on c.id = p.consent_id where p.id = ${a3}`;
  check('acceptance records consent: text version, time and user',
    acc?.status === 'accepted' && acc.accepted_scenario === key && acc.consent_text_id === pa.id && acc.user_id === anna.userId && !!acc.given_at);
  check('the accepted price is that option\'s price',
    near(acc.total_price, acc.scenarios.find((s) => s.key === key).price_incl_vat));
  const [ccAcc] = await sql`select status from customer_cases where id = ${ccA}`;
  check('the customer case moves to accepted', ccAcc.status === 'accepted');
  const accTasks = await sql`select title, status from tasks where related_table = 'customer_cases' and related_id = ${ccA} and title like 'Accepted:%'`;
  check('the partner gets a follow-up task for financing', accTasks.length === 1 && accTasks[0].status === 'open');
  check('no new version after acceptance', (await err(partner.rpc('save_proposal', { p_customer_case_id: ccA, p_overrides: {} }))) !== null);
  check('it cannot be answered twice', (await err(anna.rpc('respond_to_proposal', { p_id: a3, p_accept: false }))) !== null);
  const hist = await sql`select old_status, new_status, note from status_events where record_table = 'customer_cases' and record_id = ${ccA} order by changed_at`;
  check('the customer case history shows sent and accepted',
    hist.some((h) => h.new_status === 'proposal_sent') && hist.some((h) => h.new_status === 'accepted' && /accepted/.test(h.note ?? '')));

  // customer B declines
  await partner.rpc('send_proposal', { p_id: b1 });
  const { error: decErr } = await ben.rpc('respond_to_proposal', { p_id: b1, p_accept: false, p_note: 'Too expensive' });
  const [bAfter] = await sql`select p.status, p.response_note, cc.status as cc_status from proposals p join customer_cases cc on cc.id = p.customer_case_id where p.id = ${b1}`;
  check('declining sets the proposal to rejected and the case back to open',
    !decErr && bAfter.status === 'rejected' && bAfter.response_note === 'Too expensive' && bAfter.cc_status === 'open');
  const [{ n: decTask }] = await sql`select count(*)::int as n from tasks where related_id = ${ccB} and title like 'Declined:%' and status = 'open'`;
  check('the partner gets a task to revise it', decTask === 1);

  // --- documents -------------------------------------------------------------------
  const pdf = new Blob(['%PDF-1.4 test'], { type: 'application/pdf' });
  const pathA = `${ccA}/${PREFIX}bill.pdf`;
  const up = await anna.storage.from('documents').upload(pathA, pdf, { contentType: 'application/pdf' });
  if (!up.error) uploaded.push(pathA);
  const { error: docErr } = await anna.from('documents').insert({ customer_case_id: ccA, doc_type: 'energy_bill', storage_path: pathA, file_name: 'bill.pdf', size_bytes: 13 });
  check('the customer uploads a document to its own case', !up.error && !docErr, up.error?.message ?? docErr?.message);
  const pathX = `${ccA}/${PREFIX}intruder.pdf`;
  const upX = await ben.storage.from('documents').upload(pathX, pdf, { contentType: 'application/pdf' });
  if (!upX.error) uploaded.push(pathX);
  check("another customer cannot upload into it", !!upX.error);
  const { error: docXErr } = await ben.from('documents').insert({ customer_case_id: ccA, doc_type: 'other', storage_path: pathX });
  check('nor add a document row to it', !!docXErr);
  const { data: pDocs } = await partner.from('documents').select('id').eq('customer_case_id', ccA);
  const { data: pUrl } = await partner.storage.from('documents').createSignedUrl(pathA, 60);
  check('the partner sees and opens it', pDocs?.length === 1 && !!pUrl?.signedUrl);
  const { data: bDocs } = await ben.from('documents').select('id').eq('customer_case_id', ccA);
  const { data: bUrl } = await ben.storage.from('documents').createSignedUrl(pathA, 60);
  const { data: oUrl } = await otherPartner.storage.from('documents').createSignedUrl(pathA, 60);
  check('another customer and another partner cannot', !bDocs?.length && !bUrl?.signedUrl && !oUrl?.signedUrl);
  const { error: typeErr } = await anna.from('documents').insert({ customer_case_id: ccA, doc_type: 'passport', storage_path: `${ccA}/${PREFIX}x.pdf` });
  check('only the listed document types are accepted', !!typeErr);
  await partner.from('documents').delete().eq('customer_case_id', ccA);
  const [{ n: stillThere }] = await sql`select count(*)::int as n from documents where customer_case_id = ${ccA}`;
  check("the partner cannot remove the customer's document", stillThere === 1);
  const { error: delErr } = await anna.from('documents').delete().eq('storage_path', pathA);
  const rm = await anna.storage.from('documents').remove([pathA]);
  const [{ n: gone }] = await sql`select count(*)::int as n from documents where customer_case_id = ${ccA}`;
  check('the uploader removes its own document and file', !delErr && !rm.error && rm.data?.length === 1 && gone === 0, delErr?.message ?? rm.error?.message);

  // --- consents ----------------------------------------------------------------------
  const { data: annaCons } = await anna.from('consents').select('consent_text_id');
  check('the customer sees its own two consents (registration, acceptance)',
    annaCons?.length === 2 && annaCons.some((c) => c.consent_text_id === pa.id));
  const { data: benCons } = await ben.from('consents').select('customer_case_id');
  check("and not the other customer's", (benCons ?? []).every((c) => c.customer_case_id === ccB));

  // --- pricing settings ------------------------------------------------------------------
  const admin = await signIn('admin@example.test');
  check('a partner cannot change pricing', (await err(partner.rpc('set_pricing', { p_pricing: pricing }))) !== null);
  check('the admin cannot save broken pricing', (await err(admin.rpc('set_pricing', { p_pricing: { ...pricing, scenarios: [] } }))) !== null);
  const changed = { ...pricing, vat_pct: pricing.vat_pct + 1 };
  const { error: setErr } = await admin.rpc('set_pricing', { p_pricing: changed });
  const [{ vat }] = await sql`select (assumptions ->> 'vat_pct')::numeric as vat from proposals where id = ${a3}`;
  check('the admin changes pricing; the accepted proposal keeps its own', !setErr && Number(vat) === pricing.vat_pct, setErr?.message);
  await admin.rpc('set_pricing', { p_pricing: pricing });
} finally {
  await sql`update app_settings set value = ${sql.json(pricing)} where key = 'pricing'`;
  const ccs = (await sql`select cc.id from customer_cases cc join entities e on e.id = cc.entity_id where e.external_ref like ${PREFIX + '%'}`).map((r) => r.id);
  const cases = (await sql`select c.id from cases c join entities e on e.id = c.entity_id where e.external_ref like ${PREFIX + '%'}`).map((r) => r.id);
  const tasks = (await sql`select id from tasks where related_id = any(${[...ccs, ...cases]})`).map((r) => r.id);
  if (uploaded.length) await service.storage.from('documents').remove(uploaded);
  await sql`delete from status_events where record_id = any(${[...ccs, ...cases, ...tasks]})`;
  await sql`delete from tasks where id = any(${tasks})`;
  await sql`delete from automation_runs where automation in ('AUT-05', 'AUT-06') and (payload ->> 'customer_case_id')::uuid = any(${ccs})`;
  await sql`update proposals set consent_id = null where customer_case_id = any(${ccs})`;
  await sql`delete from customer_cases where id = any(${ccs})`;
  for (const id of createdUsers) await service.auth.admin.deleteUser(id);
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
