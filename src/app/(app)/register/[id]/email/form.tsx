"use client";

import Link from "next/link";
import { useKeptAction } from "@/lib/kept-action";
import { Button, Field, FormErrors, Input, Notice, Textarea } from "@/components/ui";
import { MAX_RECIPIENTS } from "@/domain/email";
import { emailDocumentAction } from "./actions";

export function EmailDocumentForm(props: {
  submissionId: string;
  kind: string;
  documentId: string | null;
  to: string;
  cc: string;
  sender: string;
  subject: string;
  body: string;
  unfilled: string[];
  disabled: boolean;
  back: string;
}) {
  const { state, onSubmit, pending, ref } = useKeptAction(emailDocumentAction, undefined);
  const errors = state && !state.ok ? state.fieldErrors : {};

  if (state?.ok) {
    return (
      <div className="flex flex-col gap-4">
        <Notice tone="accent" title="Email sent">
          {state.data.message}
        </Notice>
        <div>
          <Link href={props.back} className="text-sm text-info hover:underline">
            Back to the entry
          </Link>
        </div>
      </div>
    );
  }

  function confirmSend(e: React.FormEvent<HTMLFormElement>) {
    const f = new FormData(e.currentTarget);
    const to = String(f.get("to") ?? "").trim();
    const cc = [String(f.get("cc") ?? "").trim(), props.sender].filter(Boolean).join(", ");
    if (!window.confirm(`Send this email to ${to || "(nobody)"}, copying ${cc}?`)) e.preventDefault();
  }

  return (
    <form
      ref={ref}
      onSubmit={(e) => {
        confirmSend(e);
        onSubmit(e);
      }}
      className="flex flex-col gap-4">
      <input type="hidden" name="submissionId" value={props.submissionId} />
      <input type="hidden" name="kind" value={props.kind} />
      <input type="hidden" name="documentId" value={props.documentId ?? ""} />
      <Field label="To" htmlFor="to" errors={errors.to} hint={props.to ? "The entry's email address. Change it if the operator asked for another." : "No email is recorded on the entry: type the compliance officer's address."}>
        <Input id="to" name="to" defaultValue={props.to} required autoComplete="off" />
      </Field>
      <Field label="CC" htmlFor="cc" errors={errors.cc} hint={`Separate addresses with commas. You (${props.sender}) are copied as well. At most ${MAX_RECIPIENTS} addresses in all.`}>
        <Input id="cc" name="cc" defaultValue={props.cc} autoComplete="off" />
      </Field>
      <Field label="Subject" htmlFor="subject" errors={errors.subject}>
        <Input id="subject" name="subject" defaultValue={props.subject} required maxLength={250} />
      </Field>
      <Field label="Message" htmlFor="body" errors={errors.body}>
        <Textarea id="body" name="body" defaultValue={props.body} required rows={14} className="font-mono text-sm" />
      </Field>
      {props.unfilled.length ? (
        <Notice tone="warn" title="Still to fill in">
          The template has {props.unfilled.join(", ")}, which this entry has nothing for. Replace or remove it before sending.
        </Notice>
      ) : null}
      {state && !state.ok ? <FormErrors reasons={state.reasons.filter((r) => r !== "Please correct the highlighted fields.")} /> : null}
      <div className="flex items-center justify-end gap-3">
        <Link href={props.back} className="text-sm text-muted hover:underline">
          Cancel
        </Link>
        <Button type="submit" disabled={pending || props.disabled}>
          {pending ? "Sending…" : "Send email"}
        </Button>
      </div>
    </form>
  );
}
