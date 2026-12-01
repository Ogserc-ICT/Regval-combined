"use client";

import { LogOut, UserMinus, UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { GROUP_MAX, GROUP_TITLE_MAX, type ConversationView, type StaffOption } from "@/lib/messages";
import type { ActionResult } from "@/server/errors";
import { addGroupMembersAction, leaveGroupAction, removeGroupMemberAction, renameGroupAction } from "./actions";
import { Avatar } from "./avatar";
import { Dialog, StaffPicker } from "./new-conversation";

const failure = (res: Extract<ActionResult<unknown>, { ok: false }>) =>
  [...res.reasons.filter((r) => !r.startsWith("Please correct")), ...Object.values(res.fieldErrors).flat()].join(" ");

/**
 * A group's name and people. Its creator, or an admin, renames it and adds or removes people;
 * anyone in it may leave. Every change is written into the conversation as a line.
 */
export function GroupSettingsDialog({
  meId,
  conversation: c,
  staff,
  onClose,
  onChanged,
}: {
  meId: string;
  conversation: ConversationView;
  staff: StaffOption[];
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(c.title ?? "");
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const inGroup = c.members.filter((m) => !m.left);
  const inIds = new Set(inGroup.map((m) => m.userId));
  const addable = staff.filter((s) => !inIds.has(s.id));

  function run(fn: () => Promise<ActionResult<unknown>>, after?: () => void) {
    setError(null);
    start(async () => {
      const res = await fn();
      if (!res.ok) {
        setError(failure(res));
        return;
      }
      await onChanged();
      after?.();
      router.refresh();
    });
  }

  if (adding) {
    return (
      <Dialog
        title="Add people"
        onClose={() => setAdding(false)}
        footer={
          <div className="flex items-center justify-between gap-3">
            {error ? <p className="text-xs text-danger" role="alert">{error}</p> : <p className="text-xs text-muted">{chosen.length ? `${chosen.length} chosen` : "Choose who to add."}</p>}
            <button
              type="button"
              disabled={!chosen.length || pending}
              onClick={() =>
                run(
                  () => addGroupMembersAction(c.id, chosen),
                  () => {
                    setChosen([]);
                    setAdding(false);
                  },
                )
              }
              className="inline-flex h-9 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-text hover:bg-accent-strong disabled:opacity-50"
            >
              {pending ? "Adding…" : "Add"}
            </button>
          </div>
        }
      >
        <StaffPicker staff={addable} chosen={chosen} onToggle={(id) => setChosen((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]))} max={GROUP_MAX - inGroup.length} />
      </Dialog>
    );
  }

  return (
    <Dialog title="Group" onClose={onClose}>
      <div className="flex-1 overflow-y-auto overscroll-contain">
        <div className="border-b border-border px-4 py-3">
          {c.canManage ? (
            <form
              data-live-ignore=""
              onSubmit={(e) => {
                e.preventDefault();
                run(() => renameGroupAction(c.id, title));
              }}
              className="flex items-end gap-2"
            >
              <label className="flex flex-1 flex-col gap-1 text-xs font-medium">
                Group name
                <input
                  value={title}
                  maxLength={GROUP_TITLE_MAX}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="No name: the members' names are shown"
                  className="h-9 rounded-lg border border-border bg-bg-subtle px-3 text-sm font-normal placeholder:text-faint focus:border-focus focus:outline-none"
                />
              </label>
              <button type="submit" disabled={pending || title.trim() === (c.title ?? "")} className="h-9 rounded-lg border border-border bg-surface-2 px-3 text-sm font-medium hover:bg-surface-hover disabled:opacity-50">
                Rename
              </button>
            </form>
          ) : (
            <p className="text-sm font-medium">{c.displayTitle}</p>
          )}
        </div>

        <div className="flex items-center justify-between px-4 pb-1 pt-3">
          <p className="text-xs font-medium uppercase tracking-wide text-faint">
            {inGroup.length} {inGroup.length === 1 ? "person" : "people"}
          </p>
          {c.canManage && inGroup.length < GROUP_MAX ? (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-info hover:bg-surface-hover">
              <UserPlus className="h-3.5 w-3.5" /> Add people
            </button>
          ) : null}
        </div>
        <ul className="pb-2">
          {inGroup.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 px-4 py-2">
              <Avatar name={m.name} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm">
                {m.name}
                {m.userId === meId ? <span className="text-faint"> (you)</span> : null}
                {m.userId === c.createdById ? <span className="text-faint"> · started the group</span> : null}
                {!m.active ? <span className="text-warn"> · inactive</span> : null}
              </span>
              {c.canManage && m.userId !== meId ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => window.confirm(`Remove ${m.name} from the group? They keep what was said until now.`) && run(() => removeGroupMemberAction(c.id, m.userId))}
                  title={`Remove ${m.name}`}
                  aria-label={`Remove ${m.name}`}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-faint hover:bg-danger-soft hover:text-danger"
                >
                  <UserMinus className="h-4 w-4" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {c.members.some((m) => m.left) ? (
          <p className="border-t border-border px-4 py-2 text-xs text-faint">
            No longer in the group: {c.members.filter((m) => m.left).map((m) => m.name).join(", ")}
          </p>
        ) : null}
      </div>
      <div className="border-t border-border px-4 py-3">
        {error ? <p className="mb-2 text-xs text-danger" role="alert">{error}</p> : null}
        {c.me.member && !c.me.left ? (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              window.confirm("Leave this group? You will still be able to read what was said until now.") &&
              run(() => leaveGroupAction(c.id), onClose)
            }
            className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium text-danger hover:bg-danger-soft"
          >
            <LogOut className="h-4 w-4" /> Leave group
          </button>
        ) : (
          <p className="text-xs text-muted">{c.readOnlyReason}</p>
        )}
      </div>
    </Dialog>
  );
}
