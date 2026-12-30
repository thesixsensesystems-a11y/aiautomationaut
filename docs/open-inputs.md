# Client inputs still needed

These inputs were due before Day 2. Placeholders are in place so the build can continue; each row says where to swap in the real input.

| Input | Placeholder now | Where to replace it |
|---|---|---|
| Business description (entity, sub-unit, opportunity, proposal) | Generic model | `supabase/migrations/*_domain_model.sql` |
| Sample data files, field definitions, duplicate rule | Fixed column template; duplicate rule = same `external_ref` | `supabase/functions/import-records/index.ts`, parsing part (columns, validation), `import_apply` in `supabase/migrations/*_import.sql` (duplicate rule), `scripts/generate-test-data.mjs` |
| Scoring criteria, weights, threshold (**urgent**: rule changes after Day 4 move to phase 2) | 4 criteria (area and consumption summed over sub-units, worst energy label, building year); threshold 60 | `scoring_rules` and `opportunity_threshold` rows (dashboard Table Editor or `supabase/seed.sql`); labels in `web/src/components/opportunities/types.ts` |
| Pricing and value formulas (with worked examples) | 3 placeholder scenarios (Basic, Comfort, Complete): fixed fee + price per m², saving % per energy label, 21% VAT, EUR 0.30/kWh rising 2% a year, value over 15 years, discount up to 15% | Admin > Pricing (the `pricing` setting); formula in `price_proposal` in `supabase/migrations/*_proposals.sql` if the client's model differs |
| 30 partners: name, email, region | `partner01..30@example.test`, one per grid region | `data/partners.csv` (`name,email,region_code`) |
| Partner region polygons | 6 x 5 grid over a placeholder area (lon 4.0–6.8, lat 51.5–53.2) | `supabase/seed.sql`; keep `BBOX` in the generator in step |
| Financing fields, required documents, mock statuses | `finance_applications.status` is free text | Day 9 |
| Consent texts approved by legal (registration, proposal acceptance, financing) | "PLACEHOLDER" v1 texts | Add a new version row in `consent_texts` and set the old one inactive; accepted consents keep pointing to the version the customer saw |
| Fields allowed on the public QR page | Name, municipality, region, number of units (no address, score or partner) | `public_case_fields` row in `app_settings`; allowed values listed in its description |
| Logo, colours, domain | Mantine defaults; QR codes point to `http://localhost:5173` | `web/src/main.tsx` theme; `public_site_url` in `app_settings`, then Admin > Cases > Regenerate QR codes |
| Client-owned accounts: Supabase, frontend hosting, email provider, DNS, code repository, AI API | Local only | Deploy and link (`npx supabase link`) |
| Email provider (SMTP) for sign-up and notification emails | Pilot project: email confirmation turned off, no SMTP | Set SMTP in Authentication → Emails, then turn Confirm email back on |
| Approval to replace n8n with Supabase-native automation | Assumed approved | Confirm in writing |
