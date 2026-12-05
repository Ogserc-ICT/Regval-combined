# OGSERC Registration & Evaluation — Plan

Phase 0 · 5 Nov 2026 · companion to `docs/SPEC.md` (rules) and `docs/QUESTIONS.md` (open points).

## 1. Decisions to approve

| Area | Proposal | Why |
| --- | --- | --- |
| Framework | Next.js 16.4 (App Router), TypeScript strict, React Server Components, Server Actions for forms, route handlers for PDFs, exports, cron. **Cache Components off** (`cacheComponents: false`): every page is signed-in and must show current register data, so pages render per request (decided in Phase 1). Next.js 16 calls middleware "proxy" (`src/proxy.ts`). | Fixed by the brief |
| Database | PostgreSQL on Neon via the Vercel Marketplace; new project and database | Fixed by the brief |
| ORM | **Drizzle ORM** with the `node-postgres` driver | SQL-first, typed, thin; real interactive transactions and `SELECT … FOR UPDATE` for the counters; no query engine binary; easy to drop to raw SQL for triggers and reports |
| Migrations | **drizzle-kit** generating plain SQL files, committed and reviewed; hand-written SQL migrations for triggers, grants and constraints; applied by `drizzle-kit migrate` as a Vercel build step against `DATABASE_URL_UNPOOLED` | Migrations never run on a cold start |
| Auth | **Better Auth**: email + password (Better Auth's scrypt hashing), database sessions (12 hours), admin-created accounts only (sign-up and self-service account endpoints disabled), forced password change on first sign-in, sign-in rate limit (5 a minute). Optional TOTP two-factor can be added later. A Microsoft Entra ID provider can be added later without schema change (Q18) | Staff-only; works on Vercel with Postgres; sessions are revocable rows; no third-party identity service needed on day one |
| Authorisation | Our own `user_roles` table and one `authorize(user, action, record)` function called by every server action and route handler; UI hides what the server would refuse | **[G6–G8]** on the server |
| Validation | Zod schemas shared by forms and server actions | One validator per field type (phone, CAC, email) **[G5]** |
| Dates | `date-fns` + `@date-fns/tz`; one `lagos` module that owns "now", "today", working days and deemed receipt; `APP_TODAY` honoured outside production only | **[G13]** |
| Money | Integers in kobo (`bigint`), formatted at the edge | No floating-point rounding |
| UI | Tailwind CSS, shadcn/ui (Radix primitives), lucide icons, `next-themes` (dark by default), TanStack Table for registers, Recharts for dashboard charts | Premium dashboard look, one design system for both modules |
| PDFs | `@react-pdf/renderer` in Node route handlers, streamed (the four registration documents, Phase 10); a kept PDF goes to Vercel Blob (private) | No local disk, no Office |
| Exports | CSV and `.xlsx` (`exceljs`), generated in chunks and streamed | Replaces "Back up workbook now" |
| Email | None from Phase 9 (the Registry's acknowledgement emails left with it; G9 not applicable) until Phase 13 (§11m): documents sent through Microsoft 365 (Graph `sendMail` as the Commission's mailbox) | |
| Cron | Vercel Cron `0 6 * * *` → `/api/cron/daily-review` with `CRON_SECRET` | 07:00 Lagos |
| Tests | Vitest (domain unit tests, worked examples), Vitest + real Postgres for service and concurrency tests, Playwright for a few end-to-end role checks; GitHub Actions with a Postgres service container | Acceptance checks run in CI |
| Hosting | Vercel Pro, one project; function region and Neon region London (`lhr1` / `aws-eu-west-2`) if Neon offers it, else Frankfurt (`fra1` / `aws-eu-central-1`) | Closest to Lagos; confirm in Phase 1 (Q20) |

## 2. Architecture

```
app/ (routes, RSC pages, server actions, route handlers)
   │  calls
   ▼
src/server/services/   one service per use case: authorize → validate → transaction → audit → side effects
   │  uses                                   │ enqueues
   ▼                                         ▼
src/domain/   pure functions, no I/O         src/server/email, pdf, blob
   (category, fees, deadlines, documents,
    checks, flags, statuses, deemed receipt,
    working days, gate, next action)
   ▲
src/server/db/  Drizzle schema, queries, numbering service, audit writer
```

- **Domain layer is pure.** Every workbook formula in `SPEC.md` becomes a pure TypeScript function taking a plain record, its related rows, settings, reference data and "today". The same functions feed screens, PDFs, the dashboard, the daily review and exports, so one rule is never written twice. Worked examples in `SPEC.md` §30 are its tests.
- **Stored vs derived.** Stored: inputs, values set by actions, numbers, snapshots, and the deemed receipt date (frozen at save, since the holiday list can change later). Derived on read: everything green in the workbook (balances, flags, statuses of inward/outward items, SLA, counts). Volumes are small (a few thousand rows a year), so registers compute derived fields in the service layer per page; the dashboard uses SQL aggregates for counts plus domain functions where a rule is needed. If a list grows slow, a derived column is materialised and refreshed in the same transaction as its inputs.
- **Service pattern.** Every mutation is one function: `authorize` (role + record rules, returns 403 with every reason) → Zod validation (422 with every field error) → domain checks (409 with every blocking reason) → one DB transaction (writes, numbers, audit rows) → after commit: email and Blob uploads (failures recorded on the item, never rolled back into the transaction).
- **Numbering service** (§4).
- **Audit writer** inside the same transaction (§5).
- **Server-only time.** "Today" never comes from the browser.
- **Errors.** Blocked actions return a list, shown together, as the workbook buttons do.

## 3. Database schema

Postgres naming: snake_case tables, `id uuid` primary keys (except reference tables keyed by code), `created_at`/`updated_at timestamptz`, `created_by`/`updated_by` user ids. Every record table that can hold EXAMPLE data has `is_example boolean not null default false`. Text for every phone, CAC, TIN and reference **[G5]**.

### 3.1 Identity and access

| Table | Key columns |
| --- | --- |
| `users` | id, name, email (unique), active, must_change_password, pending_confirmation, notify_sound, removed_at, removed_by (unit_id dropped in Phase 9) |
| `sessions`, `accounts`, `verifications`, `two_factors` | Better Auth tables |
| `user_roles` | user_id, role (checked: registration, evaluator, supervisor, approver, finance, admin, viewer); unique (user_id, role) |

### 3.2 Settings and reference data

| Table | Key columns |
| --- | --- |
| `settings` | key (pk), value jsonb, updated_by, updated_at. Typed by one Zod schema; audited on change |
| `holidays` | date (pk), name, status (fixed, provisional, estimated, state) |
| `signatories` | id, name, designation, signatory_role (chairman_ceo, commissioner, secretary, other), active, confirmed |
| `lgas` | name (pk), in_ogun |
| `fee_schedule` | category (A–K), version, effective_from, registration_fee, late_initial, late_daily, late_cap (kobo), description, late_tier |
| `activities` | code (pk), name, cat_10mw_plus, cat_1_to_10mw, cat_below_1mw, capacity_based |
| `forms` | form (pk, REG-01A…K), category, title, order_para |
| `form_documents` | form, key, no, document, required_when (condition key, nullable); pk (form, key) |
| `document_conditions` | key (pk), question |
| `eval_checks` | id (pk, '1.1'…'9.7'), stage, text, rule_text, kind (auto, manual), applicability (always, ms, lic, unlic, docs, nonco, waiver, new), post_approval |
| `list_items` | list_key, value, sort, active; the drop-downs: LGAs, registrant types, licence statuses, submission channels (By hand, Email, Online portal: locked), payment channels and purposes, fuels, refusal grounds |

Divisions, units, correspondence types, outgoing document types, file classes and the registry lists were dropped in Phase 9.

### 3.3 Numbering, audit, jobs

| Table | Key columns |
| --- | --- |
| `counters` | series (ACK, PAY, OUN, DEF, REG), year, scope (''), last_value; pk (series, year, scope) |
| `audit_log` | id bigserial, at, user_id, user_name, action, module, entity_type, entity_id, reference, detail, data jsonb, prev_hash, hash |
| `daily_review_runs` | lagos_date (pk), started_at, finished_at, trigger (cron, manual), user_id, summary jsonb |
| `notifications` | id, user_id, kind, title, body, reference, href, actor_name, created_at, read_at (Phase 8b) |
| `form_drafts` | id, user_id, path, data jsonb, saved_at; unique (user_id, path) (Phase 8c) |

`email_messages` and `import_runs` were dropped in Phase 9.

### 3.4 Registry

Not applicable since Phase 9: `front_desk_items`, `inward_items`, `outward_items`, `files` and `file_movements` were dropped (migration 0012). Submissions and own-use notifications hold their own ACK and receipt facts.

### 3.5 Registration

| Table | Key columns |
| --- | --- |
| `submissions` | id, ack_no (unique), status (nullable = unsaved row from before Phase 9), filing_type, form_filed, linked_submission_id, linked_registration_no, registered_name, trading_name, date_submitted, received_at, submission_channel, deemed_receipt_date (locked once set), registrant_type, cac_no, tin, registered_address, principal_lga, other_lgas, towns_estates, primary_activity_code, installed_capacity_mw numeric, customers, licence_status, compliance_officer, phone, email, operating_on_effective_date, planned_start_date, approved_waiver_kobo, category_override, override_reason, 8 condition columns (nullable boolean; holds_any_licence derived), form_sections_not_complete, capacity_in_sections_mw, confirmed_category, category_confirmed_reason, released_on, date_submission_complete, deficiency_notice_date (the date the outstanding notice was sent), show_cause_date (the date the show-cause letter was sent), certificate_issue_date, certificate_sent_on, registration_no (unique), certificate_needs_reissue, remarks, created_by, saved_at, priced_category, priced_fee_kobo, priced_late_initial_kobo, priced_late_daily_kobo, priced_late_cap_kobo, priced_deadline, priced_effective_date, priced_fee_version, is_example |
| `submission_other_activities` | submission_id, position, activity_code |
| `submission_licences` | submission_id, position, licence_no, expiry_date |
| `deficiency_notices` | id, submission_id, def_no (unique), issued_on, sent_on, response_due (sent_on + 14; empty until sent), response_received_on, documents_outstanding, balance_kobo, checks_failed, issued_by |
| `evaluations` | submission_id (pk), evaluating_officer_id, reviewing_supervisor_id, approving_officer_id, started_on, flag_override_reason, final_decision, reasons, review_date, approval_date, remarks |
| `evaluation_answers` | submission_id, check_id, value (Y, N, NA), answered_by, answered_at; manual checks only |
| `document_checklist` | id, owner_type (submission, own_use), owner_id, form, key, value (Y, N, NA, null), remarks, updated_by, updated_at; unique (owner_type, owner_id, key) |
| `payments` | id, pay_no (unique), date_received, owner_type, owner_id, reference (ACK or OUN, denormalised), purpose, channel, amount_kobo (> 0), rrr, recorded_by, recorded_at, finance_status (pending, confirmed, rejected), verified_with_bank, decided_by, decided_at, finance_remarks, reversed, reversed_by, reversed_at, reversal_reason, is_example |
| `own_use_notifications` | id, ack_no (unique), oun_no (unique, null until saved), name, date_filed, received_at, submission_channel, deemed_receipt_date (locked once set), cac_no, site_address, lga, nature_of_business, grid_connected, distribution_licensee, contact_person, phone, email, flag_override_reason, remarks, created_by, priced_fee_kobo, priced_threshold_kw, registration_no (unique), certificate_issue_date, registered_by, is_example |
| `own_use_units` | notification_id, position, make_model, kw numeric, fuel, avg_mwh |

Database-level guards (hand-written migrations): payments cannot be updated except the Finance decision and reversal columns, and only from Pending / not reversed; numbers (`ack_no`, `pay_no`, `oun_no`, `registration_no`, `def_no`) and the deemed receipt date cannot change once set; a deficiency notice's sent date, response due and response date are locked once set; nothing in the registers can be deleted by the app role.

## 4. Numbering service **[G12]**

```ts
issueNumber(tx, series, { year, scope }) → string
  INSERT INTO counters (series, year, scope, last_value) VALUES ($1,$2,$3,0)
    ON CONFLICT DO NOTHING;
  UPDATE counters SET last_value = last_value + 1
    WHERE series=$1 AND year=$2 AND scope=$3
    RETURNING last_value;          -- row lock held until the transaction ends
  format(series, year, scope, last_value)
```

- Always called with the transaction that saves the record, so a failed save releases nothing, and a committed number is never reissued.
- 20 parallel saves → 20 consecutive numbers (acceptance test runs 20 concurrent transactions against real Postgres).
- One ACK counter for Register and Own-Use entries, in the year of the deemed receipt date; the prefix is the `ackPrefix` setting (Q25).
- A cancelled, refused or lapsed record keeps its number.

## 5. Audit log

- Written by `audit(tx, {...})` inside each service transaction.
- `prev_hash`/`hash` (SHA-256 of the previous hash + row content) make tampering detectable; an admin "Verify audit chain" check runs in the daily review.
- A trigger rejects `UPDATE`, `DELETE` and `TRUNCATE` on `audit_log`; the app's database role also lacks those privileges.
- Before/after values stored in `data` give each record's history page.

## 6. Auth and roles

- Accounts are created by an admin (name, email, roles). The user gets a one-time set-password link by email (console transport in development) or a temporary password shown once to the admin.
- Sessions: database rows, 12-hour limit, signed out after `idleMinutes` without activity (default 4; Phase 8c, §11f), revocable by admin. Sign-in, sign-out and failed attempts audited.
- `requireUser()` on every page and action; `authorize()` checks roles and record rules and returns every reason. The UI uses the same function to hide buttons, but the server is the gate. Route handlers (PDFs, exports, cron) apply the same checks; cron uses `CRON_SECRET` only.
- Seed: only the first active admin (email from an environment variable, never hard-coded). The workbook's six seeded people were Registry staff and are no longer seeded (Phase 9); development and preview databases mark them deleted. No names in code **[G2, G6]**.
- Deleting staff (added 10 Nov 2026; migration 0010): an admin can delete an account from its page. The person leaves the staff list and every officer list, is signed out everywhere and loses their password, and their email is freed for a new account. The row stays, marked `removed_at`, because records keep the name of who did the work and the workbook seed would otherwise re-create seeded people on the next deploy. Refused for your own account, for the last active admin, and while the person is an assigned officer on an open evaluation (the reasons name each ACK). Audited as "User deleted". Not reversible: create a new account instead.
- Password fields have a show/hide button; shown or hidden, they are never kept by the idle sign-out (8c).
- Preview deployments are behind Vercel Deployment Protection in addition to app sign-in.

## 7. Screens

Sidebar (dark by default, collapsible; light mode available): one entry per module; entries hidden when the user has no role for them. Top bar: notification bell, theme toggle, sign out. Admin footer shows the deployed commit (`VERCEL_GIT_COMMIT_SHA`) **[G10]**. Effective Date placeholder banner for admins **[G1]**.

| Module | Screens |
| --- | --- |
| Dashboard | Registration figures by category, status, activity, LGA, month; money; work queues (my evaluations, awaiting payment, Finance Desk, ready for decision, overdue deficiency responses, deficiency notices to send, certificates to send) |
| Register | Register list (filters: status, category, filing type, SLA, flags, payment status); new submission form (date, time and channel received); submission page with tabs: Summary (receipt, deemed receipt, category, fees, deadlines, next action, flags), Details, Documents, Payments, Evaluation (decisions; letters sent), History |
| Payments and Finance | Payments ledger; record payment; Finance Desk (pending, oldest first) with confirm / reject; reverse |
| Documents | Per-submission checklist (also a tab); cross-submission outstanding-documents view |
| Evaluation | EVAL-01 form per submission: officers, checks by stage, counts, recommended outcome, approval blockers, decision buttons; my evaluations |
| Own-use | Own-use list; notification form (date, time and channel received; generator units); notification page; register with certificate (when enabled) |
| Reports | The four registration documents as PDFs (Phase 10): what each holds; printing is from each submission's Summary and Evaluation tabs |
| Audit log | Filterable, read-only; per-record history links |
| Admin | Settings (grouped, with notes and sources); fee table; activity map; forms, documents and checks (read-only); lists; holidays (with status); users and roles; signatories; daily review; export registers (CSV / .xlsx); go-live checks; audit chain check |

The front desk, registry intake, inward, routing, outward, files and pending-actions screens, the registry PDFs and the import screen were removed in Phase 9. Every date shown is Lagos time.

## 8. Project layout

As built in Phase 1, `app/` lives at `src/app/`, sign-in is `src/app/sign-in`, the first-sign-in password page is `src/app/account/password`, and the seed is `seed/seed.ts` with data in `seed/data/`.

```
src/app/
  sign-in, account/password
  (app)/layout.tsx              sidebar shell
  (app)/dashboard, register, payments, documents, evaluation, own-use
  (app)/reports, audit, admin/...
  api/cron/daily-review, api/export/[register], api/pulse, api/notifications, api/activity, api/drafts
src/
  domain/          pure rules + tests (registration/*, deemed.ts, workdays.ts, dates.ts, validators.ts, money.ts, numbering.ts, roles.ts, settings.ts)
  server/
    db/            schema/*.ts, client.ts, migrations/
    services/      one file per use case group (submissions/, payments, ownuse, receipt, notifications, idle, drafts, …)
    auth/          better-auth config, session.ts, actor.ts
    pdf/           the four documents (Phase 10), common.tsx, respond.ts, fonts/, assets/
    numbering.ts, audit.ts, time.ts
  components/      ui, shell, forms
  lib/             browser helpers (pulse, drafts-client)
seed/              seed.ts, reference.ts, data/
scripts/           migrate.ts, export-workbook.ts, workbook/
tests/integration  Postgres
```

## 9. Environments and deployment

- **Local**: Postgres in Docker (or a Neon dev branch), `.env.local`, `APP_TODAY` allowed.
- **Preview**: a Neon branch per preview via the Vercel–Neon integration, migrated and seeded with reference data; Deployment Protection on.
- **Production**: migrations as a build step; reference data seed (idempotent); never EXAMPLE rows (guard checks `VERCEL_ENV`); cron enabled; region pinned; custom subdomain of ogserc.org.ng (DNS records prepared for whoever manages the domain).
- **Environment variables**: `DATABASE_URL` (pooled), `DATABASE_URL_UNPOOLED`, `AUTH_SECRET`, `BETTER_AUTH_URL`, `CRON_SECRET`, `BOOTSTRAP_ADMIN_NAME`, `BOOTSTRAP_ADMIN_EMAIL`, `APP_TODAY` (development and preview tests only). `BLOB_STORE_ID` (OIDC) or `BLOB_READ_WRITE_TOKEN`: the private Blob store for uploaded files, §11j. `EMAIL_PROVIDER`, `EMAIL_FROM` and `RESEND_API_KEY` are no longer used (Phase 9).
- **Backups**: Neon point-in-time restore; admin "Export registers" (CSV and .xlsx).

## 10. Testing and acceptance

| Acceptance check (brief) | Test |
| --- | --- |
| One Effective Date moves every deadline (as updated for Q6) | Domain + service test: change setting, assert global deadline, own-use flag, unpriced record deadline, PRICING_OUT_OF_DATE on saved ones; then "Recalculate all open submissions" moves them and writes one audit entry each with the reason |
| 20 parallel saves → 20 consecutive ACKs | Integration: 20 concurrent transactions on real Postgres |
| Phone 08021846578 kept; 8021846578 rejected clearly | Validator unit test + form round-trip |
| Email 17:30 Fri 18 Dec 2026 → Mon 21 Dec | `deemed.ts` test |
| Email 18:00 Thu 24 Dec 2026 → Tue 29 Dec | `deemed.ts` test |
| Hand delivery 16:00 Fri 18 Dec 2026 → same day | `deemed.ts` test |
| Submissions: email 17:30 Friday → Monday, by hand keeps its day; ACK year from the deemed date; receipt fixed once saved | `tests/integration/registration.test.ts` |
| Deficiency period from the sent date; Mark complete asks for the response date | `tests/integration/registration.test.ts` |
| Category D, 100 days late → ₦10,000,000 (G14) | `fees.ts` test |
| Approval refused while Secretary to the Commission empty | Service test: reason listed |
| Finance 403 confirming own payment, incl. direct API | Service test + Playwright direct POST |
| Daily review twice on one Lagos date runs once | Integration: two concurrent triggers |
| Production has no EXAMPLE records | Seed guard test |
| Worked examples A–K | `SPEC.md` §30 tables as table-driven tests |

CI: typecheck, lint, unit, integration (Postgres service), e2e against a built app; required on pull requests.

## 11. As built in Phase 2

- Reference data (fee table, activities, forms, 124 form documents, 63 checks, lists, units, divisions, correspondence types, signatories) is extracted straight from the workbook into `seed/data/reference.json` and seeded idempotently.
- Submissions store activity **codes** (SDC, GEN …), not names. Other activities and licences are child rows with no fixed limit.
- `src/domain/registration/assess.ts` computes every calculated column of the Register and EVAL-01 for one submission; `assessMany` does the same for lists with a fixed number of queries. A test checks both agree.
- Every evaluation action behind the Finance gate audits a blocked attempt in its own transaction, so it survives the refusal.
- Database guards (migration 0003): register rows cannot be deleted; ACK, OUN, PAY, DEF and REG numbers cannot change once issued; a payment's facts cannot change after recording; Finance decisions and reversals are final.
- `all(db, thunks)` runs independent queries in parallel on the pool but one at a time inside a transaction (one connection).
- Not built yet (Q14): the acknowledgement letter, deficiency notice, EVAL-01 and CERT-01 documents.

## 11a. As built in Phase 3 (removed in Phase 9, kept as history)

- Tables (migration 0004): `front_desk_items`, `outward_items`, `files`, `file_movements`; `users.unit_id` for unit officers; foreign keys from inward items to their front-desk item (unique, so an FD item is registered once), file and "in response to" outward item.
- Guards (migration 0005): registry rows cannot be deleted; FD, OUT and file reference numbers cannot change once issued; an FD item's link to its inward item and a file movement's facts (out time, holder, unit, returned time) are locked once set.
- `src/domain/registry.ts` holds every Registry calculation (response due, status, working days, flags, Register entry state, outward status and flags, file movement status, "currently with", email recipients). The services in `src/server/services/registry/` (front desk, inward, intake, outward, files, load) call it; nothing derived is stored.
- Registry Intake runs in one transaction: ACK (or the pulled item's ACK), inward item, front-desk link, then the Register or Own-Use row. The Register save runs in a savepoint: when it cannot be saved yet, the row stays "started" with the reasons shown, and the intake still succeeds. Started rows are completed on the submission or own-use page, keeping their ACK; the OUN is issued when the own-use row is saved.
- Two inward flags cannot occur in the app because the save refuses the cause: "our ref not found in Outward" (the OUT number must exist) and "file ref not in File Index" (routing and outward items must quote a file that exists). The Schedule 2 flag follows the Q16 default: it compares the count entered with the documents on the Schedule 2 list of the form filed, once the Register or Own-Use entry gives the form; no flag before that.
- Emails ([G9]): the adapter and sending arrive in Phase 4. The "no address" rule is live: when the unit and its division have no email, New Inward, Registry Intake and routing warn and the item's history records "Not emailed: no address". With `ackEmailMode = Off` nothing is checked.
- Confirm receipt and close are open to a unit officer only for items routed to their own unit (Q17 default); the Registry can close any item. Forwarding before routing asks for confirmation.
- File references: generated per class (`OGSERC/{code}/{nnn}`), never yearly (Q5 default); a typed reference must be unique, and the generator skips any number already typed in.
- Not built yet (Phase 4): acknowledgement slip, Daily Register and Pending actions PDFs; sending emails; the daily review.

## 11b. As built in Phase 4 (all but the daily review removed in Phase 9)

- Tables (migration 0006): `daily_review_runs` (one row per Lagos date) and `email_messages` (every acknowledgement and routing email: preview, queued, sent, failed, discarded).
- PDFs: `@react-pdf/renderer` in Node route handlers, rendered on request: `/api/pdf/slip/[id]` and `/api/pdf/daily-register?date=` (Registry officer, admin), `/api/pdf/pending?unit=` (anyone signed in; unit officers default to their unit). Built-in Helvetica has no naira sign, so PDFs print "NGN".
- Email adapter (`src/server/email/transport.ts`): `console`, `resend` (HTTP API, no SDK) and `memory` (tests), chosen by `EMAIL_PROVIDER`. Emails are queued in the save's transaction and delivered after commit; the slip PDF is attached and kept in Vercel Blob (private) when `BLOB_READ_WRITE_TOKEN` is set. A failed send is recorded on the message and in the item history and never undoes the save. `ackEmailMode`: Send (deliver at once), Preview (officer reviews on the item page, then Send now / Discard), Off.
- Routing emails go to the routed unit and division unless every address was already emailed for the item. Resend asks to confirm when the acknowledgement was emailed before.
- Daily review (`src/server/services/daily-review.ts`): one transaction that first claims the date's row in `daily_review_runs` (a second trigger waits on it, then finds it taken and does nothing). Releases cleared submissions, makes past-determination new registrations provisional, lists overdue deficiency responses (never lapses), counts SLA red/amber, unpaid and reminders. "Registered without a number" is reported, not repaired: approval always issues the number in the app.
- Cron: `vercel.json` `0 6 * * *` → `/api/cron/daily-review`, Bearer `CRON_SECRET` checked in constant time. Admin › Daily review has "Run now" and the run history.

## 11c. As built in Phase 5

- Dashboard (`src/server/services/dashboard.ts`): headline tiles, work queues for the signed-in user (my evaluations, items for my unit, awaiting routing, awaiting payment with reminder, Finance Desk, ready for decision, overdue deficiency responses), Registry counters, Registration money, status, service levels, monthly submissions (12 months from the Effective Date month), by category with money, by activity and by LGA. Charts are single-series bars in the accent colour with values as text and hover titles (no chart library).
- Admin › Reference data: fee table (audited; sets "Fees revised on"; saved submissions keep frozen pricing and are flagged), activity map, divisions and units with email addresses (validated; units that cannot be emailed are listed), correspondence types (registration filing types cannot be switched off and keep their filing mapping), and 18 drop-down lists (add and switch off; never rename; values the rules rely on are locked; file class codes unique and fixed). Forms, Schedule 2 documents, conditions and EVAL-01 checks are shown read-only.
- Admin › Export registers: Register, payments, own-use, inward, outward, front desk, files, movements and the audit log as .xlsx (exceljs, text columns kept as text) or CSV (UTF-8 BOM, formula-injection guard). Admin only; each export is audited.
- Not built: a "versioned" fee table with history rows. The audit log keeps every old → new value and the saved pricing snapshots keep what each submission was charged, which covers the need; say if separate fee versions are wanted.

## 11d. As built in Phase 6 (import and EXAMPLE rows removed in Phase 9)

- Workbook import (`src/server/services/import.ts`): reads the .xlsm with exceljs, finds each sheet's header row and maps columns by header text, then imports in one transaction (files → front desk → inward → outward → "in response to" links → movements). Numbers keep the workbook's value and the counters move past them. Re-running is safe: a record already there is counted; a number the app already gave a different item is reported as an error and left alone. Phones that lost their leading zero are restored and listed; names that are not user accounts are kept as written and listed. Registration sheets are checked and any rows listed for entry through the app (they are empty today). Dry run by default; every run is kept in `import_runs`.
- Admin › Import (upload, 4 MB limit) and `pnpm import:workbook <file> [--commit]` run the same import.
- EXAMPLE rows for development and preview are the workbook's own EXAMPLE rows, loaded by the same importer in "examples" mode by the seed, flagged `is_example`; refused in production [G4].
- Admin › Go-live checks: live readiness (EXAMPLE rows, records present, import done, Effective Date, signatories, holidays, roles, seeded staff, unit emails, email provider, Blob, cron secret, daily review, public address, audit chain).
- `docs/GO-LIVE.md` holds the platform steps; `docs/ACCEPTANCE.md` maps each acceptance check to its test.

## 11e. As built in Phase 7 (optional offline workbook)

- `pnpm export:workbook [--with-examples] [--out <folder>]` writes `OGSERC_Registry_and_Evaluation_<commit>.xlsm` (or `..._TRAINING.xlsm`) into `exports/` (git-ignored), from the reference workbook in `docs/source` and the database in `DATABASE_URL`. Run it against production for the real staff, signatories and settings. It refuses to build from uncommitted changes.
- The workbook is patched, not regenerated: sheets, formulas, buttons and VBA stay as the Registry knows them. Cells are rewritten in the sheet XML (`scripts/workbook/xlsx.ts`); everything else is copied byte for byte.
- Gap fixes: G1 Registry Settings reads the one Effective Date and the deadline with the extension; G2 officer lists hold names from the accounts with each role; G3 one signatory list feeds the certificate signatories (no Secretary to the Commission → approvals blocked, as in the app; Settings B30 relabelled); G4 registers empty (EXAMPLE rows, the real Verge Power row and the test audit entry removed; cached formula results cleared), or a TRAINING copy that keeps the EXAMPLE rows; G5 every phone, CAC, TIN and reference column and form input formatted as Text; G10 commit and build time stamped; G14 Late Charge = `MIN(initial + daily × days, cap)`, checked against the app for category D, 100 days late (₦10,000,000).
- G11: the VBA is edited without Excel (`scripts/workbook/vba.ts`, MS-CFB + MS-OVBA): the partner-workbook procedures are deleted, and the two paths that did real work in the combined workbook become direct calls (`RX_LogInward` → `RegistryDesk.RX_LogFiling`; `RX_NextAck` reads the Register, Own-Use and Inward Register here). The compiled-code caches are reset, so Excel recompiles the macros from the edited source on open. Every edit asserts a single match.
- Also from the app: settings and policies, Registry service targets, holidays, the fee table, unit and division emails.
- Checks: `scripts/workbook/build.test.ts` (no Excel needed; runs in CI) and `scripts/workbook/verify-excel.ps1`, which opens the export in desktop Excel, checks every gap fix and runs a real Registry Intake save through the macros in test mode. Both pass for the clean and the TRAINING copy (6 Nov 2026).

## 11f. Phase 8 plan: live updates, notifications, idle sign-out (agreed 9 Nov 2026)

Requested by Kamiye after go-live. Built in three stages, each stopped for testing.

**8a. Live updates.** Vercel functions cannot hold open sockets, so each visible tab polls `GET /api/pulse` every 5 seconds (paused while the tab is hidden, immediate when it comes back). The pulse returns the audit chain's `seq`: every change in the app writes an audit row, so a new `seq` means something changed. On a change the page re-renders from the server (`router.refresh()`). If the person has typed into a form on the page, nothing is redrawn; a "New changes · Refresh" button appears instead. Polling never counts as activity for 8c. A push service (Pusher, Ably) was considered and not chosen: one more account, keys and plan for a gain of a few seconds.

**8b. Notifications.** A `notifications` table (recipient, title, reference, link, read time), written in the same transaction as the action, so a notification exists exactly when the action committed. Never sent to the person who acted. The pulse also returns the unread count. Header bell: amber with a red count when unread, a short Web Audio chime on arrival (browsers allow sound only after the person has clicked the page once since it loaded), a list with "mark all read", a per-person mute, and optional system pop-ups (Notification API, permission asked once; title and reference only). Recipients:

| Action | Notified |
| --- | --- |
| Front desk item logged | Registry officers |
| Inward saved, registry intake (ACK issued) | Routers |
| Item routed or re-routed; forwarded | Unit officers of that unit |
| Unit closes an item | Registry officers |
| Payment recorded | Finance officers |
| Payment rejected | Whoever recorded it |
| Payment confirmed (released for evaluation) | Assigned evaluator, else supervisors (to assign) |
| Officers assigned | Each newly assigned officer |
| Submission marked complete | Assigned reviewing supervisor and approving officer |
| Deficiency notice issued | Registry officers and the assigned evaluator |
| Approved, refused, lapsed, provisional | Registry officers and the assigned evaluator |

*As built (8b):* table `notifications` and `users.notify_sound` (migration 0008). `notify(tx, actor, …)` in `src/server/services/notifications.ts` resolves roles, a unit's officers and named people to active, confirmed accounts, minus the actor. Wired into front desk, New Inward, Registry Intake (not for a pulled item: its routers were told at New Inward), routing, forwarding, a unit closing, payment recorded and rejected, `tryRelease` (so Finance confirmation and the daily review both announce a release), officers assigned (only newly assigned people), marked complete, deficiency notice, approve, changes applied, lapse, refuse and the daily review's provisional registrations. Cancel is not announced (not in the table). The pulse returns the unread count and newest unread; `/api/notifications` lists the latest 30; marking read and the sound switch are server actions that only touch the signed-in person's own rows. Hidden tabs poll every 30 s so pop-ups still arrive while the app is minimised; with several tabs open only one chimes and pops up. Tests: `tests/integration/notifications.test.ts`.

**8c. Idle sign-out and resume.** After `idleMinutes` (admin setting, default 4) with no mouse, keyboard, touch or scroll, every tab signs out; a 30-second warning comes first. Enforced on the server as well: sessions carry `last_activity_at`, refreshed only by real activity (a throttled activity ping from the browser), never by the pulse; a session idle longer than the limit is refused and revoked. Before sign-out, the page's form fields are saved to a `form_drafts` table against the person (not the browser, so nothing is left on a shared PC). After the same person signs in again they return to the same page with the fields refilled. Drafts are deleted once restored or after 24 hours. Password fields and file inputs are never saved. Forms with added rows (licences, other activities) are restored row by row. This replaces the 12-hour idle rule in §6; the 12-hour absolute session limit stays.

*As built (8c):* setting `idleMinutes` (Admin › Settings › Security, 1 to 240, default 4). Migration 0009 adds `sessions.last_activity_at` and `form_drafts` (unique per person and page). `src/components/shell/session-guard.tsx` (in the app layout and on the password page) shares the last activity time across tabs through `localStorage`, pings `POST /api/activity` at most every 20 s, warns 30 s before the limit and saves the page's typed-in forms (`PUT /api/drafts`), then calls `idleSignOutAction` (audited "Signed out: inactive") and loads `/sign-in?reason=idle&next=<page>`. A hidden tab saves its typing when it is hidden (its timers are slowed) and drops that copy when shown again while still signed in. The server: `getCurrentActor` runs `checkIdle` on every page, action and route handler and ends a session idle longer than the limit plus 60 s of grace (so the browser always acts first), auditing it once; only the activity ping moves the clock, never polling or page loads. Sign-in follows `next` only to an in-app path (`isDraftPath`). After sign-in, opening the page refills it (`src/lib/drafts-client.ts`: native setters plus input/change events, so controlled React fields work; several passes for fields revealed by earlier choices; `useDraftRows` lets the Register and Own-Use forms add rows first), deletes the draft and says so. Drafts older than 24 h are ignored and cleared. Tests: `src/lib/drafts-client.test.ts` (happy-dom), `src/server/services/drafts.test.ts`, `tests/integration/idle.test.ts`.

## 11g. As built in Phase 9 (the Registry removed, 10 Nov 2026)

- **Removed**: the front desk, registry intake, inward, routing, outward, files and pending-actions modules and their sidebar entries; the slip, Daily Register and pending-actions PDFs; the email adapter, Blob storage and the workbook import; the Front desk officer, Registry officer, Router and Unit officer roles; the FD, OUT and file-reference series; the registry settings (service targets, acknowledgement email); units, divisions, correspondence types and the registry lists; the six seeded registry people.
- **Migrations**: 0011 adds the receipt facts to submissions and own-use notifications (`received_at`, `submission_channel`, `deemed_receipt_date`), `certificate_sent_on`, and the deficiency notice's `sent_on` and `response_received_on`, filled from each record's inward item (existing notices count as sent on their issue date). 0012 recreates the guards without the inward link and locks the deemed receipt date, drops the links, the registry tables, `email_messages`, `import_runs`, units, divisions, correspondence types and `users.unit_id`, maps Registry officers to Registration officers (the database's role check changes with it), removes the other registry roles, the registry settings, lists and counters, and renames `registryAddress` to `letterAddress`. Checked against a database filled by the pre-Phase-9 code.
- **Receipt** (`src/server/services/receipt.ts`): `checkReceipt` (date, time HH:MM and channel required, not in the future), `deemedFor` (para 10(3) with the closing time and holidays) and `issueAck` (the year of the deemed date). The Register and Own-use forms share `ReceiptFields`; once saved the receipt is shown read-only and the server ignores any change to it.
- **ACK prefix**: the `ackPrefix` setting (default `OGSERC/ACK`), read by the numbering service for each ACK (Q25).
- **Letters**: `recordDeficiencySent` (starts the response period), `recordCertificateSent` (Registration officer, permission `letters:record-sent`), and "Show-cause letter sent on". `issueDeficiency` no longer starts the clock; `markComplete` asks for the response date when a notice is outstanding, before the completeness check. The evaluation tab has a "Letters sent" card; the dashboard has "Deficiency notices to send" and "Certificates to send" queues; notifications for deficiency notices and decisions go to the Registration officers.
- **Seed**: no workbook people; outside production `removeRegistryPeople` marks the six registry people deleted and switches off their unconfirmed signatory rows (names from `seed/data/removed-registry-people.json`). Only Jide Onakoya is seeded as a signatory.
- **Workbook export**: left as it was (Q27); its Registry officer list takes the Registration officers, its router and front-desk lists are empty, and its Registry service targets, acknowledgement-email cells and unit emails keep the workbook's own values.
- **Not changed**: the dashboard never had a "first month" setting (its months start at the Effective Date month); the 17:00 closing time and holidays stay, for deemed receipt.

## 11h. Admin data tools (10 Nov 2026)

- **Admin › Data management** (`src/server/services/data-admin.ts`, permission `data:clear`, admin only). "Clear data" is a checklist: entries (Register entries with their payments, checklists, evaluations and deficiency notices; own-use notifications with their units, payments and checklists; notifications; saved drafts; daily review history) and setup (settings, fee table and activity map, lists, holidays, signatories) back to the workbook's defaults. Entries are ticked by default; ticking everything is a factory reset, audited as "Factory reset". The admin's password is checked. One transaction, all or nothing. Staff, roles and the audit log are always kept. Every series nothing holds any more restarts at 1.
- **Delete one entry**: a Register entry (refused while an update or annual confirmation links to it; the reasons name them) or an own-use notification, confirmed by typing its ACK, with everything recorded against it; a payment that is pending, rejected or reversed (a confirmed one must be reversed first). Their numbers are not reused. Audited ("Submission deleted", "Own-use notification deleted", "Payment deleted").
- **Database** (migration 0013): `reject_delete()` and `counters_no_delete()` stand aside only when the transaction has set `ogserc.allow_delete` to 'on' (`set_config(..., true)`), which only this service does. Ordinary deletes are still refused; the audit log's guards are unchanged.
- Tests: `tests/integration/data-admin.test.ts`. The end-to-end walk-through for staff is `docs/END-TO-END.md`.

## 11i. As built in Phase 10 (13 Nov 2026)

- **Documents** (`src/server/pdf/`): `acknowledgement-letter.tsx`, `deficiency-notice.tsx`, `eval-01.tsx`, `certificate.tsx`, laid out on `docs/templates/`. `common.tsx` holds the letterhead (full on page 1, short after), footer, watermark and tables. DejaVu Sans and Serif are embedded (`fonts/`, with their licence) for the ₦ sign; the logo is `assets/ogserc-wordmark.png`. `next.config.ts` traces both into the route's bundle (`outputFileTracingIncludes`).
- **react-pdf quirks** (4.9 with React 19.3): a `render` prop draws nothing on an element placed with `bottom`, so the footer is placed from the top of the A4 page; a `render` prop that returns differently shaped trees per page mixes up their nodes, so the letterhead is one tree whose sizes vary by page.
- **Data** (`src/server/services/letters.ts`): one loader per document gathers plain data from `loadSubmission`; `deficiencyContents()` is what `issueDeficiency` freezes into the notice.
- **Route**: `GET /api/pdf/{acknowledgement|deficiency|eval-01|certificate}/{id}` (`?download=1`; `?notice={id}` for an earlier notice), permission `reports:print` (now Registration, evaluator, supervisor, approver, admin), Node runtime, audited as "{Document} printed". 409 when the document does not exist yet (no certificate before approval), 404 for a missing notice.
- **Schema** (migration 0014): `submissions.certificate_serial` (unique; issued on approval from the `CERT` series, which never resets and is kept in `counters` under year 0; earlier registrations backfilled in issue order) and `deficiency_notices.contents` (jsonb). Both are added to the `numbers_locked` triggers. Data management restarts the CERT series once nothing holds a serial.
- **Settings**: `letterEmail` (Receipt and letters), default `registration@ogserc.org.ng` (Q28a).
- **Screens**: a "Documents" card on the Summary and Evaluation tabs of each submission (Open / Download, with Draft and status badges); Reports explains each document.
- **Tests**: `src/server/pdf/pdf.test.ts` renders all four from sample data and checks page counts (set `PDF_SAMPLES_DIR` to write them out for a visual check); `tests/integration/documents.test.ts` covers serials, the frozen notice, drafts, signatories and rendering from real records.
- **Not built**: a reissued certificate keeps its serial and prints the current particulars (the "needs reissue" badge shows on the card); own-use registrations have no certificate (`ownUseCertificate` = N).

## 11j. Filed forms and attachments (Q23 step 1, 14 Nov 2026)

- **What**: staff keep a copy of what the operator filed with each submission: the REG-01 form (PDF or scan) and any supporting documents. Kinds: Filed form, Supporting document, Other, with an optional description. PDF, JPEG, PNG and TIFF up to 50 MB (`src/domain/files.ts`).
- **Storage**: Vercel Blob, private store, under `submissions/{submission id}/{name}-{random}.{ext}` (the path is fixed in the browser before upload; `src/server/blob.ts`). Nothing has a public URL. Connected either through OIDC with `BLOB_STORE_ID` (browser gets a presigned URL: `uploadPresigned` / `handleUploadPresigned` + `issueSignedToken`) or with `BLOB_READ_WRITE_TOKEN` (client token: `upload` / `handleUpload`).
- **Upload**: the browser uploads straight to Blob (`@vercel/blob/client` `upload`, multipart above 8 MB), so files over Vercel's 4.5 MB request limit work. `POST /api/files/upload` hands out the one-file token after checking `documents:update`, that the submission is saved and that the path is in its folder. The browser then calls `attachFileAction`, which checks again, reads the stored file's real size and type, refuses (and deletes) anything else, and writes the row and a "File uploaded" audit entry. No upload-completed webhook, so it works locally and on previews.
- **Open**: `GET /api/files/{file id}` (`?download=1`), permission `registers:read`, streams from Blob with `private, no-store`.
- **Remove**: `documents:update`, reason required. Deletes the stored file; the row stays with who, when and why ("File removed" audit entry), shown under "removed files". Allowed on closed submissions too, as is uploading (forms can be added to registered records).
- **Schema** (migration 0015): `submission_files`; no-delete guard; `numbers_locked` on the upload and removal facts. Admin › Data management deletes the rows and the stored files with the entry or the cleared Register.
- **Screens**: "Filed form and attachments" card at the top of the Documents tab (Filed form on record / No filed form badge). Admin › Go-live: **File storage** check.
- **Tests**: `tests/integration/files.test.ts` (fake store).
- **Not built**: files on own-use notifications; scanning or text extraction; per-category form fields (Q23 step 2, only when a report needs them).

## 11k. Phase 11: payment handover to the Revenue Registry (11a built 15 Nov 2026; 11b proposed)

Finance records and confirms payments here, then keeps every payment in the Revenue Registry, a separate app (a colleague's, also on Vercel). Payments & Finance stays in this app; Finance hands confirmed payments over in numbered batches. The aim: no payment imported twice, none missed, and reversals carried across.

**11a · Handover batches (file export)**
- **Prepare handover** (Payments & Finance; Finance and Admin, new permission `payments:handover`): one transaction takes every confirmed payment not yet in a batch, whenever it was confirmed, plus a reversal line for every payment reversed after it was handed over, and issues a batch number `OGSERC/EXP/{year}/{n}` (new `EXP` series, per year, never reused). Locked against a second Prepare at the same moment. Nothing to hand over: refused with that reason.
- **One batch per line**: a payment line and a reversal line each belong to exactly one batch (`payment_handover_lines`, unique on payment + line type). The lines are frozen at preparation (jsonb), so a batch downloaded again is identical.
- **Excel (.xlsx)**: sheet *Payments* (one line per row) and sheet *Batch* (batch no., prepared at/by, first and last confirmation date, line count, payment total, reversal total, net total, SHA-256 of the lines). CSV of the same lines on request. Text columns stay text.
- **Columns**: Line type (Payment / Reversal), PAY no., Date received, Date confirmed, Amount (NGN; negative on a reversal), Purpose, Revenue code (Q29), Channel, RRR, Payer (registered name), Reference (ACK / OUN), Registration no. or OUN, Filing type, Category, LGA, Recorded by, Confirmed by, Verified with bank, Reversed at, Reversal reason, Batch no.
- **Key**: the PAY number (with the line type) is the permanent key; the Revenue Registry should skip any it already holds, so a repeated import does no harm.
- **Marked imported**: Finance records "Imported into the Revenue Registry" on a batch (date, by whom). The Finance dashboard shows batches prepared but not marked imported, and the count of confirmed payments waiting for a batch.
- **Screens**: Payments & Finance › Handover: waiting count and total, Prepare handover, the list of batches (download .xlsx / .csv, mark imported). Each payment shows its batch number.
- **Rules**: a payment in a batch can still be reversed (it travels as a reversal line) but cannot be deleted in Admin › Data management. Clearing the Register is refused while batches exist, unless they are cleared together (stated on the screen). Every prepare, download and mark-imported is audited.

**As built (11a, 15 Nov 2026)**
- **Contract**: `docs/REVENUE-REGISTRY-CONTRACT.md` is the shared format with the Revenue Registry's developer; `src/domain/handover.ts` is that format as code (columns, Line IDs, checksum). Sample files: `docs/handover-samples/` (`scripts/handover-samples.ts`).
- **Schema** (migration 0016): `handover_batches` (frozen `lines` jsonb, totals, checksum, imported on/by) and `handover_lines` (primary key Line ID `{PAY no}:P|R`; one row per line ever handed over). No-delete guards; `numbers_locked` on every batch fact and on the imported record once set. `EXP` series (4 digits, per Lagos year).
- **Service** (`src/server/services/handover.ts`): `prepareHandover` under a transaction-level advisory lock, so two Prepares at once give one batch; `handoverWaiting`, `listBatches`, `markImported` (once; not in the future, not before preparation), `batchXlsx`, `batchCsv`. Every prepare, download and mark-imported is audited.
- **Route**: `GET /api/handover/OGSERC-EXP-2026-0001` (`?format=csv`), permission `payments:handover` (Finance, Admin).
- **Screens**: Payments & Finance › Handover (waiting counts, Prepare, batches with Excel / CSV and Mark imported); a dashboard queue for Finance and Admin. Revenue codes: Admin › Reference data › Lists › Payment purposes (`list_items.meta`).
- **Data management**: a handed-over payment, or an entry with one, cannot be deleted; "Payment handover batches" is a clear group that goes only together with Register entries and Own-use notifications (refused otherwise, and those two are refused without it while batches exist).
- **Tests**: `tests/integration/handover.test.ts`.

**11b · Direct feed (after 11a, only if the Revenue Registry builds the other side)**
- `GET /api/handover/batches?after={batch no.}` and `GET /api/handover/batches/{no}` (JSON, the same frozen lines and totals), authorised by a shared secret (`HANDOVER_API_KEY`, Bearer), read-only, rate-limited, audited. `POST /api/handover/batches/{no}/imported` lets the Revenue Registry mark a batch imported itself.
- Optionally a daily automatic batch (07:00 daily review), so Finance does nothing but check.
- The column names are agreed with the Revenue Registry's developer (Q30) before 11b is built.

## 11l. Phase 12 plan: staff messaging (agreed 1 Dec 2026)

Requested by Kamiye. Every active staff member can message any other on the app: one-to-one, in small groups, and in a discussion attached to a submission. Built in three stages, each stopped for testing. Decisions (1 Dec 2026): edits allowed for 10 minutes with the original kept; deletion hides, never erases; admins can read every conversation; messages are kept until an admin clears them; all three stages.

**Delivery, on what exists.** No push service (same reason as 8a). The pulse (`GET /api/pulse`) also returns the person's message version and unread message count. Every open tab already polls every 5 s (30 s when hidden); a tab with a conversation open polls `GET /api/messages/{conversation}?after={id}` every 2 s while visible. Typing in the composer is activity for idle sign-out (8c); polling is not.

**Messages stay out of the audit chain.** Every audit row bumps the pulse version, and a new version makes every open page re-render (8a). If messages were audited, every message would refresh every screen in the building. So sending, editing and reading messages write no audit row and have their own version: a per-person `message_seq` (the highest message id in their conversations), compared by the Messages screens only. Admin actions on messages (reading a conversation they are not in, clearing) are audited.

**Schema** (`src/server/db/schema/messages.ts`, one migration per stage)
- `conversations`: id, kind (`direct` | `group` | `submission`), title (groups), `submission_id` (submission kind, unique), created by/at, `last_message_at`. One direct conversation per pair of people (unique on the ordered pair).
- `conversation_members`: conversation, user, joined/left at, `last_read_message_id`, muted. Submission discussions have no fixed members: anyone who can read the submission can read and post; a person becomes a member (for unread counts) when they post, are @mentioned or choose Follow.
- `messages`: id (bigserial, so it orders and pages), conversation, sender, body (plain text, up to 4,000 characters), `reply_to_id`, created at, `edited_at`, `deleted_at` / `deleted_by` / delete reason. No-delete guard (as other records); `message_edits` keeps every earlier text.
- `message_files` (12c): message, Blob path, name, type, size, uploaded at; removal recorded, not erased.

**Rules, on the server**
- Anyone active and confirmed may start a direct chat or a group (2 to 30 people) with any other active staff member. A group's creator, and admins, can rename it and add or remove people; someone removed keeps what was said while they were a member.
- Only the sender may edit, within 10 minutes; the edit is marked "edited" and the earlier text is kept. The sender may delete their own message at any time, and an admin any message (with a reason); deleted messages show "Message deleted" and keep their text and files in the database.
- **Admins can read every conversation** (Admin › Messages: list, search by person, date or text, open any conversation). Opening one they are not a member of is audited ("Conversation read by admin"). Staff are told this on the Messages screen and in the workflow guide.
- Deactivated staff keep their history, marked "(inactive)"; nobody can start a new chat with them.
- Messages are plain text: no HTML; links only to in-app paths and to ACK, PAY, OUN, DEF and REG numbers found in the text (12b).

**12a · Direct and group messages**
- Sidebar **Messages** with an unread badge. Two panes: conversation list (newest first, unread bold, last line) and the open conversation (day separators in Lagos time, sender, time, "edited", reply quotes, "Seen" under your last message in a direct chat). New chat: pick one or more people. Enter sends, Shift+Enter is a new line; an unsent composer is kept in the form draft (8c).
- Arrival: chime, and a system pop-up with the sender and the first line, using the 8b settings and per-person sound switch; never for your own messages or a muted conversation; not while that conversation is open and visible. One tab only chimes (as 8b).
- Load the latest 50, older ones on scroll up.

*As built (12a, 1 Dec 2026):* migration 0020 adds `conversations`, `conversation_members` (primary key conversation + person), `messages` (bigserial id; `rev` from the `message_rev_seq` sequence, taken again on every edit and deletion) and `message_edits`, with no-delete guards on all four and `numbers_locked` on who/where/when and on a deletion. Permissions `messages:use` (every role) and `messages:admin` (admin). Service `src/server/services/messages.ts`; types `src/lib/messages.ts`. Routes: `GET /api/messages` (the person's list), `GET /api/messages/{id}?since={rev}` (changes, polled every 2 s while the conversation is visible) and `?before={id}` (older page); both members only. Server actions in `src/app/(app)/messages/actions.ts`. The pulse carries `msgs` (unread count and the newest unread in a conversation not muted); `UnreadMessagesProvider` (`src/components/shell/unread-messages.tsx`) feeds the sidebar badge, the header Messages button, the chime (a softer two notes than the bell's) and the pop-up, never for the conversation open in front of the person. The chime and pop-up helpers moved to `src/lib/alerts.ts`, shared with the bell; the sound switch is the bell's. Screens: Messages (`/messages`, `/messages/{id}`: list and conversation side by side, separate screens on a phone), Admin › Messages (all staff) (`/admin/messages` with filters by person, words and dates; `/admin/messages/{id}` read-only transcript with deleted text, reasons and earlier versions, Delete with a reason, and group changes). An admin opening `/messages/{id}` of a conversation they are not in is sent to the admin view. The composer form carries `data-live-ignore`, so typing in it does not hold back page refreshes. Someone re-added to a group sees its whole history again. Admin › Data management has a "Messages" group (not ticked by default; part of a factory reset). Tests: `tests/integration/messages.test.ts`, and the factory reset and keep-until-cleared cases in `tests/integration/data-admin.test.ts`.

**12b · Submission discussions and @mentions**
- A **Discussion** tab on each Register entry and own-use notification, visible to anyone who may read the record; the conversation is created at the first post. Follow / Unfollow.
- **@mentions** (pick from active staff while typing) notify the person through the bell (`notifications`, kind `message:mention`) and make them a member. Mentions work in groups and direct chats too.
- ACK, PAY, OUN, DEF and REG numbers in any message become links to the record, when it exists and the reader may see it.
- The submission's Summary shows the newest discussion message and the count.

*As built (12b, 1 Dec 2026):* migration 0021 gives `conversations` a `subject_type` (`submission` | `own_use`) and `subject_id` (unique together; a check ties them to kind `submission`; locked once set) and `messages` a `mentions` uuid array. A discussion has no fixed members: anyone with `registers:read` reads and posts (every role has it); its member rows are followers. Posting follows; Follow / Unfollow sets or clears `left_at`, and following again starts from the newest message. Followed discussions appear in the Messages list (unread counts, chime and pop-up as for chats) and open on the record; `/messages/{id}` of a discussion redirects there. The Register entry has a **Discussion** tab (count on the tab) and a Discussion card on its Summary (newest message, count, followers); an own-use notification has the Discussion panel at the foot of its page (own-use has no tabs). @mentions: typing "@" in any composer offers people (in a discussion, all active staff; in a group or direct chat, only its people); the server finds "@Full Name" in the text, never trusting the browser, notifies each newly mentioned person through the bell (kind `message:mention`, "Ada Bello mentioned you in the discussion on OGSERC/ACK/…"), and in a discussion makes them a follower with that message unread. An edit notifies only people newly mentioned. Reference numbers: any token shaped like an OGSERC number (`src/lib/message-text.ts`, unit-tested; the ACK prefix is a setting, so only the shape is fixed) is looked up when the message is read, case-insensitively, and only numbers that exist become links (ACK and REG to the record, PAY to its Payments, DEF to its Evaluation, OUN to the own-use notification). Admins read discussions in Admin › Messages without an audit row, since anyone who can open the record can read them. Deleting a Register entry or own-use notification (Admin › Data management) deletes its discussion and the notifications that point to it; clearing the entries does the same. Tests: `tests/integration/discussions.test.ts`, `src/lib/message-text.test.ts`.

**12c · Attachments**
- PDF, JPEG, PNG up to 25 MB, up to 5 per message, uploaded straight to the private Blob store under `messages/{conversation id}/…` (the 11j upload path and checks). Opened through `GET /api/message-files/{id}` after checking the reader may read the conversation.
- Images show as thumbnails, PDFs as a file card.

*As built (12c, 2 Dec 2026):* migration 0022 adds `message_files` (message, conversation, Blob path (unique), name, type, size, position, who and when; no-delete guard and every column locked) and lets a message's text be empty when it carries files. In the composer: a paperclip button, drag and drop, or paste; chosen files show as chips and are uploaded only when Send is pressed, one at a time with progress, straight to the private Blob store under `messages/{conversation id}/` with a token from `POST /api/message-files/upload` (`authorizeMessageUpload`: the person may post there; the path is in the folder; PDF, JPEG, PNG, 25 MB). Sending checks each file again in the store and refuses with every reason (type, size, unfinished upload, more than 5, wrong folder), deleting the uploads it refused. A record's discussion is started (empty) before its first files are uploaded (`openDiscussion`). Files open through `GET /api/message-files/{id}` (inline; `?download=1` saves): people who may read the conversation and saw the message (not after leaving a group, not once deleted), and admins. A deleted message's files stay stored and admins still see and open them in Admin › Messages. Images show as thumbnails (two across when several), PDFs as a card; a message of files alone reads "Sent a file" in the list and pop-up. Attachments are offered only when a Blob store is connected (docs/GO-LIVE.md §2). Clearing Messages in Admin › Data management, deleting a record with its discussion, and clearing the entries erase the stored files after the transaction commits. Tests: `tests/integration/message-files.test.ts`, `src/domain/files.test.ts`.

**Data management**: a new "Messages" group in Admin › Data management (unticked by default; not part of "entries") clears every conversation, message, edit and attachment, including the stored files. A factory reset includes it. Deleting a Register entry or own-use notification deletes its discussion with it.

**Not built**: email or SMS (no email in this app); voice or video; reactions; messaging people outside OGSERC staff.

**Tests**: `tests/integration/messages.test.ts` (membership and access, admin reading audited, edit window, delete keeps text, unread counts, direct-pair uniqueness, no audit row per message, mentions notify, discussion access follows the record), unit tests for the reference linker.

## 11m. Phase 13 plan: emailing documents from the app (agreed 2 Dec 2026)

Requested by Kamiye. Staff email the Commission's documents to the operator's compliance officer, copying whoever should be copied, from the app itself. This reverses "there is no email" (Phase 9): the app sends, it never receives. Decisions (2 Dec 2026): send through **Microsoft 365** (the ogserc.org.ng mailboxes are on it, Q18); emailing a document **sets its sent date** on the entry; **any Registration officer** may send (every send is audited); the standing copies **differ by document**; more documents are added later as needed. Built in two stages, each stopped for testing.

**Why Microsoft 365 (Microsoft Graph), not Resend.** Mail leaves from the Commission's own mailbox (`registration@ogserc.org.ng`) on its own mail servers, so it passes the domain's SPF and DKIM without new DNS records. A copy lands in that mailbox's **Sent Items**, and replies and bounces arrive there as normal mail. Nothing new is bought.

**Microsoft 365 setup (by the tenant admin, once; written up in `docs/GO-LIVE.md` in 13a)**
- In Microsoft Entra, register an app ("OGSERC Registration app"), single tenant, with a client secret. Do **not** grant it Mail.Send for the whole tenant in Entra.
- In Exchange Online, limit it to the sending mailbox: a management scope holding only that mailbox, and the role "Application Mail.Send" given to the app over that scope (RBAC for Applications). The app can then send as that one mailbox and nothing else, and can read no mail.
- Vercel environment variables (Production only): `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_CLIENT_SECRET_EXPIRES` (YYYY-MM-DD; Entra secrets last up to 24 months). The sending mailbox is an admin setting, `emailFrom`, default `registration@ogserc.org.ng` (the address already printed on letters, Q28a). A shared mailbox works and needs no licence.

**Sending, on the server** (`src/server/email/`)
- One adapter, `send({ from, to, cc, subject, text, attachments })`, two transports: `graph` (client-credentials token, cached until it expires; Graph `sendMail` as the mailbox with the PDF inline and `saveToSentItems`) and `log` (writes the email to the server log and to the app's record, sends nothing). *Changed in 13a:* not "create a draft, then send": drafts need Mail.ReadWrite, which would let the app read the whole mailbox. `sendMail` needs only Mail.Send, returns no message id, and takes attachments inline up to 2.8 MB (the Commission's PDFs are far smaller); our own id goes in an `X-OGSERC-Email-Id` header instead. `EMAIL_TRANSPORT` picks it: `graph` in Production, `log` everywhere else unless set, so development and previews never mail an operator. A preview can be pointed at Graph with `EMAIL_REDIRECT_TO` (every email goes to that one address instead, with the real recipients written at the top of the body).
- Every send is recorded *before* the call (`sending`), then marked `sent` or `failed` with Microsoft's error in plain words. The external call is never inside a database transaction. A failed email can be retried from its record. "Sent" means Microsoft 365 accepted it; a later bounce arrives in the mailbox, not in the app (the email record says so).
- The PDF attached is generated at the moment of sending by the same code as the Open and Download buttons (§11i, receipts), and **a copy of exactly what was sent** is kept in the private Blob store under `emails/{submission id}/…` with its SHA-256, so the record shows what the operator received even if the particulars change later. Without a Blob store connected, sending is refused with that reason.

**What can be emailed (13b)**

| Document | When it can be sent | Sent date it sets (only if not already recorded) |
| --- | --- | --- |
| Acknowledgement letter | Once the entry is saved (it has an ACK) | None exists today; the email record shows when it went (Q33) |
| Deficiency notice | Once issued; each notice separately (`?notice=`), the frozen contents | The notice's **sent date** (and so its response due date) and the entry's deficiency notice date, exactly as "Record sent" does today (`recordDeficiencySent`) |
| CERT-01 certificate | After approval, and only when it is not a draft (both signatories confirmed) | `certificate_sent_on`, as "Record sent" does (`recordCertificateSent`) |
| Payment receipt | A confirmed, not reversed payment | None |

EVAL-01 is an internal report and is not offered unless the Commission decides otherwise (Q32). Own-use notifications are not covered yet.

**The sent date.** When Microsoft 365 accepts the email, one transaction records the sent date as **today in Lagos** and the audit entry, through the same service functions as "Record sent", so the response clock and every check stay as they are. If the date was already recorded (sent by hand, or emailed before), the email still goes as a copy and the dialog says the date stays as it is. A failed email sets nothing. "Record sent" stays for documents delivered by hand.

**The send dialog** (an **Email** button beside Open / Download on each document card, and on each confirmed payment's receipt)
- **To**: the entry's compliance officer email, editable; required. **CC**: the standing copies for that document (below), each removable, plus any address typed in. At most 10 addresses in all; each checked with the existing email validator.
- **Subject and message**: from that document's template, filled in (ACK no., registered name, DEF no. and response due date, registration no., PAY no. and amount, officer's name), editable before sending. Plain text; the Commission's signature block at the foot comes from the template.
- Shows the attachment (name and size) and an Open link to check it first. Send asks once to confirm, naming the recipients.

**Admin › Email** (admin only)
- Sending mailbox (`emailFrom`), and a connection check: **Send a test email** to yourself.
- **Per document**: the standing CCs, each either a staff account (the address follows the account, so no names in code) or a fixed address such as a unit mailbox; whether to copy the sending officer too; and the subject and message template, with the placeholders listed beside it. All empty or default until an admin sets them (Q31).
- Admin › Go-live gets an **Email** check: transport is Graph, the secret is set and not within 30 days of `MS_CLIENT_SECRET_EXPIRES`, and the last test email succeeded.

**Rules, on the server**
- New permission `email:send`: Registration officers only. `email:settings`: Admin. Every send is audited ("{Document} emailed" with the recipients; "Email failed" with the reason), shown on the entry's History.
- The entry must be one the sender may read; the document must exist and be sendable at that moment (checked again on the server, not trusted from the dialog).

**Schema** (one migration in 13a, one in 13b if needed)
- `email_messages`: id, submission, document kind (`acknowledgement` | `deficiency` | `certificate` | `receipt` | `test`), document id (notice or payment), from, to[], cc[], subject, body, attachment Blob path, name, size, SHA-256, status (`sending` | `sent` | `failed`), Graph message id, internet message id, error, attempt count, sent by, created at, sent at, the sent date it set (if any). No-delete guard; who, what and to whom locked once sent.
- `email_settings` per document kind: standing CCs (staff ids and fixed addresses), copy sender, subject and body templates.
- Admin › Data management deletes an entry's emails and their stored copies with the entry, and with the cleared Register; a factory reset includes them.

**Screens**: the Email button and dialog; an **Emails** card on the Documents tab of each entry (date and time, document, to, CC, by whom, Sent / Failed with Retry, open the copy sent); an "Emailed on … to …" line on each document card; Admin › Email. Workflow guide and `docs/END-TO-END.md` updated in 13b; CLAUDE.md's "There is no email" rule updated in 13a.

**13a · Adapter and setup**: the adapter and both transports, `email_messages`, Admin › Email (mailbox, test email), the go-live check, `docs/GO-LIVE.md` steps for the tenant admin. Stop: Kamiye's tenant admin does the setup and a test email arrives from `registration@ogserc.org.ng`.

*As built (13a, 2 Dec 2026):* `src/domain/email.ts` (recipients: split, de-duplicate, at most 10 in To and CC, a CC that is also a To dropped; `emailTransport`; `graphConfig`; `redirectAddress`; `secretExpiry`, warning 30 days ahead). `src/server/email/mailer.ts`: `graphMailer` (token from `login.microsoftonline.com/{tenant}/oauth2/v2.0/token`, cached per app until a minute before expiry; `POST /v1.0/users/{mailbox}/sendMail`; Microsoft's errors put in plain words: expired or wrong secret, unknown tenant or app, mailbox the app may not send as, no such mailbox, throttled, refused address, Microsoft down; the raw code and `request-id` kept for IT), `logMailer`, `getMailer`. `EMAIL_REDIRECT_TO` (ignored on production) sends every email to one address with the real recipients at the top. Migration 0023: `email_messages` (as above, plus `reference`, `transport`, `redirected_to`, `request_id`, `error_detail`, `attempts`, `last_attempt_by/at`; checks on kind, status, transport, test ⇔ no entry, sent ⇔ `sent_at`; no-delete guard; `numbers_locked` on every fact of what was sent; a sent email stays sent). Service `src/server/services/email.ts`: `sendEmail` validates, refuses when the mailer is not ready, inserts `sending`, calls Microsoft outside any transaction, then marks `sent` with the caller's `onSent` (13b: the sent date) and the audit entry in one transaction, or `failed` with "Email failed" audited; if the email went but `onSent` failed, it stays sent and the audit says the sent date was not recorded. `sendTestEmail`, `setSendingMailbox` (the `emailFrom` setting, group Email, audited as a setting change), `listEmails`, `emailSetup`. Permissions `email:send` (Registration) and `email:settings` (Admin). Screens: Admin › Email (sidebar, admins): how this deployment sends, the mailbox, app registration and secret expiry, last test; Send a test email to me; change the mailbox; the latest 50 emails. Admin › Go-live: **Email (Microsoft 365)**: blocking if production only logs or the secret has expired; to do until it is set up, the expiry recorded and a test email sent from the current mailbox. Data management: an entry's emails go with it (and with Register entries cleared); test emails stay. docs/GO-LIVE.md §6 (tenant admin steps with the Exchange PowerShell, Vercel variables, secret renewal), `.env.example`, docs/DEPLOY.md. Tests: `src/domain/email.test.ts`, `src/server/email/mailer.test.ts` (fake fetch), `tests/integration/email.test.ts`.

**13b · Emailing the documents**: per-document settings and templates, the send dialog, sent dates, the Emails card, the kept copy, retry, guide updates. Stop for testing.

*As built (13b, 5 Dec 2026; Q31–Q33 decided the same day):* **The sending officer is always copied** (Q31: so the mailbox shows who sent each one); it is not a setting, and the server adds them even if removed from the form. EVAL-01 is never offered (Q32); the acknowledgement letter gets no sent-date field (Q33). Migration 0024: `email_templates` (one row per document once an admin changes it: subject, body, `cc_user_ids`, `cc_addresses`, who and when; no row = the default). `src/domain/email-templates.ts`: default subject and message per document, the placeholders (`{registeredName}`, `{complianceOfficer}` ("Sir/Madam" when none), `{ackNo}`, `{filing}`, `{defNo}`, `{responseDue}`, `{registrationNo}`, `{payNo}`, `{amount}`, `{officerName}`, `{commissionAddress}`, `{commissionEmail}`), which ones each document may use, `fillTemplate` (an empty or unknown one stays visible), `checkTemplate`. Service `src/server/services/email-documents.tsx`: `prepareDocumentEmail` (To = the entry's email; CC = the standing copies, active staff accounts then fixed addresses; the filled-in template; whether it can go and what it does to the sent date), `emailDocument` (Registration only; refused without a Blob store, with a placeholder left, or when the document cannot go: a certificate that is a draft or not Registered, a reversed or draft receipt, a deficiency notice neither sent nor outstanding; renders the PDF, keeps it at `emails/{submission}/{uuid}/{file}` with its SHA-256, then `sendEmail`), `retryDocumentEmail` (the same record and the kept copy, checked against its SHA-256; a failed or cut-off email only; an unsent deficiency notice's copy only on the day it was dated), `getTemplates`, `saveTemplate`, `resetTemplate` (audited "Email template changed"). An outstanding deficiency notice is printed for the email as sent that day (dated, signed, not a draft: `deficiencyData(…, { sendingOn })`). Sent dates go through `applyDeficiencySent` / `applyCertificateSent`, the bodies of "Record sent" split out to run in the transaction that marks the email sent (audited "… sent on … (emailed)"); a date already recorded stays and the email goes as a copy. `resendEmail` in `email.ts`. Email audit entries of a Register entry are now filed under the entry (entity `submission`, `emailId` in the data), so they show on its History. Screens: **Email** on the acknowledgement letter, each deficiency notice (sent, or the outstanding one) and CERT-01 (Registered, both signatories confirmed) cards, with "Emailed … to …" under each; **Email** beside Print receipt on confirmed, not reversed payments (Payments tab of an entry only; own-use receipts are not covered); the send page `/register/{id}/email?doc=…&notice=…|&payment=…` (To, CC, subject, message, the attachment with Open, the sent-date note, who sees it; asks once to confirm, naming the recipients); an **Emails** card on the Documents tab (when, document, to and CC, subject, by whom, status, Open the copy sent via `/api/email/{id}/copy`, Try again); Admin › Email › Documents (standing copies from staff accounts and fixed addresses, subject and message, placeholders, back to the default). Data management: Settings reset also clears the templates. Tests: `src/domain/email-templates.test.ts`, `tests/integration/email-documents.test.ts`.

**Not built**: receiving or reading mail in the app; tracking bounces or read receipts; emailing operators automatically (every email is sent by a person); SMS; EVAL-01 and own-use documents (until asked); Microsoft sign-in (Q18 stays as decided).

**Tests**: unit tests for the template filling and recipient checks; integration tests with the `log` transport and a fake Graph (sent date set once and only on success, an earlier recorded date left alone, failure sets nothing and can be retried, draft certificate refused, only Registration officers may send, audit rows, the kept copy's checksum, data management removes emails with the entry).

## 12. Phase map

| Phase | Delivers |
| --- | --- |
| 1 | Scaffold, Drizzle schema for identity, settings, reference data, counters, audit; migrations; Better Auth; roles and `authorize`; settings screen basics; numbering service; `lagos` and holidays; validators; audit writer; app shell with sidebar and dark mode; CI; first preview on Vercel |
| 2 | Register, pricing, fees, documents, payments and Finance gate, evaluation and decisions, own-use, signatories |
| 3 | Front desk, registry intake, inward, routing, update/forward/close, outward, files, pending actions (removed in Phase 9) |
| 4 | Slip, Daily Register and pending PDFs; email adapter; daily review cron |
| 5 | Combined dashboard; admin screens; exports |
| 6 | Import of the real record with report; full test run; production setup |
| 7 | Optional workbook export |
| 8 | Live updates (8a), notifications (8b), idle sign-out with resume (8c) |
| 9 | Re-scope: the Registry removed; receipt, deemed receipt, ACK and sent dates moved into the Register (§11g) |
| 10 | The four registration PDFs: acknowledgement letter, deficiency notice, EVAL-01 report, CERT-01 certificate (§11i) |
| 11 | Payment handover to the Revenue Registry: numbered batches as Excel (11a, built); a direct feed if the Revenue Registry builds the other side (11b, proposed) (§11k) |
| 12 | Staff messaging: direct and group messages (12a), submission discussions and @mentions (12b), attachments (12c) (§11l) |
| 13 | Emailing documents through Microsoft 365: adapter and setup (13a, built), the acknowledgement letter, deficiency notice, CERT-01 and payment receipt to the compliance officer with standing copies, setting sent dates (13b) (§11m) |

Phases 3, 4 and 6 built registry parts that Phase 9 removed again (§11a, §11b, §11d are kept as history).
