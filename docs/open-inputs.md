# Client inputs still needed

These inputs were due before Day 2. Placeholders are in place so the build can continue; each row says where to swap in the real input.

On 30 Dec the client set pilot values for most rows (see "Pilot settings" in the README). They are editable settings, not final rules.

| Input | Placeholder now | Where to replace it |
|---|---|---|
| Business description (entity, sub-unit, opportunity, proposal) | Generic model | `supabase/migrations/*_domain_model.sql` |
| Sample data files, field definitions, duplicate rule | Fixed column template; **pilot rule (client, 30 Dec):** record ID (`external_ref`) is the key, rows without one go to the review list (`import_rules` setting) | `supabase/functions/import-records/index.ts`, parsing part (columns, validation), `import_apply` in `supabase/migrations/*_import.sql` (duplicate rule), `scripts/generate-test-data.mjs` |
| Scoring criteria, weights, threshold | **Pilot (client, 30 Dec):** keep the test rules, editable on Admin > Scoring. 4 criteria (area and consumption summed over sub-units, worst energy label, building year); threshold 60 | `scoring_rules` and `opportunity_threshold` rows (dashboard Table Editor or `supabase/seed.sql`); labels in `web/src/components/opportunities/types.ts` |
| Pricing and value formulas (with worked examples) | **Pilot (client, 30 Dec):** ILS, VAT 18%, Basic 100,000 / Comfort 150,000 / Complete 50,000 fixed; placeholder saving % per energy label, ILS 0.64/kWh rising 2% a year, value over 15 years, discount up to 15% | Admin > Pricing (the `pricing` setting); formula in `price_proposal` in `supabase/migrations/*_proposals.sql` if the client's model differs |
| 30 partners: name, email, region | `partner01..30@example.test`, one per grid region (client: keep for the pilot) | Admin > Partners & regions, or `data/partners.csv` (`name,email,region_code`) |
| Partner region polygons | 6 x 5 grid over a placeholder area (lon 4.0–6.8, lat 51.5–53.2) (client: keep for the pilot) | Admin > Partners & regions > Regions (GeoJSON); `supabase/seed.sql` for a fresh install |
| Financing fields, required documents, mock statuses | **Pilot (client, 30 Dec):** per user application with case ID, self-funding or financing, requested amount, consent, documents; statuses draft, submitted, documents missing, under review, approved in simulation, declined in simulation, cancelled; average demo amount ILS 100,000 (`financing` setting) | Built (Day 9). Real provider later: replace `mock-provider`; the webhook contract (signed status events) stays |
| Consent texts approved by legal (registration, proposal acceptance, financing) | v2 texts marked "TEMPORARY TEST TEXT" (final wording before real personal data is used) | Add a new version row in `consent_texts` and set the old one inactive; accepted consents keep pointing to the version the customer saw |
| Fields allowed on the public QR page | **Pilot (client, 30 Dec):** case ID, region and number of units only | `public_case_fields` row in `app_settings`; allowed values listed in its description |
| Logo, colours, domain | Temporary design; site and QR codes on https://aiautomationaut.vercel.app (no own domain yet) | Admin > Settings: `branding` (name, logo URL, colour) and `public_site_url`, then Regenerate QR codes |
| Client-owned accounts: Supabase, frontend hosting, email provider, DNS, code repository, AI API | Supabase, Vercel and GitHub in use; email provider and DNS not chosen; no AI API needed (AI mapping deferred) | `docs/handover.md` section 2 |
| Email provider (SMTP) for sign-up and notification emails | Pilot project: email confirmation turned off, no SMTP; reminders (AUT-09) simulated: stored in the Email outbox, not sent (`email` setting) until a service is confirmed | Set SMTP in Authentication → Emails, then turn Confirm email back on |
| Approval to replace n8n with Supabase-native automation | Client (30 Dec): follow the technical lead's guidance; Supabase-native kept | Documented in `docs/handover.md` section 4 |
