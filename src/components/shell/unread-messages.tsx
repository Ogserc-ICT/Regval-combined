"use client";

import { MessageSquare } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { away, chime, claimAlert, popUp, unlockAudio } from "@/lib/alerts";
import { cn } from "@/lib/cn";
import { conversationHref } from "@/lib/messages";
import { PULSE_EVENT, type Pulse } from "@/lib/pulse";

const ALERTED_KEY = "ogserc:last-message-alerted";

/** Fired by the Messages screen: { conversationId } it has open and visible (or null). */
export const OPEN_CONVERSATION_EVENT = "ogserc:open-conversation";
let openConversation: string | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(OPEN_CONVERSATION_EVENT, (e) => {
    openConversation = (e as CustomEvent<string | null>).detail;
  });
}

const UnreadContext = createContext(0);
export const useUnreadMessages = () => useContext(UnreadContext);

/**
 * Unread messages for the sidebar, the menu and the header (docs/PLAN.md §11l, 12a). Reacts to
 * each pulse: updates the count, and for a new message chimes and (when the tab is not being
 * looked at) pops up the sender and first line. Never for the person's own messages, a muted
 * conversation, or the conversation open in front of them. With several tabs, only one alerts.
 */
export function UnreadMessagesProvider({ initial, sound, children }: { initial: number; sound: boolean; children: ReactNode }) {
  const router = useRouter();
  const [unread, setUnread] = useState(initial);
  const lastId = useRef<number | null>(null);
  const soundRef = useRef(sound);
  useEffect(() => {
    soundRef.current = sound;
  }, [sound]);

  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true, capture: true });
    window.addEventListener("keydown", unlock, { once: true, capture: true });
    const onPulse = (e: Event) => {
      const { msgs } = (e as CustomEvent<Pulse>).detail;
      if (!msgs) return;
      setUnread(msgs.unread);
      const n = msgs.newest;
      const first = lastId.current === null;
      if (n) {
        if (lastId.current !== null && n.id <= lastId.current) return;
        lastId.current = n.id;
      } else if (first) lastId.current = 0;
      // The first poll after a page loads is the starting point, not news.
      if (!n || first) return;
      const looking = !away() && openConversation === n.conversationId;
      if (looking || !claimAlert(ALERTED_KEY, String(n.id))) return;
      if (soundRef.current) chime("message");
      if (away()) popUp(n.title, n.preview || "New message", `msg-${n.id}`, () => router.push(conversationHref(n.conversationId)));
    };
    window.addEventListener(PULSE_EVENT, onPulse);
    return () => {
      window.removeEventListener(PULSE_EVENT, onPulse);
      window.removeEventListener("pointerdown", unlock, { capture: true });
      window.removeEventListener("keydown", unlock, { capture: true });
    };
  }, [router]);

  return <UnreadContext.Provider value={unread}>{children}</UnreadContext.Provider>;
}

export function UnreadBadge({ className }: { className?: string }) {
  const unread = useUnreadMessages();
  if (!unread) return null;
  return (
    <span
      className={cn("tabular inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white", className)}
      aria-label={`${unread} unread`}
    >
      {unread > 99 ? "99+" : unread}
    </span>
  );
}

/** The header's Messages button, beside the bell. */
export function MessagesButton() {
  const unread = useUnreadMessages();
  return (
    <Link
      href="/messages"
      aria-label={unread ? `Messages: ${unread} unread` : "Messages"}
      title={unread ? `${unread} unread` : "Messages"}
      className={cn(
        "relative inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
        unread ? "bg-info-soft text-info ring-1 ring-inset ring-info/40 hover:bg-info/20" : "text-muted hover:bg-surface-hover hover:text-text",
      )}
    >
      <MessageSquare className="h-4 w-4" />
      <UnreadBadge className="absolute -right-1 -top-1 ring-2 ring-bg" />
    </Link>
  );
}
