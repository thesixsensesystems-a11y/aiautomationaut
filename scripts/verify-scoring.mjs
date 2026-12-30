// Day 4 acceptance check for AUT-02 (scoring) and the ranked opportunity list.
// Every reference gets a unique prefix; test rows are removed afterwards and
// any rule or threshold it changes is put back.
//
//   npm run verify:scoring          (needs `npm run seed` first)

import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `VS${Date.now()}-`;
const [{ now: startedAt }] = await sql`select now()`;
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const signIn = async (email) => {
  const c = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  return c;
};

const [r01] = await sql`select id from regions where code = 'R01'`;
const [rules] = await sql`select jsonb_object_agg(criterion, jsonb_build_object('weight', weight, 'config', config)) as r from scoring_rules`;
const [{ value: threshold }] = await sql`select value from app_settings where key = 'opportunity_threshold'`;

// One entity in R01 with sub-units; area/consumption/label per sub-unit
async function makeEntity(ref, entityAttrs, subunits) {
  const [e] = await sql`
    insert into entities (external_ref, name, region_id, geom, attributes)
    values (${PREFIX + ref}, ${'Test ' + ref}, ${r01.id},
            extensions.st_setsrid(extensions.st_makepoint(4.1, 51.6), 4326), ${sql.json(entityAttrs)})
    returning id`;
  if (subunits.length) {
    await sql`insert into subunits ${sql(subunits.map((a, i) => ({ entity_id: e.id, external_ref: String(i + 1), name: `Unit ${i + 1}`, attributes: a })))}`;
  }
  return e.id;
}
let importBatch = null; // set once the real import ran, removed in the cleanup
const opp = async (id) => (await sql`select score::float, is_opportunity, score_breakdown from opportunities where entity_id = ${id}`)[0];

