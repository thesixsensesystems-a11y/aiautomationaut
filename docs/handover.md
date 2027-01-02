# Handover: AI automation pilot

This document covers the handover deliverables listed in the project plan. The technical details live in the [README](../README.md) (how each part works) and [deploy/README.md](../deploy/README.md) (how the hosted project was set up, step by step). The demo is in [demo-script.md](demo-script.md).

## 1. What is handed over

| Deliverable (plan) | Where |
|---|---|
| Working pilot system | https://aiautomationaut.vercel.app (frontend) on the hosted Supabase project |
| Source code and configuration files | The Git repository (this folder). No secrets are in it: `.env` files are ignored |
| Full access to all accounts and environments | Section 2 |
| Database structure and permissions | Section 3 |
| n8n workflows and automation settings | Section 4 (Supabase-native automations instead of n8n) |
| API documentation and Mock Provider details | Section 5 |
| Testing report | Section 6 |
| Known issues and deferred features | Section 7 |
| Monthly third-party cost breakdown | Section 8 |
| Backup, recovery and maintenance instructions | Section 9 |

## 2. Accounts and environments

All accounts belong to the client. Before go-live, make sure each one has the client as owner and that passwords and keys used during the build are changed.

| Account | What runs there | Handover action |
|---|---|---|
| Supabase (organisation and project) | Database, login, file storage, Edge Functions, scheduled jobs | Client is owner; remove build-time members; rotate the service key if it was shared (Project Settings → API keys), then update the Vercel and local `.env` copies |
| Vercel | The frontend, built from the `web` folder of the repository | Client is owner; environment variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the anon key is public by design) |
| GitHub repository | Source code | Client is owner. The repository is public today: make it private if the code should not be visible |
| Email provider | Not chosen yet; emails are simulated | See section 7 |
| Domain / DNS | Not set up; the site runs on the Vercel address | When a domain is added in Vercel, change `public_site_url` (Admin → Settings) and regenerate the QR codes; set the Supabase Auth Site URL to match |
| n8n, AI API | Not used (section 4; AI mapping deferred) | None |

**Logins in the app.** One admin, 30 partner accounts (`partner01..30@example.test`, one per region) and the test customers. The demo password was set only in the SQL Editor; change it before the system is shown to anyone outside the project (SQL Editor: `update auth.users set encrypted_password = extensions.crypt('<new password>', extensions.gen_salt('bf')) where email = '<email>';`). Partner emails are placeholders: replace them on Admin → Partners & regions with real addresses before real partners log in.

**Secrets** (never in the repository):

| Secret | Where it is kept |
|---|---|
| Service role key | Supabase (Project Settings → API keys); Edge Functions read it automatically |
| Service key for database → function calls | Supabase Vault, `service_role_key` (deploy/README step 3) |
| Finance webhook secret | Supabase Vault, `finance_webhook_secret` (created by migration 12) |
| Database password | Supabase (Project Settings → Database) |

## 3. Database structure and permissions

Postgres on Supabase, built from the migrations in `supabase/migrations` (the same SQL is bundled in `deploy/01_schema_and_seed.sql` for a new project).

**Main tables** (schema `public`):

| Area | Tables |
|---|---|
| Records | `entities` (building / primary entity), `subunits` (units), `opportunities` (score at or above the threshold), `scoring_rules` |
| Import | `import_batches`, `import_review_rows` |
| Cases and partners | `regions` (PostGIS polygons), `partners`, `cases` (digital case, public slug, QR), `inquiries`, `tasks`, `status_events` (history) |
| Customers | `profiles`, `customer_cases` (one user and one unit), `proposals` (versioned), `documents`, `consent_texts`, `consents` |
| Financing | `finance_applications`, `finance_status_events` |
| Platform | `app_settings` (all editable settings), `automation_runs` (log of every automation), `email_messages` (outbox) |

Views such as `opportunity_ranking`, `case_overview`, `customer_case_overview` and `task_overview` run with the reader's permissions (`security_invoker`), so they never show more than the tables.

