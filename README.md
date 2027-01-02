# AI automation pilot
version 1.0.4

Pilot platform from the *AI automation pilot: 120-hour project plan*. It imports and scores opportunity data, generates digital cases with a QR page, runs a network of 30 partners, gives each customer a private portal with proposals, and submits financing applications to a simulated provider.

## Stack (as built)

| Layer | Choice |
|---|---|
| Database, auth, files, permissions | Supabase: Postgres + PostGIS, Auth, Storage, row-level security |
| Automations | **Supabase-native**: database triggers, pg_cron, pg_net, Edge Functions. This replaces n8n, as the plan recommends; the client still has to approve the change. |
| Frontend | Vite + React + TypeScript, Mantine UI kit, one app with admin / partner / customer views |
| Map | Leaflet + OpenStreetMap |

## Layout

```
supabase/
  config.jsonc          local stack config
  migrations/           schema, RLS, storage, automation pattern, views
  functions/            Edge Functions (import-records, case-qr, mock-provider, finance-webhook, send-email)
  seed.sql              placeholder regions, settings, scoring rules, consent texts
scripts/
  generate-test-data.mjs  1,000 test records -> data/test-records.{csv,json}
  create-users.mjs        admin + 30 partners + 2 demo customers
  set-vault-secret.mjs    service role key into Vault (for pg_net -> Edge Functions)
  verify-setup.mjs        access-separation and automation-pattern checks
  verify-import.mjs       import checks (AUT-01)
web/                    frontend
data/                   generated test data (data/partners.csv overrides the placeholder partners)
docs/open-inputs.md     client inputs still needed
```

## Local setup

Requires Node 20+, Docker Desktop (running).

```powershell
npm install
npx supabase start                # first run downloads the Docker images
copy .env.example .env            # fill in from: npx supabase status -o env
copy web\.env.example web\.env    # URL + anon key only
npm run seed                      # Vault secret + 33 accounts
npm run verify                    # 16 access and automation checks
npm run verify:import             # 25 import checks
npm run dev                       # http://localhost:5173
```

After `npx supabase db reset`, run `npm run seed` again.

Demo accounts: `admin@example.test`, `partner01@example.test` … `partner30@example.test`, `customer1@example.test`, `customer2@example.test`. They all use `DEMO_PASSWORD` from your `.env`, for test environments only.

Local tools: Studio <http://127.0.0.1:54323>, Mailpit (captured emails) <http://127.0.0.1:54324>.

## Access model

Roles live in `auth.users.app_metadata.role`. Only the service role can set it, and it is mirrored into `profiles.role`. Row-level security policies enforce access:

- **admin** sees and changes everything.
- **partner** sees its own partner record; the entities, sub-units and opportunities in its region; and its own cases, inquiries, tasks and customer cases.
- **customer** sees only its own customer cases and the proposals, documents, consents and finance applications under them. It cannot set an application status or change its own role.
- **anonymous** has no table access. The public case page and the inquiry form go through three functions: `get_public_case` (only the fields in `public_case_fields`), `get_consent_text` and `submit_inquiry` (validated input, duplicate and rate limits: per email address and in total, `inquiry_limits`).

## Automation pattern

Every automation (AUT-01 … AUT-10) goes through `automation.run(automation, event_key, payload)`, which writes one row to `public.automation_runs`:

- **Logging**: status, attempts, payload, result and last error per run.
- **Duplicate prevention**: `(automation, event_key)` is unique, so a repeated event is skipped.
- **Retry**: the `automation-retry` pg_cron job runs every 5 minutes with back-off. After 3 retries the run is marked `dead` and an admin task is created.
- **Handlers**: registered in `automation.handlers`. Kind `sql` is a database function. Kind `http` is an Edge Function called through pg_net, which reports back through `public.automation_report(...)`.

## Import (AUT-01)

Admin > Import takes a `.csv` or `.json` file (max 20,000 records) with the columns of `data/test-records.csv`. The import runs in the background:

- **Validation**: a row with a missing or impossible value is rejected with a reason; the other rows still go in. A file that cannot be read is refused as a whole.
- **Duplicates** (placeholder rule): an entity is one `external_ref`, a sub-unit one `external_ref` + `subunit_ref`. Within a file the last row wins.
- **Re-import**: existing records are updated, never duplicated. Empty optional cells keep the stored value.
- **Region**: set from the coordinates. Entities outside every region are imported and counted under "No region".

Columns and validation rules are in the parsing part of `supabase/functions/import-records/index.ts`.

