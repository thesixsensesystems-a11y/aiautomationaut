// Creates the pilot accounts: 1 admin, 30 partners (one per region) and
// 2 demo customers. Safe to run again: existing accounts are left alone.
//
// Partners come from data/partners.csv (name,email,region_code) when that
// file exists; otherwise 30 placeholder partners are created.
//
//   npm run seed:users          (reads .env)

import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const password = process.env.DEMO_PASSWORD;
if (!url || !serviceKey || !password) {
  console.error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and DEMO_PASSWORD in .env');
  process.exit(1);
}

const db = createClient(url, serviceKey, { auth: { persistSession: false } });

// --- existing users, by email ---------------------------------------------
const existing = new Map();
for (let page = 1; ; page++) {
  const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
  if (error) throw error;
  data.users.forEach((u) => existing.set(u.email, u));
  if (data.users.length < 1000) break;
}

async function ensureUser(email, role, fullName) {
  if (existing.has(email)) return { user: existing.get(email), created: false };
  const { data, error } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { role },          // only the service role can set this
    user_metadata: { full_name: fullName },
  });
  if (error) throw new Error(`${email}: ${error.message}`);
  return { user: data.user, created: true };
}

// --- partner list -----------------------------------------------------------
const { data: regions, error: regionError } = await db
  .from('regions').select('id, code').order('code');
if (regionError) throw regionError;
const regionByCode = new Map(regions.map((r) => [r.code, r.id]));

let partners;
if (existsSync('data/partners.csv')) {
  const [, ...lines] = readFileSync('data/partners.csv', 'utf8').trim().split(/\r?\n/);
  partners = lines.map((line) => {
    const [name, email, region_code] = line.split(',').map((s) => s.trim());
    return { name, email: email.toLowerCase(), region_code };
  });
} else {
  partners = regions.slice(0, 30).map((r, i) => ({
    name: `Partner ${String(i + 1).padStart(2, '0')}`,
    email: `partner${String(i + 1).padStart(2, '0')}@example.test`,
    region_code: r.code,
  }));
}

// --- create -----------------------------------------------------------------
const summary = { created: 0, existing: 0 };
const count = ({ created }) => (created ? summary.created++ : summary.existing++);

count(await ensureUser('admin@example.test', 'admin', 'Pilot Admin'));

for (const p of partners) {
  const regionId = regionByCode.get(p.region_code);
  if (!regionId) throw new Error(`Unknown region code ${p.region_code} for ${p.email}`);
  const result = await ensureUser(p.email, 'partner', p.name);
  count(result);
  const { error } = await db.from('partners').upsert(
    { user_id: result.user.id, name: p.name, email: p.email, region_id: regionId },
    { onConflict: 'email' });
  if (error) throw error;
}

count(await ensureUser('customer1@example.test', 'customer', 'Demo Customer One'));
count(await ensureUser('customer2@example.test', 'customer', 'Demo Customer Two'));

console.log(`Accounts: ${summary.created} created, ${summary.existing} already existed.`);
console.log(`Partners linked to regions: ${partners.length}`);