**Permissions.** Row-level security is on for every table. The role comes from the login (`app_metadata.role`, settable only by the service role):

| Role | Sees |
|---|---|
| admin | Everything; only role that can change settings, pricing, scoring, partners and regions |
| partner | Its own partner record; entities and opportunities in its region; its own cases, inquiries, tasks, and the customer cases, proposals, documents and financing under them |
| customer | Only its own customer cases and what hangs under them; another customer in the same building sees nothing of it |
| visitor (anon) | No table. Only the public case page fields (`public_case_fields`), consent texts and the inquiry form, with rate limits |

Status changes, financing decisions and proposals are written only through database functions that check the role, so nobody can set a status directly. The automation internals (schema `automation`) are not reachable through the API. Checked by `npm run verify:privacy` (253 checks, section 6).

**Files.** Storage buckets: `imports` (admin only), `documents` (private; customer, its partner and admin), `qr-codes` (public images).

## 4. Automations (instead of n8n)

The plan named n8n. On the client's guidance (30 Dec) the automations are built inside Supabase instead: database triggers, pg_cron schedules, pg_net calls and Edge Functions. That removes one account and one monthly cost, and keeps every automation next to the data it protects. All ten share one pattern:

- `automation.run(automation, event_key, payload)` writes one row in `automation_runs`. The event key is unique per automation, so the same event never runs twice.
- A handler either runs SQL directly or calls an Edge Function, which reports back.
- A failed run is retried every 5 minutes (job `automation-retry`); after 3 retries it is "dead" and an admin task is created. A function call with no answer after 15 minutes counts as failed.
- Every run, with its payload (ids only), result and error, is visible on **Admin → Dashboard → Automations**.

| Automation | Trigger | Handler |
|---|---|---|
| AUT-01 Import | File uploaded on Admin → Import | Edge Function `import-records` |
| AUT-02 Scoring | Entity imported or changed; Rescore all | SQL |
| AUT-03 Digital case | New opportunity | SQL; QR image by Edge Function `case-qr` (AUT-03-QR, in runs of 500 cases) |
| AUT-04 Inquiry assignment | Inquiry on a case page | SQL: partner of the region, with a task |
| AUT-05 Customer case | Customer registers from a case page | SQL |
| AUT-06 Proposal | Proposal sent or answered | SQL: partner task and history |
| AUT-07 Financing sent | Application submitted | Edge Function `mock-provider` |
| AUT-08 Financing status | Signed provider update on `finance-webhook` | SQL |
| AUT-09 Reminders | Daily 06:00 UTC (job `aut09-daily-reminders`); Run reminders now | SQL; emails through `send-email` |
| AUT-10 Dashboard | Any data change; refreshed each minute (job `aut10-dashboard-refresh`) | SQL |

**Automation settings** (Admin → Settings): `reminders` (on/off and the day counts), `email`, `financing`, `mock_provider`, `import_rules`, `inquiry_limits`, `inquiry_due_hours`, `max_users_per_unit`, `public_site_url`, `public_case_fields`, `branding`. Pricing and scoring have their own pages.

## 5. APIs and the Mock Provider

The frontend talks only to Supabase's API with the public anon key and the user's login; row-level security decides what comes back. Edge Functions (all with "Verify JWT" off; each checks its own caller):

| Function | Who may call | Input → output |
|---|---|---|
| `import-records` | Service key (the automation pattern) | `{ run_id }` of an AUT-01 run → reads the uploaded file, reports created / updated / rejected / to review |
| `case-qr` | Service key | `{ run_id }` of an AUT-03-QR run → SVG per case in `qr-codes`, pointing to `<public_site_url>/c/<slug>` |
| `mock-provider` | Service key | `{ run_id, payload }` of an AUT-07 run → answers 202, then sends signed status updates to `finance-webhook` |
| `finance-webhook` | Anyone, but only a correctly signed body is accepted | Provider status event → 200 accepted, 401 bad signature, 400 refused |
| `send-email` | Service key | `{ run_id }` of an EMAIL run → marks the message sent (simulated, reference `SIM-…`) |