try {
  // --- the formula ----------------------------------------------------------
  // building_year 1985 -> (2020-1985)/70 = 50 points          x 0.15
  // area 1000+1450 = 2450 -> (2450-100)/4900 = 47.96 -> 48.0   x 0.35
  // consumption 100000+155000 = 255000 -> 245000/490000 = 50   x 0.35
  // labels C (40) and F (90): the worst counts -> 90           x 0.15
  // score = 7.5 + 16.8 + 17.5 + 13.5 = 55.3, below the threshold of 60
  const known = await makeEntity('KNOWN', { building_year: 1985 }, [
    { area_m2: 1000, annual_consumption: 100000, energy_label: 'C' },
    { area_m2: 1450, annual_consumption: 155000, energy_label: 'F' },
  ]);
  let o = await opp(known);
  check('scored automatically on insert', !!o);
  check('hand-computed score: 55.3, not an opportunity', o?.score === 55.3 && o.is_opportunity === false, JSON.stringify(o));
  const b = o?.score_breakdown ?? {};
  check('breakdown per criterion',
    b.area_m2?.value === 2450 && b.area_m2?.points === 48 && b.energy_label?.value === 'F'
      && b.energy_label?.points === 90 && b.building_year?.points === 50, JSON.stringify(b));

  // --- automatic rescoring ---------------------------------------------------
  await sql`update subunits set attributes = attributes || '{"area_m2": 5000}' where entity_id = ${known} and external_ref = '1'`;
  o = await opp(known);
  // area 6450 -> 100 points: 7.5 + 35 + 17.5 + 13.5 = 73.5
  check('sub-unit change rescores and crosses the threshold', o.score === 73.5 && o.is_opportunity, JSON.stringify(o));
  await sql`delete from subunits where entity_id = ${known} and external_ref = '2'`;
  o = await opp(known);
  // area 5000 -> 100, consumption 100000 -> 18.4, label C -> 40: 7.5 + 35 + 6.4 + 6 = 54.9
  check('deleting a sub-unit rescores', o.score === 54.9, JSON.stringify(o));

  // --- missing values and clamping ------------------------------------------
  const sparse = await makeEntity('SPARSE', {}, [{ area_m2: 99999999 }]);
  o = await opp(sparse);
  check('missing values score 0 and are flagged, values beyond max are capped',
    o.score === 35 && o.score_breakdown.building_year.missing && o.score_breakdown.energy_label.missing
      && o.score_breakdown.area_m2.points === 100, JSON.stringify(o));
  const empty = await makeEntity('EMPTY', {}, []);
  check('an entity without sub-units still gets a score', (await opp(empty))?.score === 0);

  // --- rule and threshold changes rescore everything ------------------------
  await sql`update app_settings set value = '50' where key = 'opportunity_threshold'`;
  check('lowering the threshold makes 54.9 an opportunity', (await opp(known)).is_opportunity);
  await sql`update app_settings set value = ${sql.json(threshold)} where key = 'opportunity_threshold'`;
  check('restoring the threshold undoes it', !(await opp(known)).is_opportunity);

  await sql`update scoring_rules set weight = 0 where criterion = 'energy_label'`;
  // without the label rule: (7.5 + 35 + 6.44) / 0.85 = 57.58 -> 57.6
  check('changing a weight rescores', (await opp(known)).score === 57.6, JSON.stringify(await opp(known)));
  await sql`update scoring_rules set weight = ${rules.r.energy_label.weight} where criterion = 'energy_label'`;

  // --- a broken rule never blocks data changes ------------------------------
  await sql`update scoring_rules set config = config || '{"min": "abc"}' where criterion = 'area_m2'`;
  const broken = await makeEntity('BROKEN', { building_year: 2000 }, [{ area_m2: 10 }]);
  const [failed] = await sql`select status, last_error from automation_runs
    where automation = 'AUT-02' and payload -> 'entity_ids' ? ${broken} order by created_at desc limit 1`;
  check('a broken rule fails the run, the insert still succeeds',
    failed?.status === 'failed' && !(await opp(broken)), JSON.stringify(failed));
  await sql`update scoring_rules set config = ${sql.json(rules.r.area_m2.config)} where criterion = 'area_m2'`;
  check('fixing the rule rescores everything, including the missed entity', !!(await opp(broken)));

  // --- one run per statement, not per row -----------------------------------
  const [{ n: before }] = await sql`select count(*)::int as n from automation_runs where automation = 'AUT-02'`;
  await sql`insert into entities (external_ref, name, region_id) select ${PREFIX} || 'BULK' || g, 'Bulk', ${r01.id} from generate_series(1, 50) g`;
  const [{ n: after }] = await sql`select count(*)::int as n from automation_runs where automation = 'AUT-02'`;
  const [{ n: bulkScored }] = await sql`select count(*)::int as n from opportunities o join entities e on e.id = o.entity_id where e.external_ref like ${PREFIX + 'BULK%'}`;
  check('50 entities in one statement: 1 run, 50 scored', after - before === 1 && bulkScored === 50, `${after - before} runs, ${bulkScored} scored`);

  // --- the 1,000 test records through the real import ----------------------
  const admin = await signIn('admin@example.test');
  const path = `${randomUUID()}.csv`;
  const csv = readFileSync(new URL('../data/test-records.csv', import.meta.url), 'utf8').replaceAll('ENT-', `${PREFIX}ENT-`);
  const up = await admin.storage.from('imports').upload(path, new Blob([csv], { type: 'text/csv' }), { contentType: 'text/csv' });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  const { data: batch } = await admin.from('import_batches').insert({ file_path: path, file_name: 'verify scoring', file_format: 'csv' }).select('id').single();
  let status;
  for (const end = Date.now() + 60_000; Date.now() < end && !['completed', 'failed'].includes(status); await new Promise((r) => setTimeout(r, 300))) {
    status = (await admin.from('import_batches').select('status').eq('id', batch.id).single()).data?.status;
  }
  check('test records imported', status === 'completed', status);
  const [imp] = await sql`
    select count(*)::int as entities, count(o.entity_id)::int as scored,
           count(*) filter (where o.is_opportunity)::int as opportunities,
           min(o.score)::float as min, max(o.score)::float as max
      from entities e left join opportunities o on o.entity_id = e.id
     where e.external_ref like ${PREFIX + 'ENT-%'}`;
  check(`every imported entity scored (${imp.entities}; ${imp.opportunities} opportunities, scores ${imp.min}–${imp.max})`,
    imp.entities > 600 && imp.scored === imp.entities && imp.opportunities > 0 && imp.opportunities < imp.entities,
    JSON.stringify(imp));

  const t0 = Date.now();
  const [{ n: all }] = await sql`select automation.score_entities(null) as n`;
  check(`rescoring all ${all} entities is fast (${Date.now() - t0} ms)`, Date.now() - t0 < 5000);

  // --- ranked list as the users see it ---------------------------------------
  const { data: ranked, error: rankErr } = await admin.from('opportunity_ranking')
    .select('id, score, rank_overall, rank_in_region, region_code').order('rank_overall').limit(2000);
  const sorted = ranked?.every((r, i) => i === 0 || ranked[i - 1].score >= r.score);
  check('ranking is ordered by score, rank 1 has the top score',
    !rankErr && sorted && ranked[0].rank_overall === 1, rankErr?.message);
  const { data: filtered } = await admin.from('opportunity_ranking').select('region_code, score, is_opportunity')
    .eq('region_id', r01.id).gte('score', 40).eq('is_opportunity', true);
  check('filters by region, minimum score and opportunity status',
    filtered.length > 0 && filtered.every((r) => r.region_code === 'R01' && r.score >= 40 && r.is_opportunity));

  const partner = await signIn('partner01@example.test');
  const { data: own } = await partner.from('opportunity_ranking').select('region_code, rank_in_region').limit(5000);
  check('partner sees only its own region in the ranking',
    own.length > 0 && own.every((r) => r.region_code === 'R01'), [...new Set(own.map((r) => r.region_code))].join());
  const other = await signIn('partner02@example.test');
  const { data: none } = await other.from('opportunity_ranking').select('id').eq('id', known);
  check('another partner cannot see that entity or its score', none.length === 0);
  const { data: summary } = await partner.from('region_opportunity_summary').select('region_code, entities').gt('entities', 0);
  check('region summary for a partner counts only its own region', summary.every((r) => r.region_code === 'R01'));

  const customer = await signIn('customer1@example.test');
  const { data: custRows } = await customer.from('opportunity_ranking').select('id').like('external_ref', `${PREFIX}%`);
  check('customer sees no scores of other entities', custRows.length === 0);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const anonRes = await anon.from('opportunity_ranking').select('id').limit(1);
  check('anonymous visitor gets no ranking', !!anonRes.error || anonRes.data.length === 0);

  const pRescore = await partner.rpc('rescore_all');
  check('partner cannot trigger a rescore', !!pRescore.error);
  const aRescore = await admin.rpc('rescore_all');
  const [run] = aRescore.data ? await sql`select status from automation_runs where id = ${aRescore.data}` : [];
  check('admin rescore runs through the automation log', !aRescore.error && run?.status === 'succeeded', aRescore.error?.message);

  importBatch = { id: batch.id, path, admin };
} finally {
  // put rules and threshold back exactly, whatever happened
  for (const [criterion, r] of Object.entries(rules.r)) {
    await sql`update scoring_rules set weight = ${r.weight}, config = ${sql.json(r.config)}
      where criterion = ${criterion} and (weight <> ${r.weight} or config <> ${sql.json(r.config)})`;
  }
  await sql`update app_settings set value = ${sql.json(threshold)} where key = 'opportunity_threshold' and value <> ${sql.json(threshold)}`;
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`;
  // the test import's batch goes after its entities, which point to it
  if (importBatch) {
    await sql`delete from automation_runs where automation = 'AUT-01' and payload ->> 'batch_id' = ${importBatch.id}`;
    await sql`delete from import_batches where id = ${importBatch.id}`;
    await importBatch.admin.storage.from('imports').remove([importBatch.path]);
  }
  await sql`delete from automation_runs where automation = 'AUT-02' and created_at >= ${startedAt}`;
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
