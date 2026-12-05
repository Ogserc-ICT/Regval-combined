"use server";

import { revalidatePath } from "next/cache";
import { longDate } from "@/domain/dates";
import { getCurrentActor } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { DOCUMENT_EMAIL_KINDS, type DocumentEmailKind } from "@/server/db/schema";
import { toResult, type ActionResult } from "@/server/errors";
import { requestOrigin } from "@/server/origin";
import type { EmailRow } from "@/server/services/email";
import { emailDocument, retryDocumentEmail } from "@/server/services/email-documents";

export type SentSummary = { message: string; submissionId: string };

function summary(row: EmailRow): string {
  const who = `${row.toAddresses.join(", ")}${row.ccAddresses.length ? `, copying ${row.ccAddresses.join(", ")}` : ""}`;
  const date = row.sentDateSet ? ` Recorded as sent on ${longDate(row.sentDateSet)}.` : "";
  if (row.transport === "log") return `Logged, not sent: this deployment does not send email. It would have gone to ${who}.${date}`;
  if (row.redirectedTo) return `Sent to ${row.redirectedTo} only (test copy); the real recipients were ${who}.${date}`;
  return `Sent to ${who}. A copy is in the Sent Items of ${row.fromAddress}.${date}`;
}

export async function emailDocumentAction(_prev: unknown, form: FormData): Promise<ActionResult<SentSummary>> {
  const actor = await getCurrentActor();
  const submissionId = String(form.get("submissionId") ?? "");
  const kind = String(form.get("kind") ?? "") as DocumentEmailKind;
  if (!(DOCUMENT_EMAIL_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, kind: "not_found", status: 404, reasons: ["Unknown document."], fieldErrors: {} };
  }
  const origin = await requestOrigin();
  const res = await toResult(async () => {
    const row = await emailDocument(
      db,
      actor,
      { kind, submissionId, documentId: String(form.get("documentId") ?? "") || null },
      { to: String(form.get("to") ?? ""), cc: String(form.get("cc") ?? ""), subject: String(form.get("subject") ?? ""), body: String(form.get("body") ?? "") },
      { origin },
    );
    return { message: summary(row), submissionId };
  });
  revalidatePath(`/register/${submissionId}`);
  if (res.ok) res.message = res.data.message;
  return res;
}

export async function retryEmailAction(_prev: unknown, form: FormData): Promise<ActionResult<SentSummary>> {
  const actor = await getCurrentActor();
  const submissionId = String(form.get("submissionId") ?? "");
  const res = await toResult(async () => {
    const row = await retryDocumentEmail(db, actor, String(form.get("emailId") ?? ""));
    return { message: summary(row), submissionId };
  });
  revalidatePath(`/register/${submissionId}`);
  if (res.ok) res.message = res.data.message;
  return res;
}
