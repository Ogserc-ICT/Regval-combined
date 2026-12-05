"use client";

import { ActionForm } from "@/components/action-form";
import { Field, Input } from "@/components/ui";
import { sendTestEmailAction, setMailboxAction } from "./actions";

export function TestEmailForm({ label }: { label: string }) {
  return <ActionForm action={sendTestEmailAction} submitLabel={label} pendingLabel="Sending…" />;
}

export function MailboxForm({ value }: { value: string }) {
  return (
    <ActionForm action={setMailboxAction} submitLabel="Save mailbox" pendingLabel="Saving…" variant="secondary">
      {(errors) => (
        <Field label="Sending mailbox" htmlFor="emailFrom" errors={errors.emailFrom} hint="A Microsoft 365 user or shared mailbox the app is allowed to send as.">
          <Input id="emailFrom" name="emailFrom" type="email" defaultValue={value} required maxLength={200} autoComplete="off" />
        </Field>
      )}
    </ActionForm>
  );
}
