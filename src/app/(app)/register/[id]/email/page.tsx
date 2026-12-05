import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardBody, CardHeader, Notice, PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { DOCUMENT_EMAIL_KINDS, type DocumentEmailKind } from "@/server/db/schema";
import { ServiceError } from "@/server/errors";
import { requestOrigin } from "@/server/origin";
import { getMailer } from "@/server/email/mailer";
import { prepareDocumentEmail, type PreparedEmail } from "@/server/services/email-documents";
import { EmailDocumentForm } from "./form";

export const metadata: Metadata = { title: "Email a document" };

export default async function EmailDocumentPage({ params, searchParams }: PageProps<"/register/[id]/email">) {
  const actor = await requirePermission("email:send");
  const { id } = await params;
  const sp = await searchParams;
  const kind = String(sp.doc ?? "") as DocumentEmailKind;
  if (!(DOCUMENT_EMAIL_KINDS as readonly string[]).includes(kind) || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const documentId = typeof sp.notice === "string" ? sp.notice : typeof sp.payment === "string" ? sp.payment : null;
  let p: PreparedEmail;
  try {
    p = await prepareDocumentEmail(db, actor, { kind, submissionId: id, documentId }, { origin: await requestOrigin() });
  } catch (e) {
    if (e instanceof ServiceError && e.kind === "not_found") notFound();
    if (e instanceof ServiceError) {
      return (
        <>
          <PageHeader title="Email a document" />
          <Notice tone="danger" title="This document cannot be emailed">
            {e.reasons.join(" ")}
          </Notice>
        </>
      );
    }
    throw e;
  }
  const mailer = getMailer();
  const back = `/register/${id}?tab=${kind === "receipt" ? "payments" : "documents"}`;

  return (
    <>
      <PageHeader
        title={`Email the ${p.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`}
        description={
          <span>
            {p.registeredName} · <span className="font-mono">{p.ackNo}</span>
          </span>
        }
        actions={
          <Link href={back} className="text-sm text-info hover:underline">
            Back to the entry
          </Link>
        }
      />
      {p.notSendable ? (
        <Notice tone="danger" className="mb-6" title="This document cannot be emailed now">
          {p.notSendable}
        </Notice>
      ) : null}
      {!p.storage ? (
        <Notice tone="danger" className="mb-6" title="File storage is not set up">
          The app keeps a copy of every document it emails, in the private Blob store. Connect one in Vercel (docs/GO-LIVE.md §2) before emailing documents.
        </Notice>
      ) : null}
      {mailer.transport === "log" ? (
        <Notice tone="info" className="mb-6" title="This deployment does not send email">
          The email will be recorded as &ldquo;Logged, not sent&rdquo; and nobody receives it. Sent dates are still recorded, as they would be in production.
        </Notice>
      ) : !mailer.ready ? (
        <Notice tone="danger" className="mb-6" title="Email is not set up">
          {mailer.notReady}
        </Notice>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="The email" description="Plain text. Check the recipients and the message; you can change any of it before sending." />
          <CardBody>
            <EmailDocumentForm
              submissionId={id}
              kind={kind}
              documentId={documentId}
              to={p.to}
              cc={p.cc.join(", ")}
              sender={p.sender}
              subject={p.subject}
              body={p.body}
              unfilled={p.unfilled}
              disabled={!!p.notSendable || !p.storage || (mailer.transport === "graph" && !mailer.ready)}
              back={back}
            />
          </CardBody>
        </Card>
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title="Attachment" />
            <CardBody className="flex flex-col gap-2 text-sm">
              <p className="break-all font-medium">{p.filename}</p>
              <p className="text-muted">Generated from the current records at the moment of sending; a copy of exactly what was sent is kept with this entry.</p>
              <a href={p.openHref} target="_blank" rel="noopener" className="text-accent hover:underline">
                Open it to check first
              </a>
            </CardBody>
          </Card>
          {p.sentDateNote ? (
            <Notice tone="info" title="Sent date">
              {p.sentDateNote}
            </Notice>
          ) : null}
          <Card>
            <CardHeader title="Who sees it" />
            <CardBody className="flex flex-col gap-2 text-sm text-muted">
              <p>It goes from the Commission&rsquo;s mailbox, and a copy is saved in that mailbox&rsquo;s Sent Items; replies arrive there.</p>
              <p>
                You (<span className="text-text">{p.sender}</span>) are always copied, so it is clear who sent it.
              </p>
              <p>Standing copies for this document are set by an admin under Admin › Email. You can remove them or add others here.</p>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
