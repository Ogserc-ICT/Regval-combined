import { ActionForm } from "@/components/action-form";
import { Badge, Card, CardHeader, Table, Td, Th } from "@/components/ui";
import { lagosDateTime, longDate } from "@/domain/dates";
import { can, type Actor } from "@/server/auth/actor";
import { db } from "@/server/db/client";
import { displayStatus, EMAIL_KIND_LABELS, listEmails } from "@/server/services/email";
import { retryEmailAction } from "./email/actions";

/** Every email sent about this entry (Phase 13b): what, to whom, by whom, and the copy kept. */
export async function EmailsCard({ submissionId, actor }: { submissionId: string; actor: Actor }) {
  const emails = await listEmails(db, { submissionId, limit: 200 });
  const canSend = can(actor, "email:send");
  return (
    <Card className="mt-6">
      <CardHeader
        title="Emails"
        description="Documents emailed to the operator from this entry. “Sent” means Microsoft 365 accepted it; a bounce arrives in the Commission's mailbox, not here."
      />
      <Table>
        <thead>
          <tr>
            <Th className="w-40">When</Th>
            <Th>Document</Th>
            <Th>To</Th>
            <Th className="w-36">By</Th>
            <Th className="w-44">Status</Th>
          </tr>
        </thead>
        <tbody>
          {emails.length === 0 ? (
            <tr>
              <Td colSpan={5} className="py-6 text-center text-muted">
                Nothing emailed yet. Use Email on a document card (Summary or Evaluation tab) or on a confirmed payment.
              </Td>
            </tr>
          ) : (
            emails.map((e) => {
              const st = displayStatus(e);
              const retry = canSend && st.label !== "Sending…" && (e.status === "failed" || e.status === "sending");
              return (
                <tr key={e.id} className="align-top">
                  <Td className="tabular whitespace-nowrap text-xs text-muted">{lagosDateTime(e.sentAt ?? e.createdAt)}</Td>
                  <Td>
                    <div className="font-medium">{EMAIL_KIND_LABELS[e.kind]}</div>
                    {e.reference ? <div className="font-mono text-xs text-muted">{e.reference}</div> : null}
                    {e.attachmentPath ? (
                      <a href={`/api/email/${e.id}/copy`} target="_blank" rel="noopener" className="text-xs text-accent hover:underline">
                        Open the copy sent
                      </a>
                    ) : null}
                    {e.sentDateSet ? <div className="text-xs text-faint">Recorded as sent on {longDate(e.sentDateSet)}</div> : null}
                  </Td>
                  <Td className="text-xs">
                    <div className="break-all">{e.toAddresses.join(", ")}</div>
                    {e.ccAddresses.length ? <div className="break-all text-muted">CC {e.ccAddresses.join(", ")}</div> : null}
                    {e.redirectedTo ? <div className="text-warn">Went only to {e.redirectedTo} (test copy)</div> : null}
                    <div className="mt-1 text-faint">{e.subject}</div>
                  </Td>
                  <Td className="text-xs">
                    {e.sentByName}
                    {e.attempts > 1 && e.lastAttemptByName ? <div className="text-faint">Tried {e.attempts} times; last by {e.lastAttemptByName}</div> : null}
                  </Td>
                  <Td>
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {e.error && e.status !== "sent" ? <div className="mt-1 text-xs text-danger">{e.error}</div> : null}
                    {st.label === "Not confirmed" ? <div className="mt-1 text-xs text-warn">The server stopped while sending: it may have gone. Check the mailbox&rsquo;s Sent Items before trying again.</div> : null}
                    {retry ? (
                      <ActionForm action={retryEmailAction} submitLabel="Try again" pendingLabel="Sending…" size="sm" variant="secondary" hidden={{ emailId: e.id, submissionId }} className="mt-2" />
                    ) : null}
                  </Td>
                </tr>
              );
            })
          )}
        </tbody>
      </Table>
    </Card>
  );
}
