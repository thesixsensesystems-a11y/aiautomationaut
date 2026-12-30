// Day 3 acceptance check for AUT-01: imports the 1,000 test records twice plus
// some awkward files, exactly as the admin page does (upload + batch row).
// Every reference gets a unique prefix, so real data is never touched, and
// everything is removed afterwards.
//
//   npm run verify:import          (needs `npm run seed` first)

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

const sql = postgres(SUPABASE_DB_URL, { max: 4 });
const PREFIX = `VT${Date.now()}-`;
const batchIds = [];
const paths = [];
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
const admin = await signIn('admin@example.test');

const upload = async (path, content) => {
  const type = path.endsWith('.json') ? 'application/json' : 'text/csv';
  const { error } = await admin.storage.from('imports').upload(path, new Blob([content], { type }), { contentType: type });
  if (error) throw new Error(`upload: ${error.message}`);
  paths.push(path);
};
const startBatch = async (path) => {
  const { data, error } = await admin.from('import_batches')
    .insert({ file_path: path, file_name: `verify ${path}`, file_format: path.split('.').pop() }).select('id').single();
  if (error) throw new Error(`batch: ${error.message}`);
  batchIds.push(data.id);
  return data.id;
};
const waitFor = async (id, done = ['completed', 'failed']) => {
  for (const end = Date.now() + 40_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const { data } = await admin.from('import_batches').select('*').eq('id', id).single();
    if (done.includes(data?.status)) return data;
  }
  throw new Error(`batch ${id} did not finish within 40 s`);
};
const importFile = async (format, content) => {
  const path = `${randomUUID()}.${format}`;
  await upload(path, content);
  return waitFor(await startBatch(path));
};
const counts = (b) => [b.rows_total, b.rows_created, b.rows_updated, b.rows_unchanged, b.rows_duplicate, b.rows_rejected].join('/');
const expectCounts = (name, b, expected) =>
  check(`${name}: ${expected}`, b.status === 'completed' && counts(b) === expected,
    `${b.status} ${counts(b)} ${JSON.stringify(b.errors).slice(0, 300)}`);

// --- cases (counts are total/created/updated/unchanged/duplicate/rejected) ---
async function testRecords() {
  const file = (name) => readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8').replaceAll('ENT-', `${PREFIX}ENT-`);
  const refs = new Set(JSON.parse(file('test-records.json')).map((r) => r.external_ref).filter(Boolean));

  const first = await importFile('csv', file('test-records.csv'));
  expectCounts('1,000 test records (CSV)', first, '1000/970/0/0/20/8');
  check('one entity per external_ref', first.entities_created === refs.size, `${first.entities_created} of ${refs.size}`);
  check('every rejected row has a reason', first.errors.length === 8 && first.errors.every((e) => e.row && e.reasons.length));
  const review = await sql`select row_no, reasons, status, record from import_review_rows where import_batch_id = ${first.id}`;
  check('rows without a record ID go to the review list, not merged',
    first.rows_review === 2 && review.length === 2
    && review.every((r) => r.status === 'open' && r.reasons.some((x) => x.includes('record ID')) && r.record.entity_name),
    JSON.stringify({ rows_review: first.rows_review, review }).slice(0, 300));
  const [stored] = await sql`
    select count(distinct e.id)::int as entities, count(s.id)::int as subunits,
           count(*) filter (where e.region_id is null)::int as no_region,
           count(*) filter (where not extensions.st_covers(r.geom, e.geom))::int as wrong_region
      from entities e join subunits s on s.entity_id = e.id left join regions r on r.id = e.region_id
     where e.external_ref like ${PREFIX + 'ENT-%'}`;
  check('entities and sub-units stored, each in the right region',
    stored.entities === refs.size && stored.subunits === 970 && stored.no_region === 0 && stored.wrong_region === 0,
    JSON.stringify(stored));

  const again = await importFile('json', file('test-records.json'));
  expectCounts('same records again (JSON) change nothing', again, '1000/0/0/970/20/8');
  check('the review list is per import', again.rows_review === 2);
  const partner = await signIn('partner01@example.test');
  const { data: seen } = await partner.from('import_review_rows').select('id');
  check('a partner cannot see the review list', (seen ?? []).length === 0);
  const [one] = await sql`select id from import_review_rows where import_batch_id = ${first.id} limit 1`;
  const { error: resolveError } = await admin.rpc('resolve_import_review', { p_id: one.id });
  const [after] = await sql`select status from import_review_rows where id = ${one.id}`;
  check('the admin can mark a review row as resolved', !resolveError && after.status === 'resolved', resolveError?.message);
}

const HEADER = 'external_ref,entity_name,subunit_ref,subunit_name,municipality,lat,lng,building_year,area_m2,energy_label';

