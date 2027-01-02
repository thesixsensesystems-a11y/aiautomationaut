# Set up the hosted Supabase project from the dashboard

No terminal and no CLI link needed. Everything runs in the **SQL Editor** of the Supabase dashboard.

## 1. Create the schema and seed data

1. Open the project in the Supabase dashboard, then **SQL Editor → New query**.
2. Open [`01_schema_and_seed.sql`](01_schema_and_seed.sql), copy **all** of it, paste it and click **Run**.
3. The query should end with "Success". It runs as one transaction, so if anything fails nothing is applied: send me the error.

Run it **once**, on a new and empty project.

**Ran an older copy of `01_schema_and_seed.sql` (before 22 Dec, about 20:00)?** Also run [`03_api_grants.sql`](03_api_grants.sql) once. Projects that don't auto-expose new tables need it, or every API call fails with "permission denied". The current `01` already includes it.

## 2. Create the 33 demo accounts

1. **SQL Editor → New query**, then paste all of [`02_demo_accounts.sql`](02_demo_accounts.sql).
2. In the editor (not in the file), replace `CHANGE_ME` with a demo password of at least 10 characters.
3. Click **Run**. The result table should show admin 1, partner 30, customer 2.

The accounts are `admin@example.test`, `partner01..30@example.test`, `customer1@example.test` and `customer2@example.test`, all with that password. They are test accounts only.

## 3. Let the automations call Edge Functions

Needed from Day 3 onward. In **SQL Editor → New query**, replace the two placeholders and run:

```sql
update public.app_settings
   set value = to_jsonb('https://YOUR_PROJECT_REF.supabase.co/functions/v1'::text)
 where key = 'functions_base_url';

select vault.create_secret('YOUR_SERVICE_ROLE_KEY', 'service_role_key',
                           'Used by pg_net to call Edge Functions');
```

- Your project ref is in the dashboard URL: `supabase.com/dashboard/project/<ref>`.
- The service role key is under **Project Settings → API Keys**: use the `service_role` key, or the secret key if your project only has the new keys.
- Don't save this query with the key in it, and don't paste the key into chat.

## 4. Check it

- **Table Editor**: `regions` has 30 rows, `partners` has 30 rows, and `profiles` has 33 rows.
- **Database → Extensions**: `postgis`, `pg_cron` and `pg_net` are enabled.
- **Integrations → Cron**: the job `automation-retry` runs every 5 minutes.

## 5. Connect the frontend

Send me only these two public values (never the service role or secret key):

- **Project URL**: `https://<ref>.supabase.co`
- **Publishable key** (`sb_publishable_…`), or the `anon` key

## 6. Turn on the import (Day 3)

1. **Only if `01` was run before 23 Dec:** run [`04_import.sql`](04_import.sql) once in the SQL Editor. The current `01` already includes it.
2. Do step 3 above if you haven't yet.
3. **Edge Functions → Deploy a new function → Via Editor**. Name it exactly `import-records` (the editor pre-fills a random name: replace it), replace the sample `index.ts` with [`supabase/functions/import-records/index.ts`](../supabase/functions/import-records/index.ts) (one file), and deploy.
4. In the function's settings, turn **Verify JWT** off. The function does its own, stricter check: it accepts only the project's secret keys.
5. Sign in as admin, open **Import** and upload `data/test-records.csv`. Expected: 1000 rows, 970 created, 20 duplicate, 8 rejected, 2 to review (rows without a record ID; with the function version of 30 Dec or later).

If the batch shows "failed", **View errors** gives the reason. A batch that stays on "uploaded" means the function was not reached: check its name and the URL from step 3.

## 7. Turn on scoring and the ranked list (Day 4)

1. **Only if `01` was run before 24 Dec:** run [`05_scoring.sql`](05_scoring.sql) once in the SQL Editor ("Run without RLS" if asked). The current `01` already includes it.
2. It scores any entities already imported, and from then on every import, sub-unit change, rule change and threshold change rescores automatically.
3. Sign in as admin and open **Opportunities**. You should see a ranked list next to the map, with filters for region, minimum score and opportunities only. Click a row or a point to see its score per criterion. A partner sees only its own region.

Scoring rules live in the `scoring_rules` table (Table Editor). Each rule's `config` says how its points are computed; see the top of [`supabase/migrations/20261224100000_scoring.sql`](../supabase/migrations/20261224100000_scoring.sql). The threshold is `opportunity_threshold` in `app_settings`. Changing either rescores every entity at once.

