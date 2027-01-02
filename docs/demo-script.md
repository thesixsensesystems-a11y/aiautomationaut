# Day 12 demo script

About 30 minutes on the live site, https://aiautomationaut.vercel.app. The steps follow the plan's list "On Day 12 the demo shows". Use two browser windows (one normal, one private) so two people can be signed in at the same time.

## Before the demo (15 minutes, the day before)

1. Sign in as admin and open **Dashboard → Automations**: 0 failed and 0 dead runs.
2. Pick the demo building: **Opportunities**, region filter on one region, open a case in **Cases** and follow its page link; pick one whose page shows **Units** 2 or more. Note its page link and the region's partner (for example `partner09@example.test` for Region 09).
3. Have a test PDF or image ready for the document upload (any file marked "test").
4. Make sure you know the admin and partner passwords. Customers are created live in the demo, with `@example.test` addresses.
5. Optional dry run: do steps 6–10 once with two throwaway customers, then delete them in Supabase → Authentication → Users (their cases, proposals and applications go with them).

## The demo

### 1. Import of 1,000 test records (admin)

**Import**: the import history shows the batch of 1,000 rows from the test file (`data/test-records.csv`): created, updated, rejected (rows with errors, shown with the reason) and "to review" (rows without a record ID). Upload the same file again to show the duplicate rule: the record ID is the key, so nothing is created twice; existing records are updated.

*Say:* the import is automation AUT-01; scoring (AUT-02) and cases (AUT-03) follow by themselves.

### 2. Records on a map with opportunity scores (admin)

**Opportunities**: the map and the ranked list. Filter by region, minimum score, "Opportunities only". Click a point or row: the score breakdown per criterion, with missing values shown as "missing". **Scoring** shows the rules and the threshold (60), editable.

### 3. Automatic digital case, dedicated page and QR code

**Cases**: every opportunity got a digital case with a case number and a QR code. Open the demo case's page on a phone by scanning its QR code: it shows only the case ID, region and number of units, never a name, contact or amount.

### 4. Website inquiry assigned to a partner

On the case page (phone or private window, not signed in), fill in **Interested? Send us your details** with a test name and `visitor1@example.test`, and **Send inquiry**.
Back as admin, **Inquiries**: the inquiry is already assigned to the region's partner, with a task and a due time (AUT-04).

### 5. 30 partner accounts with separate permissions

**Partners & regions**: 30 partners, one region each. Sign in as the demo partner in the private window: its **Home** shows only its region, its inquiries (the new one), cases and tasks. Sign in as a partner of another region: the inquiry and the demo building are not there.

### 6. Two individual cases under the same primary entity

In the private window (signed out), on the demo case page click **Start my personal case**, create an account `demo.customer.a@example.test`, choose **unit 1**, accept the registration consent. Repeat with `demo.customer.b@example.test` and **unit 2**.
As admin, **Customers**: two customer cases under the same building, each with its own user and unit (AUT-05). The partner got a task for each.

### 7. Different personalised proposals (partner)

As the partner, open customer A's case, **New proposal version**: choose the options to offer (Basic, Comfort, Complete) and the unit's details, then **Send to customer**. Do the same for customer B with other options or details: the prices, savings and values differ.
As customer A: the proposal with its scenarios; **Accept the chosen option** (this records the consent with the text version and time). Customer B can decline or leave it open.

### 8. Two separate financing applications

As customer A: **Request financing**, amount 100,000, upload a **Quote** and a **Proof of income** document, accept the financing consent, **Submit**.
As customer B: **Request financing**, amount 350,000 (above the test limit of 300,000), with the same two documents, **Submit**.

### 9. Different status responses from the Mock Provider

Within seconds both go to "under review", then the Mock Provider decides with its test rules (AUT-07 sends, AUT-08 receives the signed reply):
- customer A: **approved in simulation**
- customer B: **declined in simulation** (amount above the limit)

To show the third response, as admin open **Financing**, pick an application and use **Simulate a provider update** → documents missing: the customer sees what is missing and can **Submit again**. Every step is in the application's history with who caused it.

*Say:* the platform makes no credit decision; a real provider later replaces the Mock Provider with the same signed messages.

### 10. One customer cannot access another customer's financial information

Signed in as customer A: only its own case, proposal and application. Customer B's amount, documents and decision are nowhere, although both live in the same building. The partner of another region sees neither. This is enforced in the database (row-level security), not just hidden in the screens, and checked by 253 automated permission tests.

### 11. Automations, reminders and dashboard updates running

As admin, **Dashboard**: the counts from record to financing have already moved with what was just done (refreshed within a minute by AUT-10). **Automations** tab: every automation with its runs, failures and last run, and the three scheduled jobs. **Run reminders now** (AUT-09) and open **Email outbox**: reminder emails for open tasks and proposals (simulated, not sent).

### 12. Platform and documentation on client-owned accounts

Show the Supabase project and the Vercel project under the client's accounts, the Git repository, and `docs/handover.md`.

## After the demo

- Delete the demo customers in Supabase → Authentication → Users, or keep them as examples.
- Test inquiries can stay; they are marked with the visitor's test address.
