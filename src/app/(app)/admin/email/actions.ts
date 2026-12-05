"use server";

import { revalidatePath } from "next/cache";
import { getCurrentActor } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { toResult, type ActionResult } from "@/server/errors";
import { sendTestEmail, setSendingMailbox } from "@/server/services/email";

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
