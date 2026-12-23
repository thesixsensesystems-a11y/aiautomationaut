// Day 2 acceptance check: signs in as each role and confirms row-level
// security and the shared automation pattern behave as specified.
// Creates its own fixture rows and removes them afterwards.
//
//   npm run verify          (reads .env, needs `npm run seed` first)

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DEMO_PASSWORD } = process.env;
const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const sql = postgres(SUPABASE_DB_URL, { max: 1 });

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};

async function signIn(email) {
  const c = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  return c;
}
const countRows = async (client, table) => {
  const { count, error } = await client.from(table).select('*', { count: 'exact', head: true });
  if (error) throw new Error(`${table}: ${error.message}`);
  return count;
};

// --- fixture: one entity in region R01 with two sub-units, one per customer --
const userId = async (email) => (await sql`select id from auth.users where email = ${email}`)[0].id;
const c1 = await userId('customer1@example.test');
const c2 = await userId('customer2@example.test');
const [p01] = await sql`select p.id, p.region_id from partners p where p.email = 'partner01@example.test'`;

const [entity] = await sql`
  insert into entities (external_ref, name, region_id, geom)
  values ('VERIFY-ENT', 'Verify entity', ${p01.region_id},
          extensions.st_setsrid(extensions.st_makepoint(4.1, 51.6), 4326))
  returning id`;
const [s1] = await sql`insert into subunits (entity_id, external_ref, name) values (${entity.id}, 'VERIFY-1', 'Unit 1') returning id`;
const [s2] = await sql`insert into subunits (entity_id, external_ref, name) values (${entity.id}, 'VERIFY-2', 'Unit 2') returning id`;
const [cc1] = await sql`insert into customer_cases (entity_id, subunit_id, customer_id, partner_id) values (${entity.id}, ${s1.id}, ${c1}, ${p01.id}) returning id`;
const [cc2] = await sql`insert into customer_cases (entity_id, subunit_id, customer_id, partner_id) values (${entity.id}, ${s2.id}, ${c2}, ${p01.id}) returning id`;
await sql`insert into finance_applications (customer_case_id, status, payload) values (${cc1.id}, 'submitted', '{"amount": 10000}'), (${cc2.id}, 'submitted', '{"amount": 20000}')`;

try {
  // --- admin ---------------------------------------------------------------
  const adminClient = await signIn('admin@example.test');
  check('admin sees all 30 partners', (await countRows(adminClient, 'partners')) === 30);
  check('admin sees both finance applications', (await countRows(adminClient, 'finance_applications')) === 2);

  // --- partners ------------------------------------------------------------
  const partner01 = await signIn('partner01@example.test');
  check('partner sees only its own partner record', (await countRows(partner01, 'partners')) === 1);
  const [{ n: inRegion }] = await sql`select count(*)::int as n from entities where region_id = ${p01.region_id}`;
  check('partner sees exactly the entities in its region', (await countRows(partner01, 'entities')) === inRegion);
  check('partner sees its customer cases', (await countRows(partner01, 'customer_cases')) === 2);

  const partner02 = await signIn('partner02@example.test');
  const { data: foreign } = await partner02.from('entities').select('id').eq('region_id', p01.region_id);
  check('other partner sees none of that region', foreign.length === 0
    && (await countRows(partner02, 'customer_cases')) === 0);

  // --- customers -----------------------------------------------------------
  const cust1 = await signIn('customer1@example.test');
  const { data: apps1 } = await cust1.from('finance_applications').select('customer_case_id');
  check('customer 1 sees only its own finance application',
    apps1.length === 1 && apps1[0].customer_case_id === cc1.id);
  check('customer 1 sees the shared entity', (await countRows(cust1, 'entities')) === 1);
  check('customer 1 sees no partners', (await countRows(cust1, 'partners')) === 0);

  const { error: roleError } = await cust1.from('profiles').update({ role: 'admin' }).eq('id', c1);
  check('customer cannot change its own role', !!roleError, roleError?.message);

  const { error: statusError } = await cust1.from('finance_applications')
    .insert({ customer_case_id: cc1.id, status: 'approved' });
  check('customer cannot set an application status', !!statusError, statusError?.message);

  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { count: anonCount, error: anonError } = await anon.from('entities').select('*', { count: 'exact', head: true });
  check('anonymous visitor sees no entities', !!anonError || anonCount === 0,
    anonError ? 'no table access' : `${anonCount} rows`);

  // --- automation pattern --------------------------------------------------
  const key = `verify-${Date.now()}`;
  const [{ run: okRun }] = await sql`select automation.run('SELFTEST', ${key}) as run`;
  const [{ run: dupRun }] = await sql`select automation.run('SELFTEST', ${key}) as run`;
  const [okRow] = await sql`select status from automation_runs where id = ${okRun}`;
  check('automation run succeeds and is logged', okRow.status === 'succeeded');
  check('duplicate event is not run twice', dupRun === null);

  const failKey = `${key}-fail`;
  const [{ run: failRun }] = await sql`select automation.run('SELFTEST', ${failKey}, '{"fail": true}') as run`;
  for (let i = 0; i < 3; i++) {
    await sql`update automation_runs set next_retry_at = now() where id = ${failRun}`;
    await sql`select automation.retry_failed()`;
  }
  const [deadRow] = await sql`select status, attempts from automation_runs where id = ${failRun}`;
  const [{ n: adminTasks }] = await sql`select count(*)::int as n from tasks where related_id = ${failRun} and assignee_role = 'admin'`;
  check('failed run retried 3 times, then dead + admin task',
    deadRow.status === 'dead' && deadRow.attempts === 4 && adminTasks === 1,
    `status=${deadRow.status}, attempts=${deadRow.attempts}, admin tasks=${adminTasks}`);

  const [job] = await sql`select schedule from cron.job where jobname = 'automation-retry'`;
  check('pg_cron retry job scheduled', job?.schedule === '*/5 * * * *');

  await sql`delete from tasks where related_id = ${failRun}`;
  await sql`delete from automation_runs where event_key in (${key}, ${failKey})`;
} finally {
  await sql`delete from customer_cases where entity_id = ${entity.id}`; // cascades to applications
  await sql`delete from entities where id = ${entity.id}`;              // cascades to sub-units
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
