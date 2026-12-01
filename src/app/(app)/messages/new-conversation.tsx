"use client";

import { Check, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { conversationHref, GROUP_MAX, GROUP_TITLE_MAX, type StaffOption } from "@/lib/messages";
import { createGroupAction, startDirectAction } from "./actions";
import { Avatar } from "./avatar";

/** A dialog shell shared by the Messages screens. */
export function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="animate-fade-in absolute inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div className="animate-fade-in relative flex max-h-[min(40rem,92dvh)] w-full flex-col overflow-hidden rounded-t-xl border border-border bg-surface shadow-2xl sm:max-w-md sm:rounded-xl">
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <p className="text-sm font-semibold">{title}</p>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-text">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
        {footer ? <div className="border-t border-border px-4 py-3">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/** Pick people from the staff list. */
export function StaffPicker({ staff, chosen, onToggle, max }: { staff: StaffOption[]; chosen: string[]; onToggle: (id: string) => void; max?: number }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? staff.filter((s) => s.name.toLowerCase().includes(needle) || s.roles.toLowerCase().includes(needle)) : staff;
  return (
    <>
      <div className="border-b border-border px-4 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <input
            autoFocus
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search staff by name or role"
            aria-label="Search staff"
            className="h-9 w-full rounded-lg border border-border bg-bg-subtle pl-8 pr-2 text-sm placeholder:text-faint focus:border-focus focus:outline-none"
          />
        </div>
      </div>
      <ul className="min-h-40 flex-1 overflow-y-auto overscroll-contain py-1" aria-label="Staff">
        {shown.length === 0 ? <li className="px-4 py-6 text-center text-sm text-faint">{staff.length ? "Nobody matches." : "There is nobody else on the staff list yet."}</li> : null}
        {shown.map((s) => {
          const on = chosen.includes(s.id);
          const full = !on && max !== undefined && chosen.length >= max;
          return (
            <li key={s.id}>
              <button
                type="button"
                disabled={full}
                onClick={() => onToggle(s.id)}
                aria-pressed={on}
                className={cn("flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-surface-hover disabled:opacity-40", on && "bg-accent-soft/60")}
              >
                <Avatar name={s.name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{s.name}</span>
                  <span className="block truncate text-xs text-faint">{s.roles || "No roles"}</span>
                </span>
                <span className={cn("flex h-5 w-5 items-center justify-center rounded-md border", on ? "border-accent bg-accent text-accent-text" : "border-border-strong")}>
                  {on ? <Check className="h-3.5 w-3.5" /> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** One person: a direct chat. Two or more: a group, with an optional name. */
export function NewConversationDialog({ staff, onClose }: { staff: StaffOption[]; onClose: () => void }) {
  const router = useRouter();
  const [chosen, setChosen] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const group = chosen.length > 1;

  function toggle(id: string) {
    setError(null);
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  }

  function go() {
    start(async () => {
      const res = group ? await createGroupAction(title, chosen) : await startDirectAction(chosen[0]);
      if (!res.ok) {
        setError([...res.reasons.filter((r) => !r.startsWith("Please correct")), ...Object.values(res.fieldErrors).flat()].join(" "));
        return;
      }
      onClose();
      router.push(conversationHref(res.data));
    });
  }

  const names = chosen.map((id) => staff.find((s) => s.id === id)?.name ?? "").filter(Boolean);

  return (
    <Dialog
      title="New message"
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {group ? (
            <label className="flex flex-col gap-1 text-xs font-medium">
              Group name (optional)
              <input
                value={title}
                maxLength={GROUP_TITLE_MAX}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={names.slice(0, 3).join(", ")}
                className="h-9 rounded-lg border border-border bg-bg-subtle px-3 text-sm font-normal placeholder:text-faint focus:border-focus focus:outline-none"
              />
            </label>
          ) : null}
          {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-xs text-muted">{chosen.length ? `${names.join(", ")}` : "Choose one person, or several for a group."}</p>
            <button
              type="button"
              onClick={go}
              disabled={!chosen.length || pending}
              className="inline-flex h-9 shrink-0 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-text hover:bg-accent-strong disabled:opacity-50"
            >
              {pending ? "Opening…" : group ? `Start group (${chosen.length + 1})` : "Message"}
            </button>
          </div>
        </div>
      }
    >
      <StaffPicker staff={staff} chosen={chosen} onToggle={toggle} max={GROUP_MAX - 1} />
    </Dialog>
  );
}