## Scoring (AUT-02)

Every entity gets a score from 0 to 100 in `opportunities`, rescored automatically after imports, sub-unit changes, rule changes and threshold changes. Each rule in `scoring_rules` turns one value into 0–100 points; the score is the weighted average, and `opportunity_threshold` decides what counts as an opportunity. Missing values score 0 points and are flagged in the breakdown. How each rule type, source and aggregation works is documented at the top of `supabase/migrations/20261224100000_scoring.sql`.

Admin > Opportunities and the partner home page show the ranked list next to the map, with filters for region, minimum score, opportunities only and name. RLS applies, so a partner sees and ranks only its own region.

## Digital cases and QR pages (AUT-03)

When an entity becomes an opportunity it gets a case automatically: a case number (`CASE-000001`, best score first), a random public slug and the partner of its region. A case is never removed when the score drops later. The `case-qr` Edge Function (AUT-03-QR) then draws a QR code that opens `<public_site_url>/c/<slug>` and stores it as an SVG in the public `qr-codes` bucket.

- Admin > Cases lists every case with its QR code (click to download) and page link. **Regenerate QR codes** redraws them all, for example after `public_site_url` changes.
- `generate_case(entity_id)` lets an admin create a case for an entity below the threshold.
- The public page shows only the fields listed in the `public_case_fields` setting (placeholder: name, municipality, region, number of units) plus an inquiry form.

## Inquiry assignment (AUT-04)

Inquiries come from the case page (`/c/<slug>`) or the website form (`/inquiry`, where the visitor picks a location on the map). Each new inquiry is assigned automatically:

1. From a case page: to the case's partner.
2. Otherwise: to the partner of the region that contains the location (PostGIS), the one with the fewest open inquiries if a region has several.
3. The partner gets a follow-up task due after `inquiry_due_hours` (48). An inquiry outside every region, or without a location, stays unassigned and becomes an admin task.

The form records which consent text version was accepted. The same email sending the same form within 10 minutes is kept once; more than 5 inquiries per email per hour are refused. Admin > Inquiries shows all of them; partners see their own under My cases and My inquiries.

## Partner portal (Day 6)

Each partner signs in with its own account and works only on its own rows (row-level security):

- **My region**: what is on its plate (new and open inquiries, open and overdue tasks, open cases, opportunities in the region), its to-do list and the ranked opportunities on the map.
- **My inquiries / My cases**: open one to see the details, change its status with a note, add a note, and see its full history.
- **My tasks**: follow-ups with due dates; overdue ones are marked.

Rules enforced in the database:

- A partner can change only the **status** of its own inquiries, cases and tasks. A guard trigger refuses any other column, also through the plain table API. An inquiry cannot go back to "new", and only an admin can cancel a task.
- Every status change, partner change and note is written to `status_events`, with who and when.
- Marking an inquiry contacted, converted or rejected closes its open follow-up task. Its case moves from new to contacted, and to in progress when the inquiry is converted.
- The admin can **reassign** an inquiry (Inquiries > open one > Assign to partner). The old follow-up is cancelled and the new partner gets one.

Admin > Partners shows all 30 partners side by side; Admin > Tasks shows partner follow-ups and admin tasks.

## Customer registration and portal (Day 7, AUT-05)

A building (entity) can have several units (sub-units), each with its own customer:

1. The customer opens the building's case page (from its QR code) and clicks **Start my personal case** (`/register?case=<code>`).
2. It creates an account (name, email, phone, password), chooses its unit and accepts the consent text. The accepted text is stored in `consents`.
3. AUT-05 sets up the new customer case: it gives the case the building's partner, moves the building's case to in progress, converts the customer's own open inquiries on that case (closing their follow-ups) and creates a "New customer" task for the partner.
4. **My cases** shows each of the customer's units with its details and its partner's contact address. Another unit can be added with the case code or link. Proposals and documents follow on Day 8.

Rules enforced in the database:

- One customer per unit. The unit list shows a taken unit as "already registered", never by whom. At most 10 units per account; only customer accounts can register.
- A customer sees only its own customer cases, units, consents and profile, and no tasks, inquiries or other customers, also through the plain table API. It can change only its name and phone.
- A partner sees its own customers (name, email, phone) under **My customers**; the admin sees all under **Customers**.

## Proposals, documents and consents (Day 8, AUT-06)

**Pricing and value engine** (`price_proposal`): assumptions in, priced scenarios out. For each scenario:

