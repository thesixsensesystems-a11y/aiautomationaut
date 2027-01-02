// Day 11 performance check. Imports the 1,000 test records (pilot volume) as
// the admin does, and times every automation until the last QR code exists;
// then times the pages' API calls as the admin and as a partner. With
// `--scale 10` it imports ten times as many records (10,000) to show the
// headroom. Everything gets a unique prefix and is removed afterwards.
//
//   npm run verify:performance                  (pilot volume)
//   npm run verify:performance -- --scale 10    (10x)

import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const isLocal = (u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
if (isLocal(SUPABASE_URL) !== isLocal(SUPABASE_DB_URL)) {
  console.error('SUPABASE_URL and SUPABASE_DB_URL point to different projects (one local, one hosted).');
  process.exit(1);
}
const scaleArg = process.argv.indexOf('--scale');
const SCALE = scaleArg > 0 ? Math.max(1, Number(process.argv[scaleArg + 1]) || 1) : 1;

// budgets (ms): a page call must answer within API_BUDGET at pilot volume
const IMPORT_BUDGET = 60000 * SCALE;
const API_BUDGET = 1000 * Math.max(1, SCALE / 2);

const sql = postgres(SUPABASE_DB_URL, { max: 2, onnotice: () => {} });
const PREFIX = `PF${Date.now()}-`;
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};
const newClient = () => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const service = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const signIn = async (email) => {
  const c = newClient();
  const { error } = await c.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  return c;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (t) => `${Math.round(t)} ms`;
const path = `${randomUUID()}.csv`;
let batchId;

try {
  const admin = await signIn('admin@example.test');
  const partner = await signIn('partner01@example.test');

  // --- the file: 1,000 records, or SCALE copies with their own references -----------
  const src = readFileSync(new URL('../data/test-records.csv', import.meta.url), 'utf8').trimEnd().split('\n');
  const body = [];
  for (let k = 0; k < SCALE; k++) body.push(...src.slice(1).map((l) => l.replaceAll('ENT-', `${PREFIX}${k}-ENT-`)));
  const csv = [src[0], ...body].join('\n');
  console.log(`Importing ${body.length} rows (${(csv.length / 1024).toFixed(0)} KB)\n`);

  const [{ n: qrBefore }] = await sql`select count(*)::int as n from automation_runs where automation = 'AUT-03-QR'`;
  const startedAt = new Date();
  const t0 = performance.now();
  const up = await admin.storage.from('imports').upload(path, new Blob([csv], { type: 'text/csv' }), { contentType: 'text/csv' });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  const tUpload = performance.now();
  const ins = await admin.from('import_batches').insert({ file_path: path, file_name: 'performance.csv', file_format: 'csv' }).select('id').single();
  if (ins.error) throw new Error(`batch: ${ins.error.message}`);
  batchId = ins.data.id;

  let batch;
  for (const end = Date.now() + IMPORT_BUDGET * 2; Date.now() < end; await sleep(200)) {
    ({ data: batch } = await admin.from('import_batches').select('*').eq('id', batchId).single());
    if (['completed', 'failed'].includes(batch?.status)) break;
  }
  const tImport = performance.now();
  check(`AUT-01 import of ${body.length} rows`, batch?.status === 'completed', `${ms(tImport - tUpload)}; upload ${ms(tUpload - t0)}; ${batch?.rows_created} created, ${batch?.rows_rejected} rejected`);

  // scoring and cases run in the same transaction as the import; QR codes follow through pg_net
  const [scored] = await sql`select count(*)::int as scored, count(*) filter (where o.is_opportunity)::int as opps
    from opportunities o join entities e on e.id = o.entity_id where e.external_ref like ${PREFIX + '%'}`;
  const [{ n: cases }] = await sql`select count(*)::int as n from cases c join entities e on e.id = c.entity_id where e.external_ref like ${PREFIX + '%'}`;
  check('AUT-02 scored every entity and AUT-03 made a case per opportunity', scored.scored > 0 && cases === scored.opps,
    `${scored.scored} scored, ${scored.opps} opportunities, ${cases} cases`);
  let qrDone = 0;
  for (const end = Date.now() + IMPORT_BUDGET; Date.now() < end; await sleep(300)) {
    [{ n: qrDone }] = await sql`select count(*)::int as n from cases c join entities e on e.id = c.entity_id
      where e.external_ref like ${PREFIX + '%'} and c.qr_path is not null`;
    if (qrDone === cases) break;
  }
  const tQr = performance.now();
  check('AUT-03-QR drew every QR code', qrDone === cases, `${qrDone} of ${cases}; ${ms(tQr - tImport)} after the import`);
  check(`from upload to the last QR code within ${IMPORT_BUDGET / 1000} s`, tQr - t0 < IMPORT_BUDGET, ms(tQr - t0));
  const [{ n: qrRuns }] = await sql`select count(*)::int as n from automation_runs where automation = 'AUT-03-QR'`;
  const [{ n: failed }] = await sql`select count(*)::int as n from automation_runs where status in ('failed', 'dead') and created_at >= ${startedAt}`;
  check('no automation run failed under load', failed === 0, `${failed} failed; ${qrRuns - qrBefore} QR runs`);

  // --- AUT-10 with the extra rows ------------------------------------------------------
  const { data: refresh } = await admin.rpc('refresh_dashboard');
  check('AUT-10 dashboard refresh', refresh?.status === 'succeeded', `${refresh?.result?.refresh_ms} ms in the database`);

  // --- page calls ----------------------------------------------------------------------------
  const timed = async (label, who, fn, budget = API_BUDGET) => {
    const runs = [];
    let rows = 0;
    let error = null;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const r = await fn(who);
      runs.push(performance.now() - t);
      if (r.error && !error) {
        // what else was running: a lock wait shows here
        const busy = await sql`select pid, wait_event_type, wait_event, state, left(query, 100) as query
          from pg_stat_activity where state <> 'idle' and pid <> pg_backend_pid() and datname = current_database()`;
        console.log('   busy sessions:', JSON.stringify(busy));
      }
      error ??= r.error;
      rows = Array.isArray(r.data) ? r.data.length : r.data ? 1 : 0;
    }
    runs.sort((a, b) => a - b);
    const median = runs[2];
    check(`${label}: median ${ms(median)}`, !error && median < budget, error ? error.message : `${rows} rows, slowest ${ms(runs[4])}`);
  };
  const calls = [
    ['map: every point', (c) => c.from('entity_map_points').select('*').limit(20000)],
    ['opportunity list, first page', (c) => c.from('opportunity_ranking').select('*').order('score', { ascending: false }).range(0, 49)],
    ['region summary', (c) => c.from('region_opportunity_summary').select('*')],
    ['cases, first page', (c) => c.from('case_overview').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range(0, 24)],
    ['inquiries, first page', (c) => c.from('inquiry_overview').select('*', { count: 'exact' }).range(0, 24)],
    ['tasks, first page', (c) => c.from('task_overview').select('*', { count: 'exact' }).eq('status', 'open').range(0, 24)],
    ['customer cases', (c) => c.from('customer_case_overview').select('*').limit(200)],
    ['financing list', (c) => c.from('finance_application_overview').select('*').limit(500)],
    ['partner summary', (c) => c.from('partner_summary').select('*')],
  ];
  console.log('\nAs the admin:');
  for (const [label, fn] of calls) await timed(label, admin, fn);
  await timed('dashboard (get_dashboard)', admin, (c) => c.rpc('get_dashboard'));
  console.log('\nAs a partner (row-level security applies):');
  for (const [label, fn] of calls.filter(([l]) => !/financing|partner summary/.test(l))) await timed(label, partner, fn);
} finally {
  const like = PREFIX + '%';
  const caseRows = await sql`select c.id, c.qr_path from cases c join entities e on e.id = c.entity_id where e.external_ref like ${like}`;
  const qrPaths = caseRows.map((c) => c.qr_path).filter(Boolean);
  for (let i = 0; i < qrPaths.length; i += 500) await service.storage.from('qr-codes').remove(qrPaths.slice(i, i + 500));
  await sql`delete from automation_runs where automation = 'AUT-03-QR'
    and exists (select 1 from jsonb_array_elements_text(payload -> 'case_ids') x where x = any(${caseRows.map((c) => c.id)}))`;
  await sql`delete from automation_runs where automation = 'AUT-01' and payload ->> 'batch_id' = ${batchId ?? ''}`;
  await sql`delete from entities where external_ref like ${like}`;
  if (batchId) await sql`delete from import_batches where id = ${batchId}`;
  await service.storage.from('imports').remove([path]);
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