**Import file format** (placeholder fixed template, CSV or JSON, one row per unit):
`external_ref, entity_name, subunit_ref, subunit_name, address, postal_code, municipality, lat, lng, building_year, area_m2, annual_consumption, energy_label, contact_email`. `external_ref` is the key: the same value updates the record; a row without it goes to the review list.

**Mock Provider.** A simulation only: the platform never makes a credit decision.

- What it receives: application id, case number, amount, currency and the document types present. Never a name, email or phone.
- Rules (`mock_provider` setting): a required document type missing → `documents_missing`; amount above `decline_above` (300,000) → `declined_in_simulation`; otherwise `approved_in_simulation`. It first sends `under_review`, then decides after `delay_seconds`.
- The admin can make it send any status from **Financing** (simulate), to show every response.

**Webhook contract** (what a real provider must send to `finance-webhook`):

```json
{ "event_id": "unique id", "sent_at": "ISO time", "application_id": "uuid",
  "status": "under_review | documents_missing | approved_in_simulation | declined_in_simulation",
  "submission": 1, "message": "optional text for the customer" }
```

Header `x-provider-signature`: hex HMAC-SHA256 of the raw body with the shared secret (Vault `finance_webhook_secret`). Events older than 10 minutes are refused; a repeated `event_id` is processed once; an update for an earlier submission or an already decided application is kept but ignored. To connect a real provider, replace `mock-provider` and keep this contract (real status names would be mapped in `finance_webhook_receive`).

## 6. Testing report

Twelve automated suites run against a fresh local copy of the database with the real accounts and APIs: `npm run verify:all`. All pass (last run 3 Jan 2027).

| Suite | Checks what |
|---|---|
| `verify` | Setup: logins, basic role separation, automation pattern (logging, duplicate event, 3 retries then dead with an admin task, retry job) |
| `verify:import` | AUT-01: parsing, validation, duplicates, review list |
| `verify:scoring` (25) | AUT-02: rules, missing values, threshold, ranking |
| `verify:cases` (35) | AUT-03 and AUT-04: case, QR, public page, inquiry assignment |
| `verify:partner` (28) | Partner portal for all 30 partners, region separation |
| `verify:customer` (33) | AUT-05: registration, two customers under one entity |
| `verify:proposals` (59) | AUT-06: pricing, versions, documents, consents |
| `verify:settings` (24) | Client pilot settings |
| `verify:finance` (40) | AUT-07 and AUT-08: every Mock Provider response, signatures, separation |
| `verify:reminders` (36) | AUT-09 and AUT-10: reminders, escalation, email, dashboard |
| `verify:privacy` (253) | Every role against every table, file and admin function; account deletion |
| `verify:e2e` (23) | One building through the whole workflow; all ten automations ran, none failed |

**Performance** (`npm run verify:performance`): 1,000 records imported, scored and turned into 403 digital cases with QR codes in about 3 seconds; every page call under 0.25 s. At 10,000 records: import 2.4 s, all QR codes within 21 s, pages 0.5–2 s.

**On the hosted project** (read-only checks after each deploy): all settings and functions present; visitors refused on every admin function; functions refuse unauthorised calls; no failed or dead automation runs; every case has a QR code pointing to the Vercel address; deep links such as `/c/<slug>` open the app.

Day 11 fixed ten issues found in testing; they are listed in the README under "Release candidate checks".

## 7. Known issues and deferred features

**Deferred by the plan's scope rules** (in the plan's order):

1. AI-assisted import mapping: a fixed column template is used instead.
2. Document templates and PDF generation: upload and storage are built.
3. Multi-level escalation: one reminder plus an admin task is built.
4. Dashboard charts: count tables are built.

Out of scope as planned: real bank integration, drone or satellite image analysis, supplier management, tendering, execution supervision, funds transfer.

**Before real users or real data:**