## 8. Turn on digital cases, QR codes and inquiries (Day 5)

1. **Only if `01` was run before 25 Dec:** run [`06_cases_inquiries.sql`](06_cases_inquiries.sql) once in the SQL Editor ("Run without RLS" if asked). The current `01` already includes it. It creates cases for any opportunities that already exist.
2. Do step 3 above if you haven't yet: the QR codes need `functions_base_url` and the `service_role_key` vault secret.
3. **Edge Functions → Deploy a new function → Via Editor**. Name it exactly `case-qr`, paste [`supabase/functions/case-qr/index.ts`](../supabase/functions/case-qr/index.ts) (one file), deploy, and turn **Verify JWT** off in its settings.
4. Tell the QR codes where the frontend lives. Until the frontend is hosted, leave the local address; later run:
   ```sql
   update public.app_settings set value = '"https://YOUR-FRONTEND-ADDRESS"' where key = 'public_site_url';
   ```
   then Admin → Cases → **Regenerate QR codes**.
5. Check: Admin → **Cases** lists a case per opportunity with its QR code. Open a case page, send an inquiry, and see it under Admin → **Inquiries** with the region's partner; that partner sees it under **My inquiries**.

QR runs that cannot reach the function are retried three times and then show up as an admin task, so do step 3 before importing many records. The fields on the public page are the `public_case_fields` row in `app_settings` (Table Editor).

## 9. Fix: missing values scored as full points (25 Dec)

**Only if `01` was run before this fix:** run [`07_fix_missing_scores.sql`](07_fix_missing_scores.sql) once in the SQL Editor ("Run without RLS" if asked). It corrects the scoring formula, rescores every entity, and removes the cases that the wrong scores created (only untouched cases of entities that are not opportunities).

## 10. Turn on the partner portal (Day 6)

1. **Only if `01` was run before 27 Dec:** run [`08_partner_portal.sql`](08_partner_portal.sql) once in the SQL Editor ("Run without RLS" if asked). The current `01` already includes it.
2. Check as a partner: sign in as `partner05@example.test`. **My region** shows the counts and to-do list; open an inquiry under **My inquiries**, set it to contacted with a note, and its follow-up task closes. The note shows in the history.
3. Check as admin: **Partners** lists all 30; **Inquiries** → open one → **Assign to partner** moves it to another partner.

Nothing to deploy outside the SQL Editor for this step.

## 11. Turn on customer registration and the customer portal (Day 7)

