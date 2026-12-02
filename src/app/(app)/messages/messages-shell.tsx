"use client";

import { BellOff, MessageSquarePlus, Search } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { LIST_STALE_EVENT, type ConversationSummary, type MessagesPage, type StaffOption } from "@/lib/messages";
import { listStamp } from "@/lib/messages-format";
import { Avatar } from "./avatar";
import { PULSE_EVENT, type Pulse } from "@/lib/pulse";
import { ConversationPane, type Storage } from "./conversation-pane";
import { NewConversationDialog } from "./new-conversation";


/**
 * Messages (docs/PLAN.md §11l, 12a): the list of the person's conversations on the left, the open
 * one on the right. On a phone, the list and the conversation are separate screens.
 */
export function MessagesShell({
  meId,
  initialList,
  staff,
  open,
  storage = null,
}: {
  storage?: Storage;
  meId: string;
  initialList: ConversationSummary[];
  staff: StaffOption[];
  open: MessagesPage | null;
}) {
  const [list, setList] = useState(initialList);
  const [filter, setFilter] = useState("");
  const [dialog, setDialog] = useState(false);
  const seen = useRef<string>("");
  const openId = open?.conversation.id ?? null;

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/messages", { cache: "no-store", headers: { accept: "application/json" } });
      if (res.ok) setList(((await res.json()) as { items: ConversationSummary[] }).items);
    } catch {
      // Offline: the next change tries again.
    }
  }, []);

  // Reload the list when the unread messages change (someone wrote), or the open conversation moved.
  useEffect(() => {
    const onPulse = (e: Event) => {
      const m = (e as CustomEvent<Pulse>).detail.msgs;
      if (!m) return;
      const key = `${m.unread}:${m.newest?.id ?? 0}`;
      if (seen.current && seen.current !== key) void reload();
      seen.current = key;
    };
    const onStale = () => void reload();
    window.addEventListener(PULSE_EVENT, onPulse);
    window.addEventListener(LIST_STALE_EVENT, onStale);
    return () => {
      window.removeEventListener(PULSE_EVENT, onPulse);
      window.removeEventListener(LIST_STALE_EVENT, onStale);
    };
  }, [reload]);

  const q = filter.trim().toLowerCase();
  const shown = q ? list.filter((c) => c.displayTitle.toLowerCase().includes(q) || c.others.some((o) => o.toLowerCase().includes(q))) : list;

  return (
    <div className="-mx-4 -my-5 flex h-[calc(100dvh-3.5rem-2.75rem)] min-h-[26rem] overflow-hidden border-border bg-surface md:mx-0 md:my-0 md:h-[calc(100dvh-3.5rem-2.75rem-4rem)] md:rounded-xl md:border md:shadow-card">
      {/* The list */}
      <aside className={cn("flex w-full flex-col border-border md:w-80 md:shrink-0 md:border-r", openId && "max-md:hidden")}>
        <div className="flex items-center gap-2 border-b border-border px-3 py-3">
          <h1 className="flex-1 pl-1 text-base font-semibold">Messages</h1>
          <button
            type="button"
            onClick={() => setDialog(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-xs font-medium text-accent-text hover:bg-accent-strong"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" /> New
          </button>
        </div>
        <div className="border-b border-border px-3 py-2">
          <form role="search" onSubmit={(e) => e.preventDefault()} className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Find a conversation"
              aria-label="Find a conversation"
              className="h-8 w-full rounded-lg border border-border bg-bg-subtle pl-8 pr-2 text-sm placeholder:text-faint focus:border-focus focus:outline-none"
            />
          </form>
        </div>
        <ul className="flex-1 overflow-y-auto overscroll-contain" aria-label="Conversations">
          {shown.length === 0 ? (
            <li className="px-4 py-10 text-center text-sm text-faint">
              {list.length === 0 ? (
                <>
                  No conversations yet.
                  <br />
                  <button type="button" onClick={() => setDialog(true)} className="mt-2 font-medium text-info hover:underline">
                    Start one
                  </button>
                </>
              ) : (
                "No conversation matches."
              )}
            </li>
          ) : (
            shown.map((c) => (
              <li key={c.id}>
                <Link
                  href={c.href}
                  aria-current={c.id === openId ? "page" : undefined}
                  className={cn(
                    "flex gap-3 border-b border-border/50 px-3 py-3 transition-colors",
                    c.id === openId ? "bg-accent-soft" : "hover:bg-surface-hover",
                  )}
                >
                  <Avatar name={c.displayTitle} group={c.kind === "group"} discussion={c.kind === "submission"} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cn("flex-1 truncate text-sm", c.unread ? "font-semibold text-text" : "font-medium text-text")}>{c.displayTitle}</span>
                      {c.last ? <span className={cn("shrink-0 text-[11px]", c.unread ? "font-medium text-info" : "text-faint")}>{listStamp(c.last.createdAt)}</span> : null}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={cn("flex-1 truncate text-xs", c.unread ? "text-text" : "text-muted")}>
                        {c.left ? <span className="italic">You left · </span> : null}
                        {lastLine(c)}
                      </span>
                      {c.muted ? <BellOff className="h-3 w-3 shrink-0 text-faint" aria-label="Muted" /> : null}
                      {c.unread ? (
                        <span className="tabular inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-info px-1 text-[10px] font-semibold text-white">
                          {c.unread > 99 ? "99+" : c.unread}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </Link>
              </li>
            ))
          )}
        </ul>
        <p className="border-t border-border px-3 py-2 text-[11px] leading-snug text-faint">Messages are kept as records of the Commission. Admins can read every conversation.</p>
      </aside>

      {/* The conversation */}
      <section className={cn("flex min-w-0 flex-1 flex-col", !openId && "max-md:hidden")}>
        {open ? (
          <ConversationPane key={open.conversation.id} meId={meId} initial={open} staff={staff} storage={storage} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
              <MessageSquarePlus className="h-5 w-5" />
            </span>
            <p className="text-sm font-medium">Choose a conversation, or start a new one</p>
            <p className="max-w-sm text-xs text-muted">Message one colleague, or start a group. Everyone on the staff list can be messaged. Discussions you follow on Register entries and own-use notifications are listed here too.</p>
            <button
              type="button"
              onClick={() => setDialog(true)}
              className="mt-1 inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-text hover:bg-accent-strong"
            >
              New message
            </button>
          </div>
        )}
      </section>

      {dialog ? <NewConversationDialog staff={staff} onClose={() => setDialog(false)} /> : null}
    </div>
  );
}

function lastLine(c: ConversationSummary): string {
  if (!c.last) return c.kind === "group" ? c.others.join(", ") : "No messages yet";
  if (c.last.kind === "system") return c.last.body ?? "";
  const who = c.last.mine ? "You: " : c.kind !== "direct" ? `${c.last.senderName.split(" ")[0]}: ` : "";
  return who + (c.last.body === null ? "Message deleted" : c.last.body.replace(/\s+/g, " "));
}
