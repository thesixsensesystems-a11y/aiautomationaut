// Stores the service role key in Supabase Vault as 'service_role_key', so
// pg_net can call Edge Functions from the automation pattern (http handlers).
// Run once per database (local after each `supabase db reset`, and once in
// production with that project's connection string).
//
//   npm run seed:vault          (reads .env: SUPABASE_DB_URL, SUPABASE_SERVICE_ROLE_KEY)

import postgres from 'postgres';

const dbUrl = process.env.SUPABASE_DB_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dbUrl || !key) {
  console.error('Set SUPABASE_DB_URL and SUPABASE_SERVICE_ROLE_KEY in .env');
  process.exit(1);
}

const sql = postgres(dbUrl, { max: 1 });
try {
  const [row] = await sql`select id from vault.secrets where name = 'service_role_key'`;
  if (row) {
    await sql`select vault.update_secret(${row.id}, ${key})`;
    console.log('Updated vault secret service_role_key');
  } else {
    await sql`select vault.create_secret(${key}, 'service_role_key', 'Used by pg_net to call Edge Functions')`;
    console.log('Created vault secret service_role_key');
  }
} finally {
  await sql.end();
}