1. **Only if `01` was run before 28 Dec:** run [`09_customer_portal.sql`](09_customer_portal.sql) once in the SQL Editor ("Run without RLS" if asked). The current `01` already includes it.
2. **Email confirmation.** Hosted projects ask new accounts to confirm their email, and Supabase's built-in mailer only delivers to the project's own team members, a few emails per hour. Until the client's email provider is set up (Authentication → Emails → SMTP Settings), pick one:
   - for the pilot demo: Authentication → Sign In / Providers → Email → turn off **Confirm email**, or
   - keep it on and test only with team members' addresses.

   Pilot project (30 Dec): **Confirm email is off**. Turn it back on once SMTP is set up (Gmail SMTP with an app password, or the client's provider).
3. Authentication → URL Configuration: add `http://localhost:5173/register` (and later the real site address with `/register`) under **Redirect URLs**, so the confirmation link brings the customer back to the registration.
4. Check: open a case page (`/c/<code>`) → **Start my personal case** → create an account → choose a unit → the customer lands on **My cases**. Do it with a second account and another unit of the same building: two separate cases. The partner sees both under **My customers**, with a task each; the admin under **Customers**.

## 12. Turn on proposals, documents and consents (Day 8)

1. **Only if `01` was run before 29 Dec:** run [`10_proposals.sql`](10_proposals.sql) once in the SQL Editor ("Run without RLS" if asked). The current `01` already includes it.
2. Check as admin: **Pricing** shows the placeholder scenarios (Basic, Comfort, Complete). Replace them with the client's prices when they arrive; the editor refuses incomplete values.
3. Check as partner: **My customers** → click a customer → adjust the assumptions, **Save as new version**, then **Send to customer**.
4. Check as customer: **My cases** → **Open** → choose an option, tick the consent and accept. Upload a document; it shows for the partner too, never for another customer.

Nothing to deploy outside the SQL Editor for this step: documents use the private `documents` bucket created in step 1.

## 13. Pilot settings from the client (30 Dec)

1. Run [`11_pilot_settings.sql`](11_pilot_settings.sql) once in the SQL Editor (after `10_proposals.sql`). The current `01` already includes it.
2. **Edge Functions → `import-records` → Code**: replace `index.ts` with the current [`supabase/functions/import-records/index.ts`](../supabase/functions/import-records/index.ts) and deploy. Rows without a record ID now go to a review list instead of being rejected.
3. Check as admin:
   - **Pricing**: ILS, VAT 18%, Basic 100,000 / Comfort 150,000 / Complete 50,000.
   - **Scoring**: criteria, weights and threshold can be changed; every change rescores.
   - **Partners & regions**: edit a partner's name, contact email and region; edit a region's name or boundary (GeoJSON).
   - **Settings**: branding, site address (then **Regenerate QR codes**), public QR fields, email (simulated), financing average, import rule, users per unit.
4. A partner's **sign-in** email is changed in Authentication → Users; the Partners page changes the contact email.

## 14. Turn on financing with the Mock Provider (Day 9)

1. Run [`12_finance.sql`](12_finance.sql) once in the SQL Editor (after `11`). It also creates the webhook secret in Vault (`finance_webhook_secret`); nothing to copy.
2. **Edge Functions → Deploy a new function → Via Editor**, twice, as in step 6:
   - name `mock-provider`, code [`supabase/functions/mock-provider/index.ts`](../supabase/functions/mock-provider/index.ts)
   - name `finance-webhook`, code [`supabase/functions/finance-webhook/index.ts`](../supabase/functions/finance-webhook/index.ts)
3. Turn **Verify JWT** off for both. `mock-provider` checks for the secret key itself; `finance-webhook` checks the provider's signature.
4. Check as a customer: open a case → **Financing** → request 100,000 → tick the consent → **Submit**. Within seconds: "Documents missing" (quote and proof of income). Upload both under **Documents**, **Submit again** → "Approved (simulation)". An amount above 300,000 → "Declined (simulation)".
5. Check as admin: **Financing** lists every application; open one to simulate another provider status.

If an application stays on "Submitted", the provider was not reached: check the function names, and step 3 (`functions_base_url`, `service_role_key`).

## 15. Turn on reminders, email and the dashboard (Day 10)

1. Run [`13_reminders_dashboard.sql`](13_reminders_dashboard.sql) once in the SQL Editor (after `12`). It schedules two jobs: the reminders daily at 06:00 UTC and the dashboard refresh every minute.
2. **Edge Functions → Deploy a new function → Via Editor**: name `send-email`, code [`supabase/functions/send-email/index.ts`](../supabase/functions/send-email/index.ts).
3. Turn **Verify JWT** off for it; it checks for the secret key itself.
4. Check as admin: **Dashboard** shows the counts. Click **Refresh now** ("Dashboard refreshed in … ms"), then **Run reminders now**: overdue partner tasks get a reminder, which appears under **Email outbox** as "sent" with a `SIM-` reference. Nothing is emailed for real.
5. **Automations** tab: every automation with its runs of the last 7 days; "Dead" should be 0.

If an email stays on "queued", `send-email` was not reached: check its name, step 3 of this section, and step 3 at the top (`functions_base_url`, `service_role_key`).

## 16. Release candidate fixes (Day 11)

1. Run [`14_release_candidate.sql`](14_release_candidate.sql) once in the SQL Editor (after `13`). No Edge Function changes.
2. Vercel: the repository now has `web/vercel.json`, so links such as `/c/<slug>` (the QR codes) open the app instead of a 404. Redeploy the site from the latest commit.
3. Check: Authentication → Users → delete a test customer who uploaded a document: it works now, and the customer's case disappears from Admin → Customers.

## 17. Handover (Day 12)

No database or function changes. Redeploy Vercel from the latest commit for the plain-text Settings fields. The handover checklist (owners, passwords, keys, backups) is in [`docs/handover.md`](../docs/handover.md).

## Later schema changes

Each new migration gets the same treatment: I build the SQL, and you paste it into the SQL Editor. If you later want this automatic, the Supabase **GitHub integration** (Project Settings → Integrations) can apply the migrations from the repository on every push, without involving your PC. The migration history recorded by step 1 keeps it from re-running these migrations.
