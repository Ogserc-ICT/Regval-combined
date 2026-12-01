"use client";

import { Settings2, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ConversationView, StaffOption } from "@/lib/messages";
import { deleteMessageAction } from "../../../messages/actions";
import { GroupSettingsDialog } from "../../../messages/group-settings";

/** Hide a message, with a reason (audited). The text stays and is still shown here. */
export function AdminDeleteMessage({ id, sender }: { id: number; sender: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  function go() {
    const reason = window.prompt(`Delete this message from ${sender}? Everyone in the conversation will see “Message deleted”. The text is kept and the deletion is recorded in the audit log.\n\nReason:`);
    if (reason === null) return;
    start(async () => {
      const res = await deleteMessageAction(id, reason);
      if (!res.ok) window.alert([...res.reasons, ...Object.values(res.fieldErrors).flat()].filter((r) => !r.startsWith("Please correct")).join("\n"));
      else router.refresh();
    });
  }
  return (
    <button type="button" onClick={go} disabled={pending} className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-faint hover:bg-danger-soft hover:text-danger">
      <Trash2 className="h-3 w-3" /> {pending ? "Deleting…" : "Delete"}
    </button>
  );
}

export function AdminGroupButton({ meId, conversation, staff }: { meId: string; conversation: ConversationView; staff: StaffOption[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 text-sm font-medium hover:bg-surface-hover">
        <Settings2 className="h-4 w-4" /> Group name and people
      </button>
      {open ? <GroupSettingsDialog meId={meId} conversation={conversation} staff={staff} onClose={() => setOpen(false)} onChanged={() => router.refresh()} /> : null}
    </>
  );
}
