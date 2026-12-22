// Generates the 1,000 pilot test records as CSV and JSON in data/.
// Deterministic (fixed seed), so every run produces the same files.
//
// The columns are a PLACEHOLDER fixed column template until the client's
// field definitions arrive. The file deliberately contains a few duplicate
// rows and invalid rows so the import (AUT-01) validation and dedupe can be
// tested.
//
//   node scripts/generate-test-data.mjs [count]

import { faker } from '@faker-js/faker';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Keep in step with the region grid in supabase/seed.sql
const BBOX = { minLon: 4.0, minLat: 51.5, maxLon: 6.8, maxLat: 53.2 };
const TOTAL = Number(process.argv[2] ?? 1000);
const DUPLICATE_ROWS = 20;
const INVALID_ROWS = 10;

faker.seed(20261222);

const LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
const rows = [];
let entityNo = 0;

while (rows.length < TOTAL - DUPLICATE_ROWS - INVALID_ROWS) {
  entityNo += 1;
  const entityRef = `ENT-${String(entityNo).padStart(5, '0')}`;
  const lat = faker.number.float({ min: BBOX.minLat, max: BBOX.maxLat, fractionDigits: 6 });
  const lng = faker.number.float({ min: BBOX.minLon, max: BBOX.maxLon, fractionDigits: 6 });
  const entityName = faker.company.name();
  const address = faker.location.streetAddress();
  const postalCode = faker.location.zipCode('#### ??').toUpperCase();
  const municipality = faker.location.city();
  const buildingYear = faker.number.int({ min: 1930, max: 2023 });

  // Most entities have one sub-unit, some have 2-4 (shared entity, separate customers)
  const subunitCount = faker.helpers.weightedArrayElement([
    { weight: 70, value: 1 }, { weight: 20, value: 2 }, { weight: 10, value: 4 },
  ]);
  for (let s = 1; s <= subunitCount && rows.length < TOTAL - DUPLICATE_ROWS - INVALID_ROWS; s++) {
    rows.push({
      external_ref: entityRef,
      entity_name: entityName,
      subunit_ref: `${entityRef}-${s}`,
      subunit_name: subunitCount > 1 ? `Unit ${s}` : 'Main',
      address,
      postal_code: postalCode,
      municipality,
      lat,
      lng,
      building_year: buildingYear,
      area_m2: faker.number.int({ min: 50, max: 6000 }),
      annual_consumption: faker.number.int({ min: 5000, max: 600000 }),
      energy_label: faker.helpers.arrayElement(LABELS),
      contact_email: faker.internet.email({ provider: 'example.test' }).toLowerCase(),
    });
  }
}

// Exact duplicates of existing rows (the import must skip or merge them)
for (let i = 0; i < DUPLICATE_ROWS; i++) {
  rows.push({ ...faker.helpers.arrayElement(rows) });
}

// Invalid rows (the import must reject them with a reason)
const breakers = [
  (r) => ({ ...r, lat: '' }),                    // missing coordinate
  (r) => ({ ...r, lng: 'not-a-number' }),        // bad coordinate
  (r) => ({ ...r, external_ref: '' }),           // missing key
  (r) => ({ ...r, area_m2: -10 }),               // impossible value
  (r) => ({ ...r, energy_label: 'Z' }),          // unknown code
];
for (let i = 0; i < INVALID_ROWS; i++) {
  const base = { ...faker.helpers.arrayElement(rows), subunit_ref: `INVALID-${i + 1}` };
  rows.push(breakers[i % breakers.length](base));
}

faker.helpers.shuffle(rows, { inplace: true });

// ---------------------------------------------------------------------------
const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(outDir, { recursive: true });

const columns = Object.keys(rows[0]);
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const csv = [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n');

writeFileSync(join(outDir, 'test-records.csv'), csv + '\n');
writeFileSync(join(outDir, 'test-records.json'), JSON.stringify(rows, null, 2) + '\n');

const entities = new Set(rows.map((r) => r.external_ref).filter(Boolean));
console.log(`Wrote ${rows.length} rows (${entities.size} entities, ${DUPLICATE_ROWS} duplicates, ${INVALID_ROWS} invalid) to data/`);
