"use server";

import { revalidatePath } from "next/cache";
import { getCurrentActor } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { toResult, type ActionResult } from "@/server/errors";
import { sendTestEmail, setSendingMailbox } from "@/server/services/email";
import { resetTemplate, saveTemplate } from "@/server/services/email-documents";
import type { TemplateKind } from "@/domain/email-templates";

export async function sendTestEmailAction(): Promise<ActionResult<unknown>> {
  const actor = await getCurrentActor();
  const res = await toResult(() => sendTestEmail(db, actor));
  revalidatePath("/admin/email");
  if (res.ok) {
    const row = res.data as Awaited<ReturnType<typeof sendTestEmail>>;
    res.message =
      row.transport === "log"
        ? `Logged, not sent: this deployment does not send email (EMAIL_TRANSPORT is log). It would have gone to ${row.toAddresses.join(", ")}.`
        : row.redirectedTo
          ? `Sent to ${row.redirectedTo} (test copy). Check that inbox.`
          : `Sent to ${row.toAddresses.join(", ")}. Check your inbox, and the Sent Items of ${row.fromAddress}.`;
  }
  return res;
}

export async function setMailboxAction(_prev: unknown, form: FormData): Promise<ActionResult<unknown>> {
  const actor = await getCurrentActor();
  const address = String(form.get("emailFrom") ?? "");
  const res = await toResult(() => setSendingMailbox(db, actor, address));
  if (res.ok) {
    res.message = (res.data as unknown[]).length ? "Sending mailbox changed. Send a test email to check it." : "No change.";
    revalidatePath("/admin/email");
  }
  return res;
}

export async function saveTemplateAction(_prev: unknown, form: FormData): Promise<ActionResult<unknown>> {
  const actor = await getCurrentActor();
  const kind = String(form.get("kind") ?? "") as TemplateKind;
  const res = await toResult(
    () =>
      saveTemplate(db, actor, kind, {
        subject: String(form.get("subject") ?? ""),
        body: String(form.get("body") ?? ""),
        ccUserIds: form.getAll("ccUserIds").map(String),
        ccAddresses: String(form.get("ccAddresses") ?? ""),
      }),
    "Saved. The next email of this document uses it.",
  );
  if (res.ok) revalidatePath("/admin/email");
  return res;
}

export async function resetTemplateAction(_prev: unknown, form: FormData): Promise<ActionResult<unknown>> {
  const actor = await getCurrentActor();
  const res = await toResult(() => resetTemplate(db, actor, String(form.get("kind") ?? "") as TemplateKind));
  if (res.ok) {
    res.message = res.data ? "Back to the default, with no standing copies." : "It was already the default.";
    revalidatePath("/admin/email");
  }
  return res;
}