| Item | Now | What is needed |
|---|---|---|
| Email | Simulated: every message is in Dashboard → Email outbox, nothing is sent; sign-up email confirmation is off | Pick a provider, set SMTP in Supabase (Authentication → Emails), turn "Confirm email" back on, and connect `send()` in `send-email` |
| Password reset | No screen; the admin sets passwords in the SQL Editor | Comes with email: Supabase's recovery email plus a reset page |
| Consent texts | Marked "TEMPORARY TEST TEXT" | Legal-approved wording as a new version in `consent_texts` |
| Business rules | Placeholder columns, scoring, pricing, regions, partners | The client's final inputs (`docs/open-inputs.md`) |
| Personal and financial data | Test data only | Security and consent review first (plan scope rule) |
| Deleting a user | Deletes the person's cases, applications, documents, consents and emails; their uploaded files stay in Storage | Delete the folder `documents/<customer case id>` in the Storage browser |
| Large data | Opportunity list loads up to 2,000 entities | Server-side paging if the data grows past that |
| Product order | Complete (50,000) is the cheapest product but gives the biggest saving | Confirm with the client that this order is intended |

## 8. Monthly third-party costs

Prices are the providers' list prices in USD as published in January 2027; check the providers' pricing pages before buying.

| Service | Pilot (test data, internal) | Production |
|---|---|---|
| Supabase | Free: $0, but the project pauses after a week without use and has no backups | Pro: $25 per organisation per month, includes compute for one small project and daily backups kept 7 days |
| Vercel | Hobby: $0, only allowed for non-commercial use | Pro: $20 per month per member who deploys |
| Email provider (e.g. Resend) | Not needed (simulated) | Free up to 3,000 emails a month (100 a day); $20 a month for 50,000 |
| Domain | – | About $10–20 a year |
| n8n | $0 (not used) | $0 |
| AI API | $0 (AI mapping deferred) | $0 |
| **Total** | **$0** | **about $45–65 a month** plus the domain |

Usage above the included amounts (database size, file storage, bandwidth) is billed on top; the pilot's data is far below those limits.

## 9. Backup, recovery and maintenance

**Backups.**
- Database: on Supabase Pro, daily backups are automatic (kept 7 days) and can be restored from Database → Backups. Point-in-time recovery is a paid add-on. The free plan has no backups, so move to Pro before real data.
- Files in Storage (documents, QR codes) are **not** part of the database backup. QR codes can be regenerated any time (Admin → Settings → Regenerate QR codes). Customer documents need their own copy if they matter: download the `documents` bucket periodically.
- Code and setup: the Git repository. The database can be rebuilt from scratch with the SQL in `deploy/` (next point).

**Recovery.**
- Restore a backup: Supabase → Database → Backups → choose the day → Restore. The site keeps working; data after that moment is lost.
- Rebuild on a new project: follow deploy/README.md from step 1 (`01_schema_and_seed.sql` already contains every migration), paste the five Edge Functions, set the Vault secret, create the accounts, then point Vercel's two environment variables to the new project and redeploy.
- A wrong setting: change it back on Admin → Settings; every setting shows when it was changed.

**Routine checks** (weekly, a few minutes):
- Admin → Dashboard → Automations: every automation should show 0 dead runs. A dead run also creates an admin task with the error. Fix the cause, then repeat the action that started it (for example upload the file again, Rescore all, Regenerate QR codes or Run reminders now); a dead run is not retried by itself.
- Admin → Tasks: escalations ("Escalation: …") are tasks partners left open.
- Supabase → Integrations → Cron: the three jobs (`automation-retry`, `aut09-daily-reminders`, `aut10-dashboard-refresh`) are active.
- Supabase → Reports: database size and usage against the plan limits.

**Housekeeping.** The automation log grows with every run (the dashboard refresh adds one per changed minute). When it gets large, delete old successful runs in the SQL Editor:

```sql
delete from public.automation_runs where status = 'succeeded' and created_at < now() - interval '90 days';
```

**Schema changes.** Add a new migration in `supabase/migrations`, build its deploy file (`npm run build:sql -- <version> <file>`), run it in the SQL Editor after the previous ones, and add a step to deploy/README.md. Each Edge Function is one file that can be pasted into the dashboard editor.
