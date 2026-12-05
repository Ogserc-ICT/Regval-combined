# Go-live checklist

Phase 6, updated for Phase 9 (10 Nov 2026): the Registry left this app, so there is no workbook import and no unit addresses to set up. Updated for Phase 13 (2 Dec 2026): documents are emailed through Microsoft 365, set up once in §6.

For Kamiye (ICT). Every step is in the Vercel or Neon dashboard or in the app; nothing needs the Vercel CLI. **Admin › Go-live checks** in the app checks most of this live and says what is still to do.

## 1. Decide the production database

Records in this app can never be deleted: the database refuses it, by design. Open **Admin › Go-live checks › Records already in the registers** on production.

- **Empty, or only records you are happy to keep:** carry on with step 2.
- **Test records you created while trying the app:** start production on a fresh database, so the Commission's registers and number series begin clean.
  1. Vercel › Project › Storage › Create Database › Neon, same region as before (London, or Frankfurt with `fra1` in `vercel.json`).
  2. Connect the new database to **Production** only. Disconnect the old one from Production (keep it for Preview if you like, or delete it in Neon).
  3. Redeploy production (Deployments › latest production › Redeploy, without build cache). The build applies every migration, seeds the reference data and creates the first admin from `BOOTSTRAP_ADMIN_*`.
  4. Staff accounts start again: the bootstrap admin creates them (step 4). Nothing else carries over.

## 2. Production environment variables

Project › Settings › Environment Variables, **Production**:

| Name | Value |
| --- | --- |
| `AUTH_SECRET` | 32+ random characters, different from Preview |
| `BETTER_AUTH_URL` | `https://<the production domain>` (step 3) |
| `BOOTSTRAP_ADMIN_NAME`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | The first admin; used only while no active admin exists |
| `CRON_SECRET` | Set (done in Phase 4) |
File storage (14 Nov 2026) for the filed forms and scans uploaded on a submission's Documents tab uses the Blob store already connected to the project (Project › Storage). Don't create a second one: Vercel refuses while `BLOB_STORE_ID` is in use. Open the store and check its access is **Private** and that it is connected to Production and Preview; then redeploy. The app works with either connection Vercel makes: `BLOB_STORE_ID` with OIDC (newer) or `BLOB_READ_WRITE_TOKEN` (older). Admin › Go-live then shows **File storage** as Ready. If the existing store is **Public**, files must not go there: disconnect it, then create a private one.

`EMAIL_PROVIDER`, `EMAIL_FROM` and `RESEND_API_KEY` are no longer used (Phase 9) and can be removed. Email now goes through Microsoft 365: its variables are in §6.

Do **not** set `SEED_EXAMPLES` or `APP_TODAY` for Production. The code refuses both there anyway [G13].

## 3. Domain and region

1. Project › Settings › Domains › Add, e.g. `registration.ogserc.org.ng`. Vercel shows a DNS record (usually `CNAME registration → cname.vercel-dns.com`). Send it to whoever manages the ogserc.org.ng zone.
2. When the domain shows "Valid configuration", set `BETTER_AUTH_URL` to it and redeploy. Sign-in only accepts the address in `BETTER_AUTH_URL`.
3. Region: `vercel.json` pins functions to London (`lhr1`). It must match the Neon region (Neon › Project › Settings). If Neon is in Frankfurt, change `lhr1` to `fra1`, commit and redeploy.
4. Deployment Protection (Settings › Deployment Protection): Vercel Authentication on for **Preview** deployments.

## 4. In the app (production)

