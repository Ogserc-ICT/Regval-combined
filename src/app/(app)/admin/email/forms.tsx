"use client";

import { ActionForm } from "@/components/action-form";
import { Field, Input, Textarea } from "@/components/ui";
import { resetTemplateAction, saveTemplateAction, sendTestEmailAction, setMailboxAction } from "./actions";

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

export type StaffOption = { id: string; name: string; email: string; active: boolean };

export function TemplateForm({
  kind,
  subject,
  body,
  ccUserIds,
  ccAddresses,
  staff,
}: {
  kind: string;
  subject: string;
  body: string;
  ccUserIds: string[];
  ccAddresses: string[];
  staff: StaffOption[];
}) {
  return (
    <ActionForm action={saveTemplateAction} submitLabel="Save" pendingLabel="Saving…" hidden={{ kind }}>
      {(errors) => (
        <>
          <Field label="Standing copies: staff" errors={errors.ccUserIds} hint="The address follows the account. Inactive accounts are not copied.">
            <div className="grid max-h-48 gap-1 overflow-y-auto rounded-md border border-border p-2 sm:grid-cols-2">
              {staff.length === 0 ? <span className="text-xs text-muted">No staff accounts.</span> : null}
              {staff.map((s) => (
                <label key={s.id} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="ccUserIds" value={s.id} defaultChecked={ccUserIds.includes(s.id)} className="mt-1 h-4 w-4 accent-[var(--accent)]" />
                  <span className="min-w-0">
                    {s.name}
                    {!s.active ? <span className="text-faint"> (inactive)</span> : null}
                    <span className="block break-all text-xs text-faint">{s.email}</span>
                  </span>
                </label>
              ))}
            </div>
          </Field>
          <Field label="Standing copies: other addresses" htmlFor={`cc-${kind}`} errors={errors.ccAddresses} hint="Such as a unit mailbox. Separate with commas.">
            <Input id={`cc-${kind}`} name="ccAddresses" defaultValue={ccAddresses.join(", ")} autoComplete="off" />
          </Field>
          <Field label="Subject" htmlFor={`subject-${kind}`} errors={errors.subject}>
            <Input id={`subject-${kind}`} name="subject" defaultValue={subject} required maxLength={250} />
          </Field>
          <Field label="Message" htmlFor={`body-${kind}`} errors={errors.body}>
            <Textarea id={`body-${kind}`} name="body" defaultValue={body} required rows={12} className="font-mono text-sm" />
          </Field>
        </>
      )}
    </ActionForm>
  );
}

export function ResetTemplateForm({ kind }: { kind: string }) {
  return <ActionForm action={resetTemplateAction} submitLabel="Back to the default" pendingLabel="Resetting…" variant="ghost" size="sm" hidden={{ kind }} />;
}