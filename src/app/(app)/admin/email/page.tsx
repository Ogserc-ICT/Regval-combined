import type { Metadata } from "next";
import Link from "next/link";
import { Badge, Card, CardBody, CardHeader, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import { lagosDateTime, longDate } from "@/domain/dates";
import { SECRET_WARN_DAYS } from "@/domain/email";
import { requirePermission } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { displayStatus, EMAIL_KIND_LABELS, emailSetup, listEmails } from "@/server/services/email";
import { asc } from "drizzle-orm";
import { KIND_PLACEHOLDERS, PLACEHOLDERS, TEMPLATE_KIND_LABELS, type TemplateKind } from "@/domain/email-templates";
import { users } from "@/server/db/schema";
import { getTemplates } from "@/server/services/email-documents";
import { MailboxForm, ResetTemplateForm, TemplateForm, TestEmailForm } from "./forms";

export const metadata: Metadata = { title: "Email" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-3 py-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export default async function EmailAdminPage() {
  await requirePermission("email:settings");
  const [setup, emails, templates, staff] = await Promise.all([
    emailSetup(db),
    listEmails(db, { limit: 50 }),
    getTemplates(db),
    db.select({ id: users.id, name: users.name, email: users.email, active: users.active }).from(users).orderBy(asc(users.name)),
  ]);
  const exp = setup.expiry;

  return (
    <>
      <PageHeader
        title="Email"
        description="The app emails documents to operators through the Commission's Microsoft 365 mailbox. A copy of every email is saved in that mailbox's Sent Items, and replies and bounces arrive there. The app sends only; it never reads mail."
      />

      {setup.transport === "log" ? (
        <Notice tone="info" className="mb-6" title="This deployment does not send email">
          Emails are written to the server log and recorded here as &ldquo;Logged, not sent&rdquo;, so development and preview deployments never email an operator. Production sends through Microsoft 365.
          {setup.redirectTo ? ` EMAIL_REDIRECT_TO is set: with EMAIL_TRANSPORT=graph every email would go only to ${setup.redirectTo}.` : ""}
        </Notice>
      ) : !setup.ready ? (
        <Notice tone="danger" className="mb-6" title="Microsoft 365 is not set up">
          {setup.notReady}
        </Notice>
      ) : setup.redirectTo ? (
        <Notice tone="warn" className="mb-6" title="Test copies only">
          This is not the production deployment and EMAIL_REDIRECT_TO is set: every email goes only to {setup.redirectTo}, with the real recipients written at the top.
        </Notice>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Microsoft 365" description="Set up once by the tenant admin: docs/GO-LIVE.md §6." />
          <CardBody>
            <dl className="divide-y divide-border">
              <Row label="Sends">
                {setup.transport === "graph" ? <Badge tone="accent">Through Microsoft 365</Badge> : <Badge tone="neutral">Log only (not sent)</Badge>}
              </Row>
              <Row label="From">{setup.from}</Row>
              <Row label="App registration">
                {setup.transport === "log" ? (
                  <span className="text-muted">Not used on this deployment.</span>
                ) : setup.missing.length ? (
                  <span className="text-danger">Missing in Vercel: {setup.missing.join(", ")}</span>
                ) : (
                  <span>MS_TENANT_ID, MS_CLIENT_ID and MS_CLIENT_SECRET are set.</span>
                )}
              </Row>
              <Row label="Client secret expires">
                {exp.state === "unknown" ? (
                  <span className="text-muted">Not recorded. Set MS_CLIENT_SECRET_EXPIRES (YYYY-MM-DD) in Vercel so the app warns before it expires.</span>
                ) : exp.state === "invalid" ? (
                  <span className="text-danger">MS_CLIENT_SECRET_EXPIRES is not a date (YYYY-MM-DD): {exp.value}</span>
                ) : exp.state === "expired" ? (
                  <span className="text-danger">Expired on {longDate(exp.on)}. Create a new secret in Microsoft Entra and update MS_CLIENT_SECRET.</span>
                ) : (
                  <span className={exp.state === "soon" ? "text-warn" : undefined}>
                    {longDate(exp.on)} ({exp.days} day{exp.days === 1 ? "" : "s"}){exp.state === "soon" ? `: within ${SECRET_WARN_DAYS} days, so renew it now.` : ""}
                  </span>
                )}
              </Row>
              <Row label="Last test email">
                {setup.lastTest ? (
                  <span>
                    {lagosDateTime(setup.lastTest.createdAt)}: <Badge tone={displayStatus(setup.lastTest).tone}>{displayStatus(setup.lastTest).label}</Badge>
                    {setup.lastTest.error ? <span className="ml-2 text-danger">{setup.lastTest.error}</span> : null}
                  </span>
                ) : (
                  <span className="text-muted">None yet.</span>
                )}
              </Row>
            </dl>
          </CardBody>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title="Test" description="Sends a short email to your own address from the sending mailbox." />
            <CardBody>
              <TestEmailForm label="Send a test email to me" />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Sending mailbox" description="Changing it is recorded in the audit log." />
            <CardBody>
              <MailboxForm value={setup.from} />
            </CardBody>
          </Card>
        </div>
      </div>

      <h2 className="mt-8 mb-1 text-lg font-semibold">Documents</h2>
      <p className="mb-4 text-sm text-muted">
        What each email says, and who is copied every time. Registration officers send them from a Register entry and can still change any of it before sending. The sending officer is always copied, so the
        mailbox shows who sent each one (Q31). EVAL-01 is internal and is never emailed.
      </p>
      <div className="grid gap-6 xl:grid-cols-2">
        {(Object.keys(TEMPLATE_KIND_LABELS) as TemplateKind[]).map((kind) => {
          const t = templates[kind];
          return (
            <Card key={kind}>
              <CardHeader
                title={TEMPLATE_KIND_LABELS[kind]}
                description={t.custom ? `Changed ${t.updatedAt ? lagosDateTime(t.updatedAt) : ""}${t.updatedByName ? ` by ${t.updatedByName}` : ""}` : "The default: no standing copies"}
                actions={t.custom ? <ResetTemplateForm kind={kind} /> : undefined}
              />
              <CardBody className="flex flex-col gap-4">
                <TemplateForm kind={kind} subject={t.subject} body={t.body} ccUserIds={t.ccUserIds} ccAddresses={t.ccAddresses} staff={staff} />
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted">Placeholders for this document</summary>
                  <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1">
                    {KIND_PLACEHOLDERS[kind].map((p) => (
                      <div key={p} className="contents">
                        <dt className="font-mono">{`{${p}}`}</dt>
                        <dd className="text-muted">{PLACEHOLDERS[p]}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </CardBody>
            </Card>
          );
        })}
      </div>
      <Card className="mt-6">
        <CardHeader title="Emails sent" description="The latest 50, every kind. Each Register entry shows its own on its Documents tab." />
        <Table>
          <thead>
            <tr>
              <Th className="w-40">When</Th>
              <Th>What</Th>
              <Th>To</Th>
              <Th className="w-40">By</Th>
              <Th className="w-36">Status</Th>
            </tr>
          </thead>
          <tbody>
            {emails.length === 0 ? (
              <tr>
                <Td colSpan={5} className="py-8 text-center text-muted">
                  No emails yet.
                </Td>
              </tr>
            ) : (
              emails.map((e) => {
                const st = displayStatus(e);
                return (
                  <tr key={e.id}>
                    <Td className="tabular whitespace-nowrap text-xs text-muted">{lagosDateTime(e.sentAt ?? e.createdAt)}</Td>
                    <Td>
                      <div className="font-medium">{EMAIL_KIND_LABELS[e.kind]}</div>
                      {e.reference ? (
                        <div className="text-xs text-muted">{e.submissionId ? <Link href={`/register/${e.submissionId}`} className="hover:underline">{e.reference}</Link> : e.reference}</div>
                      ) : null}
                    </Td>
                    <Td className="text-xs">
                      {e.toAddresses.join(", ")}
                      {e.ccAddresses.length ? <div className="text-muted">CC {e.ccAddresses.join(", ")}</div> : null}
                      {e.redirectedTo ? <div className="text-warn">Went only to {e.redirectedTo} (test copy)</div> : null}
                    </Td>
                    <Td className="text-xs">{e.sentByName}</Td>
                    <Td>
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {e.error && e.status !== "sent" ? <div className="mt-1 text-xs text-danger">{e.error}</div> : null}
                    </Td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