1. Sign in as the bootstrap admin and choose your own password.
2. **Admin › Staff & roles:** create the Registration officers, evaluators, supervisors, approvers and Finance officers, each with a one-time password. Approval needs three different people: evaluator, supervisor and approver; the officer who saved a submission may evaluate it [G8]. Accounts that held only registry roles before Phase 9 now have no roles: give them a role or delete them.
3. **Admin › Signatories:** tick Jide Onakoya (Chairman / CEO) confirmed and **add the Secretary to the Commission** (role "Secretary to the Commission"), ticked confirmed (Q12, changed 19 Nov 2026). New registrations cannot be approved without a Secretary to the Commission [G3], and CERT-01 prints as a draft while either is unconfirmed. Also **add the Head of Finance** (role "Head of Finance", e.g. Kelvin Odulaja), ticked confirmed, and pick his staff account under "Staff account for the e-signature"; upload his signature on that account (Admin › Staff & roles › E-signature). Payment receipts print as a draft until there is a confirmed Head of Finance, and carry no e-signature until the linked account has one.
4. **Admin › Settings:** enter the gazetted Effective Date and clear "placeholder" (Q2). Under Receipt and letters, check the ACK number prefix (Q25) and the address and email printed on letters (Q28a).
5. **Admin › Holidays:** confirm the provisional and estimated dates, and keep the list six months ahead; deemed receipt depends on it.
6. **Admin › Staff & roles › (a person) › E-signature:** upload each signing officer's signature as a PNG (up to 1 MB; a transparent background and a tight crop print best). Needs the Blob store from §2. It prints on the acknowledgement letter at once, on a deficiency notice once it is recorded as sent, and on EVAL-01 (all three officers, dated the decision date) once the final decision is recorded. Without one, the line prints blank for a wet signature. Deleting a staff account deletes their signature.
7. **Admin › Signatories › (Chairman / CEO, Secretary to the Commission) › E-signature:** upload each one's signature as a PNG on their row (they have no staff account). Once the signatory is confirmed, it prints on every CERT-01 as it is printed, including certificates already issued when reprinted. The seal is still applied by hand. Without one, the line prints blank for a wet signature.

There is nothing to import: the workbook holds no real registration records.

## 5. First week

- **Cron:** Settings › Cron Jobs lists `/api/cron/daily-review` at `0 6 * * *` (07:00 Lagos). The morning after deploying, Admin › Daily review shows a "Scheduled" run.
- **Backups:** Neon point-in-time restore (check the retention period in Neon › Project › Settings); weekly Admin › Export registers as an extra copy.
- **Tests:** the GitHub Actions workflow runs typecheck, lint, unit and integration tests on every push; keep it green.
- **Go-live checks:** revisit Admin › Go-live checks until every row says Ready.
- **Post-approval checks (from 1 Dec 2026):** registrations approved before then show 9.3–9.7 as Pending, because the checks used to lock on approval. For each one, the assigned evaluator or supervisor opens the Evaluation tab and records them (Save post-approval actions) so the file shows as closed. Nothing to set up: no migration or setting.

## 6. Email through Microsoft 365 (Phase 13)

The app emails documents from the Commission's own mailbox (`registration@ogserc.org.ng` unless changed under Admin › Email). It uses Microsoft Graph with an app registration that may **only send, and only as that one mailbox**: it cannot read any mail, and cannot send as anyone else. A copy of every email lands in the mailbox's **Sent Items**; replies and bounces arrive there as normal mail. No DNS changes are needed: the mail leaves from Microsoft 365 itself.

**For the Microsoft 365 tenant admin (once, about 20 minutes).** Needs a Global Administrator (or Application Administrator plus Exchange Administrator).