- price = (fixed fee + price per m² × area) × (1 − discount), plus VAT
- saving per year = annual consumption × saving % for the current energy label × energy price
- payback = price incl. VAT ÷ saving per year
- net value = savings over N years (energy price rising each year) − price incl. VAT
- energy label after = current label improved by the scenario's steps

The values are **placeholders** in the `pricing` setting (Admin > Pricing) until the client's formulas arrive. Missing unit details are reported, never guessed.

**Proposals (AUT-06)**: in **My customers** the partner opens a customer, sees the unit's details as defaults, may change area, consumption, label, energy price and discount (up to the maximum) and the options to offer, and sees the calculation live. **Save as new version** runs AUT-06: every change is a new version (v1, v2, …) that keeps its own assumptions and prices, so later price changes never alter it. Drafts are invisible to the customer. **Send** shares a version; an unanswered earlier one is replaced; the customer case moves to "proposal sent" and the "prepare a proposal" task is done.

**The customer** opens its case, compares the options, and accepts one, which records its consent (text version, time, account; not a legal e-signature), or declines with a message. The partner gets a follow-up task either way; after acceptance no new version can be made.

**Documents**: energy bill, floor plan, photo, quote or other (PDF, PNG, JPEG, up to 20 MB) in the private `documents` bucket under the customer case. The customer, its partner and the admin can open them; only the uploader can remove one.

**Consents**: each customer sees its consents (registration, proposal acceptance) with text version and time.

## Financing with the Mock Provider (Day 9, AUT-07, AUT-08)

Financing is a **simulation**: the Mock Provider answers with test rules, and the platform never makes a credit decision.