async function updates() {
  const ref = `${PREFIX}UPD`;
  await importFile('csv', `${HEADER}\n${ref},Old name,1,Main,Town,52,5,1990,100,b\n${ref},Old name,2,Two,Town,52,5,1990,200,C`);
  // sub-unit 1 changes, sub-unit 2 does not, 3 is new; empty cells keep stored values
  const b = await importFile('csv', `${HEADER}\n${ref},Old name,1,Main,,52,5,,150,\n${ref},Old name,2,Two,Town,52,5,1990,200,C\n${ref},Old name,3,Three,Town,52,5,1990,300,D`);
  expectCounts('changed, unchanged and new sub-units', b, '3/1/1/1/0/0');
  const [row] = await sql`select e.municipality, e.attributes as ea, s.attributes as sa from entities e
    join subunits s on s.entity_id = e.id and s.external_ref = '1' where e.external_ref = ${ref}`;
  check('empty cells do not erase stored values',
    row.municipality === 'Town' && row.ea.building_year === 1990 && row.sa.energy_label === 'B' && row.sa.area_m2 === 150,
    JSON.stringify(row));
  const moved = await importFile('csv', `${HEADER}\n${ref},New name,1,Main,Town,10,5,1990,150,B`);
  expectCounts('entity change counts as an update', moved, '1/0/1/0/0/0');
  check('entity outside every region is counted', moved.entities_no_region === 1);
}

async function excelCsv() {
  const b = await importFile('csv', `\uFEFF${HEADER.replaceAll(',', ';').toUpperCase()}\r\n${PREFIX}XLS;"Café; Zoë";1;Main;Town;52.1;5.1;2000;100;A\r\n\r\n`);
  expectCounts('semicolon CSV with BOM and capital headers', b, '1/1/0/0/0/0');
  const [e] = await sql`select name from entities where external_ref = ${PREFIX + 'XLS'}`;
  check('quoted separators and accents survive', e?.name === 'Café; Zoë', e?.name);
}

async function badFiles() {
  const cases = [
    ['missing column', 'csv', 'external_ref,entity_name\na,b', 'Missing column'],
    ['invalid JSON', 'json', '{oops', 'Not valid JSON'],
    ['JSON that is not a list', 'json', '{"a": 1}', 'list of records'],
    ['no records', 'csv', HEADER, 'no records'],
  ];
  await Promise.all(cases.map(async ([name, format, content, message]) => {
    const b = await importFile(format, content);
    const [run] = await sql`select status from automation_runs where event_key = ${'import:' + b.id}`;
    check(`${name}: file refused with a reason`,
      b.status === 'failed' && b.errors[0]?.reasons[0].includes(message), JSON.stringify(b.errors));
    check(`${name}: not retried`, ['succeeded', 'running'].includes(run.status), run.status);
  }));
}

async function retry() {
  const path = `${randomUUID()}.csv`; // the file is not there yet, so the run fails
  const id = await startBatch(path);
  const failed = await waitFor(id);
  check('a failed run shows on the batch', failed.status === 'failed' && failed.errors.length === 1, JSON.stringify(failed.errors));
  await upload(path, `${HEADER}\n${PREFIX}RETRY,Retry,1,Main,Town,52,5,2000,100,A`);
  const [run] = await sql`select id from automation_runs where event_key = ${'import:' + id}`;
  await sql`select automation.dispatch(${run.id})`;
  expectCounts('the retry completes the batch', await waitFor(id, ['completed']), '1/1/0/0/0/0');
}

async function access() {
  const partner = await signIn('partner01@example.test');
  const up = await partner.storage.from('imports').upload(`${randomUUID()}.csv`, new Blob(['x'], { type: 'text/csv' }), { contentType: 'text/csv' });
  check('partner cannot upload an import file', !!up.error);
  const ins = await partner.from('import_batches').insert({ file_path: 'x', file_format: 'csv' });
  check('partner cannot start an import', !!ins.error);
  const rpc = await admin.rpc('import_apply', { p_batch: randomUUID(), p_rows: [], p_rows_total: 0, p_rows_rejected: 0, p_errors: [] });
  check('import_apply is not callable by users', !!rpc.error);
  const { data: { session } } = await admin.auth.getSession();
  const statuses = await Promise.all([session.access_token, SUPABASE_ANON_KEY].map(async (token) =>
    (await fetch(`${SUPABASE_URL}/functions/v1/import-records`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' })).status));
  check('the Edge Function refuses user and anon keys', statuses.every((s) => s === 403), statuses.join());
}

try {
  const results = await Promise.allSettled([testRecords(), updates(), excelCsv(), badFiles(), retry(), access()]);
  for (const r of results) if (r.status === 'rejected') check(r.reason.message, false);
} finally {
  await sql`delete from entities where external_ref like ${PREFIX + '%'}`; // cascades to sub-units
  if (batchIds.length) {
    await sql`delete from automation_runs where event_key in ${sql(batchIds.map((id) => `import:${id}`))}`;
    await sql`delete from import_batches where id in ${sql(batchIds)}`;
  }
  if (paths.length) await admin.storage.from('imports').remove(paths);
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