1. **The mailbox.** `registration@ogserc.org.ng` is a normal licensed user mailbox (decided 2 Dec 2026, Q34); it stays as it is. A shared mailbox would work the same. Staff who should see the Sent Items and replies either sign in to it or get Full Access (Exchange admin centre › Recipients › Mailboxes › the mailbox › Delegation › Read and manage).
2. **Register the app.** Microsoft Entra admin centre › Identity › Applications › App registrations › New registration. Name *OGSERC Registration app*, accounts in this organisational directory only, no redirect URI. Note the **Application (client) ID** and the **Directory (tenant) ID** from its Overview.
3. **Client secret.** The app › Certificates & secrets › New client secret, description *Vercel*, expiry 24 months. Copy the **Value** at once (it is shown only once) and note the **expiry date**.
4. **No Graph permission in Entra.** Leave API permissions without *Mail.Send*. Granting it there would let the app send as *every* mailbox in the tenant. Permission is given in Exchange instead (step 5), limited to one mailbox. If *Mail.Send* (Application) was added, remove it and revoke its admin consent.
5. **Allow it to send as the one mailbox (Exchange Online PowerShell).** Find the app's **Object ID** under Entra › Enterprise applications › *OGSERC Registration app* (the enterprise application's Object ID, not the app registration's). Then:

   ```powershell
   Install-Module ExchangeOnlineManagement   # once per computer
   Connect-ExchangeOnline

   $appId = "<Application (client) ID>"
   New-ServicePrincipal -AppId $appId -ObjectId "<Enterprise application Object ID>" -DisplayName "OGSERC Registration app"
   New-ManagementScope -Name "OGSERC Registration app mailbox" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'registration@ogserc.org.ng'"
   New-ManagementRoleAssignment -App $appId -Role "Application Mail.Send" -CustomResourceScope "OGSERC Registration app mailbox"

   # Check: InScope should be True for the mailbox, and False for any other.
   Test-ServicePrincipalAuthorization -Identity $appId -Resource registration@ogserc.org.ng
   ```

   If `New-ManagementScope` says the command "isn't currently allowed in your organization", run `Enable-OrganizationCustomization` once (it can take up to an hour to apply), then run `New-ManagementScope` and `New-ManagementRoleAssignment` again; do not repeat `New-ServicePrincipal` once it has succeeded. (Seen 4 Dec 2026 on the ogserc.org.ng tenant.)

   If `New-ManagementRoleAssignment` then says "You don't have access to create … the Application Mail.Send … management role assignment. You must be assigned a delegating role assignment", wait 15–30 minutes, `Disconnect-ExchangeOnline -Confirm:$false`, `Connect-ExchangeOnline` and retry. If it still fails, check `Get-ManagementRoleAssignment -Role "Application Mail.Send" -Delegating $true`; if Organization Management is not listed, run `New-ManagementRoleAssignment -Role "Application Mail.Send" -SecurityGroup "Organization Management" -Delegating`, reconnect and retry. The signed-in account must be a Global Administrator or Exchange Administrator. Do not create the management scope again once it exists.

   It can take up to two hours before Microsoft 365 honours a new assignment. Until then a test email fails with "does not allow the app to send as …".
6. **Send the four values to Kamiye** (by a safe route, not plain email): tenant ID, client ID, client secret value, secret expiry date.

**In Vercel (Kamiye).** Project › Settings › Environment Variables, **Production** only:

| Name | Value |
| --- | --- |
| `MS_TENANT_ID` | Directory (tenant) ID |
| `MS_CLIENT_ID` | Application (client) ID |
| `MS_CLIENT_SECRET` | The client secret's Value (mark it Sensitive) |
| `MS_CLIENT_SECRET_EXPIRES` | The secret's expiry, `YYYY-MM-DD`; the app warns 30 days before |

Do not set `EMAIL_TRANSPORT` on Production: production sends through Microsoft 365 by default, and every other deployment only logs emails, so a preview never emails an operator. To try real sending on a preview, set `EMAIL_TRANSPORT=graph`, the four `MS_*` values and `EMAIL_REDIRECT_TO=<your own address>` for **Preview**: every email then goes only to that address, with the real recipients written at the top. `EMAIL_REDIRECT_TO` is ignored on Production.

Redeploy, then in the app (as an admin): **Admin › Email › Send a test email to me**. It should arrive from `registration@ogserc.org.ng` within a minute, with a copy in that mailbox's Sent Items. Admin › Go-live checks then shows **Email (Microsoft 365)** as Ready.

**Emailing documents (13b).** Needs the private Blob store (§2) as well: the app keeps a copy of every document it emails, and refuses to email one without it. Then, as an admin, **Admin › Email › Documents**: for each document (acknowledgement letter, deficiency notice, CERT-01, payment receipt) tick the staff and enter any unit mailboxes to copy every time, and adjust the subject and message if wanted. The sending officer is always copied. Try it once on a real entry with your own address in To before emailing an operator.

**Every two years:** before `MS_CLIENT_SECRET_EXPIRES`, the tenant admin creates a new secret (step 3); update `MS_CLIENT_SECRET` and `MS_CLIENT_SECRET_EXPIRES`, redeploy, send a test email, then delete the old secret in Entra. Admin › Email and Go-live warn from 30 days before. After expiry, emails fail with "client secret has expired" and nothing else in the app is affected.