**The application**: each customer case (one user and one unit) has one open application: self-funding or financing, the requested amount (within the `financing` limits; the accepted proposal's price or the 100,000 ILS average is only a suggestion), a note, the required documents and the financing consent. Written only through RPCs (`save_`, `submit_`, `cancel_finance_application`), so nobody can set a status directly.

**Statuses**: draft → submitted → under review → approved in simulation / declined in simulation; documents missing (fix and submit again); cancelled. Every change lands in `finance_status_events` with who caused it (customer, provider, admin) and the provider's message.

**AUT-07 (send)**: submitting a financing application fires a database trigger; the automation pattern posts it through pg_net to the `mock-provider` Edge Function. The provider gets only what it needs: application id, case number, amount, currency and the document types present, never a name, email or phone. The run is done when the provider acknowledges; without an answer it is retried.

**Mock Provider rules** (`mock_provider` setting): a required document type is missing → documents missing; amount above `decline_above` (300,000) → declined; otherwise approved. It first answers "under review", then decides after `delay_seconds`. The admin can make it send any status from **Financing** (simulate), to show every response.

**AUT-08 (receive)**: the provider calls the public `finance-webhook` Edge Function. The request counts only if its `x-provider-signature` is the HMAC-SHA256 of the body with the shared secret (Vault `finance_webhook_secret`, created by the migration); events older than 10 minutes are refused, a repeated `event_id` is processed once, and an update for a decided application or an earlier submission is kept as "Ignored". AUT-08 then sets the status, the customer case moves to "financing", and the partner gets a task (documents missing, approved, declined; self-funding too).

**Who sees it**: the customer only its own application and history; its partner and the admin all of that case. Another customer of the same unit or building, another partner and visitors see nothing.

The verify scripts use `.env`, overridden by `.env.local` if that file exists. `npm run verify:all` runs the setup, import, scoring, case/inquiry, partner-portal, customer-portal, proposal, settings, finance, reminder/dashboard, privacy and end-to-end checks; `npm run verify:performance` is separate.

## Reminders, escalation and dashboard (Day 10, AUT-09, AUT-10)

**AUT-09 (daily, pg_cron at 06:00 UTC = 08:00 in Israel)**: one run per day (the date is the event key), rules in the `reminders` setting:

| When | What happens |
|---|---|
| A partner task is past its due date | One reminder email to the partner |
| Still open `escalate_after_hours` (24) after the reminder | An admin task "Escalation: ..." (the plan keeps one reminder plus an admin task, no further levels). When the partner finishes the task, the escalation closes too |
| The task's partner is inactive | Straight to the admin |
| A proposal sent and unanswered for `proposal_reminder_days` (5) | One reminder email to the customer, with the case link |
| Financing on "documents missing" for `documents_reminder_days` (3) | One reminder email to the customer, per submission |

The admin can run it at once with **Run reminders now** on the dashboard; `enabled: false` turns it off.

**Email (simulated)**: each email is one `EMAIL` run of the automation pattern, keyed per reminder, so nobody gets the same reminder twice and a failed send is retried. The run carries only the message id; the `send-email` Edge Function reads the message, marks it sent with a `SIM-` reference and reports back. Nothing leaves the platform: the admin reads every message in **Dashboard > Email outbox**, a partner or customer only its own. A real provider plugs in at `send()` in the function when the client picks one.

**AUT-10 (dashboard)**: statement triggers on the business tables mark the summary as changed; a pg_cron job refreshes the summary (materialized) views within a minute, as one logged AUT-10 run per change (**Refresh now** does it at once). The admin dashboard (`get_dashboard`, admin only) shows counts from record to financing, financing by status and amount, tasks and reminders, per region, per partner, and the live health of every automation (runs, failed, dead, last run) with the scheduled jobs. Count tables, no charts (plan scope rule 4).

**End-to-end test**: `npm run verify:e2e` takes one building through the whole workflow with the real accounts and APIs (import, scoring, case and QR, inquiry, two customers, proposals, documents, financing approved, reminders, escalation, dashboard) and checks that all ten automations ran and none failed.

## Release candidate checks (Day 11)

**Permissions and privacy** (`npm run verify:privacy`, 253 checks): two customers in one building, their partner, another partner, a visitor and the admin. Every role reads every table and view through the API and gets exactly the rows the access model allows; every role tries the writes it must not make (set its own role, approve its own financing, move its case to another partner, change its region, write proposals, emails or history, touch another customer's documents), opens or uploads files it must not, and calls every admin-only function. Also checked: the public QR page leaks nothing; the inquiry form's rate limits; deleting an account deletes that person's data.

**Performance** (`npm run verify:performance`, pilot volume; `-- --scale 10` for 10,000 records), on the local stack:

| Step | Pilot (1,000 records) |
|---|---|
| Import (AUT-01) incl. scoring (AUT-02) and 403 digital cases (AUT-03) | 0.5–0.7 s |
| Upload to the last QR code (AUT-03-QR) | 3–4 s |
| Dashboard refresh (AUT-10) | about 20 ms |
| Every page call, admin and partner | under 0.25 s (map with all points 0.12 s, partner summary 0.21 s) |

At 10,000 records: import 2.4 s, 4,030 QR codes in 9 runs within 21 s, no failed run; page calls 0.5–2 s (opportunity list and partner summary are the slowest). Enough headroom for the pilot; beyond that, paging the opportunity list on the server is the first thing to change.

**Fixed** (migration `20270103100000_release_candidate.sql` and the frontend):

| Found | Fix |
|---|---|
| A user who had uploaded a document could not be deleted ("Database error deleting user"), so a customer's data could not be removed on request | Every link to a user now has a delete rule: the person's cases, applications, documents, consents and emails go with the account; records they made for others keep an empty author |
| The dashboard's change marker (Day 10) made every write wait behind a long transaction such as an import | A deferred trigger takes a number from a sequence at commit; nothing waits |
| Above a few thousand cases one QR run hit the Edge Function time limit and was retried forever ("Regenerate QR codes" too) | QR codes are requested in runs of 500 cases |
| A document row could be registered without a file, or with a path in another case's folder (e.g. to tick off a required document) | The file must exist, in the case's own folder |
| The inquiry form had a per-email limit only | Also a total limit per hour (`inquiry_limits` setting, default 300) |
| anon and authenticated held TRUNCATE, TRIGGER and REFERENCES on tables (not usable through the API) | Revoked; trigger functions cannot be called |
| 21 foreign keys without an index | Indexed |
| Deep links (QR codes open `/c/<slug>`) return 404 on Vercel | `web/vercel.json` sends every path to the app |
| A browser still signed in as a deleted account (or after a database reset) showed a blank page: an endless redirect between Home and Login | The app signs out when the account no longer exists; Home shows a message instead of redirecting |
| Above 1,000 entities the opportunity list and map silently showed only the first 1,000 (the API's row limit) while saying "top 2000" | Loaded in pages of 1,000, up to 2,000, and the count says what is shown |

Known limits, not fixed in the pilot: deleting a user leaves that person's uploaded files in Storage (delete the folder `documents/<customer case id>` in the Storage browser); there is no password change or reset screen (the admin sets a password in the SQL Editor, or email recovery once SMTP is set up).

## Handover (Day 12)

- [docs/handover.md](docs/handover.md): accounts and secrets, database structure and permissions, automations (instead of n8n), APIs and the Mock Provider webhook contract, testing report, known issues and deferred features, monthly costs, backup, recovery and maintenance.
- [docs/demo-script.md](docs/demo-script.md): the Day 12 demo on the live site, step by step, following the plan's demo list.
- Settings: text settings such as `public_site_url` are now plain fields (no JSON quotes); the site address is checked and a trailing slash removed.

## Pilot settings (30 Dec, from the client)

Every value below is a setting the admin can change; none is a final business rule.

| Topic | Pilot setting | Where to change it |
|---|---|---|
| Pricing | ILS, Israeli VAT 18%; fixed demo price per product: Basic 100,000, Comfort 150,000, Complete 50,000 (price per m² 0, so no floor area is needed) | Admin > Pricing |
| Financing | Average demo loan ILS 100,000: a planning figure, never applied automatically; each application has its own amount. Mock Provider only | Admin > Settings > `financing` |
| Scoring | Test rules; criteria, weights and threshold editable; missing values show as "missing" | Admin > Scoring |
| Duplicates | The record ID (`external_ref`) is the key; a row without one goes to the review list on the Import page, never merged | Admin > Settings > `import_rules` (`key_column`, `missing_key`: review or reject) |
| Partners and regions | 30 test accounts, temporary grid regions; name, contact email, region and boundary editable | Admin > Partners & regions |
| Consent | Version 2 texts marked "TEMPORARY TEST TEXT"; text version, user and time recorded | New row in `consent_texts` when the final wording arrives |
| Email | `simulated` (logged, not sent) until a provider is configured | Admin > Settings > `email` |
| Domain and branding | Test address, temporary design; app name, logo and colour | Admin > Settings > `branding`, `public_site_url`, then Regenerate QR codes |
| Public QR page | Case ID plus region and number of units only; never user details, financial information or documents | Admin > Settings > `public_case_fields` |
| Users per unit | Up to 5 accounts per unit, each with an own private case; the partner's task asks to confirm each extra user is authorised | Admin > Settings > `max_users_per_unit` |
| Automations | Supabase-native (triggers, pg_cron, pg_net, Edge Functions) instead of n8n, on the technical lead's guidance; documented in the handover | – |

Checked by `npm run verify:settings` (24 checks).

## Status

| Day | Deliverable | State |
|---|---|---|
| 1 | Project plan | done |
| 2 | Environment, data model, login, roles, RLS, automation pattern, test data, 30 partners | done locally; the hosted Supabase project, email domain and Git remote wait for client accounts |
| 3 | CSV/JSON import (AUT-01) | done locally with placeholder columns and duplicate rule; hosted setup in `deploy/README.md` |
| 4 | Map filters, scoring (AUT-02), ranked opportunity list | done with placeholder rules; tested locally (25 checks) and on the hosted project |
| 5 | Digital case, QR page (AUT-03), inquiry assignment (AUT-04) | done; tested locally (35 checks); cases and QR codes also on the hosted project |
| 6 | Partner portal: region, inquiries, cases, tasks, status changes, history | done; tested locally (28 checks, all 30 partners); hosted setup in `deploy/README.md` step 10 |
| 7 | Customer registration and portal (AUT-05), two customer cases under one entity | done; tested locally (33 checks); hosted setup in `deploy/README.md` step 11 |
| 8 | Pricing and value engine, versioned proposals, documents and consents (AUT-06) | done with placeholder pricing; tested locally (59 checks); hosted setup in `deploy/README.md` step 12 |
| 8+ | Client pilot settings (ILS pricing, scoring/partner/region/settings screens, import review list, several users per unit) | done; tested locally (all 8 suites); hosted setup in `deploy/README.md` step 13 |
| 9 | Finance gateway and Mock Provider (AUT-07, AUT-08) | done; tested locally (40 checks); hosted setup in `deploy/README.md` step 14 |
| 10 | Reminders, escalation, dashboard (AUT-09, AUT-10), end-to-end test | done; tested locally (36 reminder/dashboard checks, 23 end-to-end checks, all 11 suites pass); hosted setup in `deploy/README.md` step 15 |
| 11 | Bug fixes, privacy and permission testing, performance check | done; 253 privacy and permission checks, performance at pilot and 10x volume, 10 fixes; all 12 suites pass; hosted setup in `deploy/README.md` step 16 |
| 12 | Production deployment and handover | deployed on the client's Supabase and Vercel (QR codes on the Vercel address); handover document and demo script in `docs/`; demo pending |
