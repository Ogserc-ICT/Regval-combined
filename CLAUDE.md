# OGSERC Registration & Evaluation

Standalone, staff-only web app for the Ogun State Electricity Regulatory Commission (OGSERC): operator registration under Order No. OGSERC/ORD/2026/001, forms REG-01A to REG-01K, payments and the Finance gate, the EVAL-01 evaluation, own-use notifications. One Next.js app with one PostgreSQL database, hosted on Vercel Pro.

It began as a combined app that also held the Registry (front desk, inward and outward correspondence, routing, files, the Daily Register). The Registry was removed on 10 Nov 2026 (Phase 9) and belongs to the separate registry app. The repo keeps its name.

This project shares no code, database, number series or Vercel project with the existing Registration & Evaluation app or the registry app, and must not depend on either. The build brief is `docs/COMBINED_BUILD.md`. Read it before any work.

## Working rules

- Work phase by phase as `docs/COMBINED_BUILD.md` says. After each phase, stop, summarise what changed and what comes next, and wait for "Go to Phase N".
- The workbook in `docs/source/` is the spec and is read-only. Its Guide mentions `docs/SPEC.md`, `src/domain` and `npm run export:workbook` from another repo; those are not available here. This project's own `docs/SPEC.md` is written in Phase 0.
- Where the workbook is unclear or contradicts itself, add the question to `docs/QUESTIONS.md`; don't guess.
- The ACK series is this app's own (prefix `OGSERC/ACK`, an admin setting; Q25). Every number (ACK, PAY, OUN, DEF, REG) is issued inside a database transaction, per year, and never reused.
- Every submission and own-use notification records the date, time and channel received; the deemed receipt date (para 10(3)) is computed on save, then fixed, and sets the ACK year and the days late.
- Enforce roles and separation of duties on the server, not only in the UI.
- Compute every date, deadline and "today" in Africa/Lagos on the server.
- Store phones, CAC numbers, TINs and references as strings.
- Never hard-code staff names. They come from user accounts and admin-editable lists.
- No example data in production. Seed it only in development and preview environments.
- Stack: Next.js (App Router), TypeScript, Tailwind, PostgreSQL. The ORM, migration tool and auth approach are chosen in Phase 0 and recorded in `docs/PLAN.md`.
- Design: a modern, premium dashboard with a sidebar, dark mode by default.
- Nothing may depend on a local disk or desktop Office: generate PDFs on request and store any kept file in Vercel Blob (private; uploaded files on the Documents tab). Email goes only through Microsoft 365 (Microsoft Graph sendMail as the Commission's mailbox, Phase 13, docs/PLAN.md §11m); every send is recorded and audited, and only production sends (elsewhere emails are logged).

## Commands

`pnpm db:up` (local Postgres in Docker) · `pnpm export:workbook` · `pnpm db:migrate` · `pnpm db:seed` · `pnpm dev` · `pnpm typecheck` · `pnpm lint` · `pnpm test:unit` · `pnpm test:integration` · `pnpm build`. Schema changes: edit `src/server/db/schema/*`, then `pnpm db:generate`.

This Next.js version (16.4) differs from older ones; read `node_modules/next/dist/docs/` before using an unfamiliar API (see AGENTS.md).

## Key docs

- `docs/COMBINED_BUILD.md`: build brief, gaps G1 to G14 (G4, G7, G9, G11 not applicable), phases, acceptance checks
- `docs/SPEC.md`: the registration rules (written in Phase 0; registry sections marked not applicable in Phase 9)
- `docs/PLAN.md`: architecture, schema, ORM, auth, screens (written in Phase 0)
- `docs/QUESTIONS.md`: open questions for Kamiye and the Commission (written in Phase 0)
- `docs/REVENUE-REGISTRY-CONTRACT.md`: the payment handover format shared with the Revenue Registry app (change it before the code)
- `docs/GO-LIVE.md`: production checklist; `docs/ACCEPTANCE.md`: acceptance check → test; `docs/END-TO-END.md`: walk-through of the whole app
- `docs/WORKFLOW-AND-ROLES.pdf`: staff guide to the workflow and roles, end to end, with staff messaging and emailing documents (5 Dec 2026); regenerate from `docs/WORKFLOW-AND-ROLES.html` with headless Chrome `--print-to-pdf` when the workflow or settings change

## Status

Update this list as each phase finishes.

- Phase 0, spec and plan: done 5 Nov 2026; Q1, Q3, Q4, Q6 decided and G14 added 6 Nov 2026
- Phase 1, scaffold and foundations: done 6 Nov 2026; deployed on Vercel with a Neon database and signed in successfully
- Phase 2, Registration module: done 6 Nov 2026 (Q9, Q15 on defaults; logo added)
- Phase 3, Registry module: done 6 Nov 2026; removed in Phase 9
- Phase 4, outputs and automation: done 6 Nov 2026 (daily review cron kept; slip, Daily Register and email removed in Phase 9)
- Phase 5, dashboard and admin: done 6 Nov 2026 (registry parts removed in Phase 9)
- Phase 6, go-live: done 6 Nov 2026; production steps in docs/GO-LIVE.md are for Kamiye (workbook import removed in Phase 9)
- Phase 7, offline workbook export: done 6 Nov 2026; reviewed in Excel and accepted (`pnpm export:workbook`); its Registry sheets left as they were (Q27)
- Phase 8, live updates, notifications, idle sign-out (plan in docs/PLAN.md §11f, agreed 9 Nov 2026): 8a live updates done 9 Nov 2026; 8b notifications done 10 Nov 2026; 8c idle sign-out with resume built 10 Nov 2026, tested by Kamiye 13 Nov 2026
- Phase 9, re-scope (Registry removed; receipt, deemed receipt, ACK and sent dates moved into the Register): done 10 Nov 2026, pushed
- Admin data tools (Admin › Data management: clear registers up to a factory reset, delete entries) and docs/END-TO-END.md: done 10 Nov 2026
- Phase 10, the four registration PDFs (acknowledgement letter, deficiency notice, EVAL-01, CERT-01): done 13 Nov 2026 on the templates in `docs/templates/` (Q26); Q12 and Q28a, e answered (Commissioner Femi Omisanjo); Q28b–d, f–h on defaults
- Go-live: 13 Nov 2026, signatories entered (Jide Onakoya, Femi Omisanjo), BETTER_AUTH_URL set to https://regval-combined.vercel.app, daily review run; every Admin › Go-live check Ready. Q8–Q11, Q13, Q15, Q20, Q21, Q25, Q27 and Q28 answered the same day; Q2 gazetted Effective Date 2 Nov 2026 entered; Q18 no Microsoft sign-in for now; Q23 deferred (see docs/QUESTIONS.md)
- Phase 11a, payment handover to the Revenue Registry: built 15 Nov 2026 (Payments & Finance › Handover, numbered EXP batches as Excel/CSV, migration 0016); the shared format is docs/REVENUE-REGISTRY-CONTRACT.md, agreed with the Revenue Registry's developer; 11b (direct feed) waits for them
- Staff e-signatures: built 19 Nov 2026 (Admin › Staff & roles › E-signature, private Vercel Blob, migration 0017); stamped on the acknowledgement letter, sent deficiency notices and decided EVAL-01 forms (CERT-01 uses the signatories' own, from 27 Nov 2026)
- CERT-01 second signatory changed from the Commissioner to the Secretary to the Commission: 19 Nov 2026 (Q12); approvals stay blocked until an admin adds an active Secretary under Admin › Signatories
- Signatory e-signatures: built 27 Nov 2026 (Admin › Signatories, upload on each row, private Vercel Blob, migration 0019); CERT-01 now carries the Chairman / CEO's and the Secretary's e-signatures once confirmed (the seal is still by hand); a signatory's own signature takes precedence over the linked staff account's (payment receipts)
- Payment receipts: built 20 Nov 2026 (Print receipt on each confirmed payment; CERT-01 style, numbered by the PAY number; signed by the Head of Finance from Admin › Signatories with the e-signature of the linked staff account; migration 0018)
- Post-approval checks: 1 Dec 2026, after an approval (Registered or Changes Applied) the assigned evaluator or supervisor can still answer the manual checks 9.3–9.7 on the Evaluation tab (every other check stays closed); workflow guide step 30
- Phase 12, staff messaging (plan in docs/PLAN.md §11l, agreed 1 Dec 2026): 12a direct and group messages built 1 Dec 2026 (migration 0020, Messages and Admin › Messages); 12b discussions on Register entries and own-use notifications, @mentions and reference links built 1 Dec 2026 (migration 0021); 12c attachments (PDF, JPEG, PNG to private Blob) built 2 Dec 2026 (migration 0022), tested by Kamiye 2 Dec 2026
- Phase 13, emailing documents through Microsoft 365 (plan in docs/PLAN.md §11m, agreed 2 Dec 2026; open points Q31–Q34): 13a adapter, `email_messages` (migration 0023), Admin › Email with test email, go-live check and docs/GO-LIVE.md §6 built 2 Dec 2026; tenant set up (Exchange RBAC for Applications, scoped to registration@ogserc.org.ng), deployed and test email received 5 Dec 2026; 13b emailing the acknowledgement letter, deficiency notices, CERT-01 and payment receipts built 5 Dec 2026 (migration 0024, per-document templates and standing copies under Admin › Email, the sending officer always copied (Q31), EVAL-01 never emailed (Q32), no acknowledgement sent date (Q33)); waits for testing
- Document conditions on the submission form: 9 Dec 2026, only the questions that affect the registrant's checklist are asked (form filed, category override, every activity at any capacity, and the saved checklist after re-categorising), each naming the document it makes N/A; forms with none (e.g. REG-01H metering) say "Nothing to answer"; hidden questions keep any saved answer; no change to the document rules or database; checked locally on REG-01H and REG-01E entries; workflow guide step 6 updated
- Confirm before pricing: 9 Dec 2026, saving a new Register entry asks the officer to confirm ("Yes, go ahead") when the filing would carry a late charge (days late, deadline and its basis, total due; for a new operator, check "Operating on the Effective Date?" and the planned start date) or when the billed category differs from the form filed; nothing is blocked (`pricingWarnings`, SPEC §8.3); workflow guide step 7 updated
- Encoding fix: 9 Dec 2026, `src/server/services/letters.ts` had been saved with the wrong encoding in Phase 13b (5 Dec), so documents from 5 to 9 Dec printed "â€”" for "—" (acknowledgement letter, deficiency notices, EVAL-01, CERT-01); fixed, and `src/encoding.test.ts` now fails on such text in src/ or scripts/; documents emailed in that window are to be re-sent
- Q23 step 1, filed forms and attachments: built 14 Nov 2026 (Documents tab upload, private Vercel Blob, migration 0015); needs a Blob store connected in Vercel (docs/GO-LIVE.md §2)
