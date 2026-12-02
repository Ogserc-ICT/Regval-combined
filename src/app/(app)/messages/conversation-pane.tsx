"use client";

import { upload, uploadPresigned } from "@vercel/blob/client";
import { ArrowLeft, Bell, BellOff, CornerUpLeft, Eye, EyeOff, FileText, Paperclip, Pencil, SendHorizontal, Settings2, Trash2, X } from "lucide-react";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { cn } from "@/lib/cn";
import { MessageText } from "@/components/message-text";
import { formatBytes, MESSAGE_ACCEPT, MESSAGE_FILE_MAX_BYTES, MESSAGE_FILES_MAX, messageFileProblems, messageFileType, messageUploadPathname } from "@/domain/files";
import { EDIT_WINDOW_MS, LIST_STALE_EVENT, MESSAGE_MAX, messageFileHref, type AttachmentRef, type ConversationView, type MentionItem, type MessageFileItem, type MessageChanges, type MessageItem, type MessagesPage, type StaffOption } from "@/lib/messages";
import { matchPeople, mentionAtCaret } from "@/lib/message-text";
import type { ActionResult } from "@/server/errors";
import { clock, dayLabel, fullStamp, lagosDayKey } from "@/lib/messages-format";
import { PULSE_NOW_EVENT } from "@/lib/pulse";
import { OPEN_CONVERSATION_EVENT } from "@/components/shell/unread-messages";
import { deleteMessageAction, editMessageAction, followDiscussionAction, markConversationReadAction, sendMessageAction, setConversationMutedAction } from "./actions";
import { Avatar } from "./avatar";
import { GroupSettingsDialog } from "./group-settings";


const POLL_MS = 2000;

export const failure = (res: { reasons: string[]; fieldErrors: Record<string, string[]> }) =>
  [...res.reasons.filter((r) => !r.startsWith("Please correct")), ...Object.values(res.fieldErrors).flat()].join(" ");

function merge(list: MessageItem[], incoming: MessageItem[]): MessageItem[] {
  if (!incoming.length) return list;
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) {
    const had = byId.get(m.id);
    if (!had || had.rev <= m.rev) byId.set(m.id, m);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/**
 * One conversation: polled every 2 s while visible, read as it is seen, written to from the composer.
 * A record's discussion (12b) uses it too, inside the record's page, with Follow in place of the group settings.
 */
/** How the private Blob store is connected (null: not set up, so no attachments). */
export type Storage = "token" | "oidc" | null;

export function ConversationPane({ meId, initial, staff, storage = null }: { meId: string; initial: MessagesPage; staff: StaffOption[]; storage?: Storage }) {
  const id = initial.conversation.id;
  const [conv, setConv] = useState<ConversationView>(initial.conversation);
  const [items, setItems] = useState<MessageItem[]>(initial.messages);
  const [hasOlder, setHasOlder] = useState(initial.hasOlder);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageItem | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const rev = useRef(initial.rev);
  const readUpTo = useRef(initial.conversation.me.lastReadMessageId);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const keepFromBottom = useRef<number | null>(null);

  // ------------------------------------------------ polling
  const poll = useCallback(async () => {
    try {
      const res = await fetch(`/api/messages/${id}?since=${rev.current}`, { cache: "no-store", headers: { accept: "application/json" } });
      if (!res.ok) return;
      const ch = (await res.json()) as MessageChanges;
      setConv(ch.conversation);
      if (ch.messages.length) {
        setItems((list) => merge(list, ch.messages));
        window.dispatchEvent(new Event(LIST_STALE_EVENT));
      }
      rev.current = Math.max(rev.current, ch.rev);
    } catch {
      // Offline or a deploy in progress: the next tick tries again.
    }
  }, [id]);

  useEffect(() => {
    let busy = false;
    const tick = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      await poll();
      busy = false;
    };
    const timer = window.setInterval(tick, POLL_MS);
    const clockTimer = window.setInterval(() => setNow(Date.now()), 30_000);
    const announce = () => window.dispatchEvent(new CustomEvent(OPEN_CONVERSATION_EVENT, { detail: document.visibilityState === "visible" ? id : null }));
    const onVisible = () => {
      announce();
      if (document.visibilityState === "visible") void tick();
    };
    announce();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(clockTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.dispatchEvent(new CustomEvent(OPEN_CONVERSATION_EVENT, { detail: null }));
    };
  }, [id, poll]);

  // ------------------------------------------------ reading
  const lastId = items.length ? items[items.length - 1].id : 0;
  useEffect(() => {
    if (!conv.me.member || conv.me.left || lastId <= readUpTo.current) return;
    const mark = () => {
      if (document.visibilityState !== "visible" || lastId <= readUpTo.current) return;
      readUpTo.current = lastId;
      void markConversationReadAction(id, lastId).then(() => window.dispatchEvent(new Event(PULSE_NOW_EVENT)));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [id, lastId, conv.me.member, conv.me.left]);

  // ------------------------------------------------ scrolling
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keepFromBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  async function loadOlder() {
    if (!items.length || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await fetch(`/api/messages/${id}?before=${items[0].id}`, { cache: "no-store" });
      if (res.ok) {
        const pageData = (await res.json()) as MessagesPage;
        const el = scroller.current;
        keepFromBottom.current = el ? el.scrollHeight - el.scrollTop : null;
        setItems((list) => merge(list, pageData.messages));
        setHasOlder(pageData.hasOlder);
      }
    } finally {
      setLoadingOlder(false);
    }
  }

  // ------------------------------------------------ actions
  const [muting, startMute] = useTransition();
  function toggleMute() {
    const next = !conv.me.muted;
    startMute(async () => {
      const res = await setConversationMutedAction(id, next);
      if (res.ok) setConv((c) => ({ ...c, me: { ...c.me, muted: next } }));
      else setError(failure(res));
    });
  }

  const discussion = conv.kind === "submission";
  const following = conv.me.member && !conv.me.left;
  const [followPending, startFollow] = useTransition();
  function toggleFollow() {
    const subject = conv.subject;
    if (!subject) return;
    startFollow(async () => {
      const res = await followDiscussionAction(subject.type, subject.id, !following);
      if (!res.ok) setError(failure(res));
      else {
        await poll();
        window.dispatchEvent(new Event(PULSE_NOW_EVENT));
      }
    });
  }

  async function remove(m: MessageItem) {
    if (!window.confirm("Delete this message? Everyone in the conversation will see “Message deleted”.")) return;
    const res = await deleteMessageAction(m.id);
    if (!res.ok) setError(failure(res));
    else await poll();
  }

  const others = conv.members.filter((m) => m.userId !== meId);
  const isGroup = conv.kind === "group";
  const followers = conv.members.filter((m) => !m.left).length;
  const subtitle = discussion
    ? `${following ? "You follow this discussion" : "You do not follow this discussion"} · ${followers} ${followers === 1 ? "person follows" : "people follow"} it`
    : isGroup
    ? `${conv.members.filter((m) => !m.left).length} people: ${conv.members.filter((m) => !m.left).map((m) => (m.userId === meId ? "you" : m.name)).join(", ")}`
    : others[0] && !others[0].active
      ? "Account not active"
      : "Direct message";

  // "Seen" under my latest message: in a direct chat, by the other person; in a group, by whom.
  const myLast = [...items].reverse().find((m) => m.senderId === meId && m.kind === "text" && !m.deleted);
  const seenBy = myLast && !discussion ? others.filter((o) => !o.left && o.lastReadMessageId >= myLast.id).map((o) => o.name.split(" ")[0]) : [];

  const nameColour = useMemo(() => {
    const palette = ["text-accent", "text-info", "text-warn", "text-danger"];
    const map = new Map<string, string>();
    conv.members.forEach((m, i) => map.set(m.userId, palette[i % palette.length]));
    return map;
  }, [conv.members]);

  // Who can be @mentioned: in a discussion, any active member of staff; elsewhere, the people in the conversation.
  const mentionable = useMemo<MentionItem[]>(
    () => (discussion
        ? staff.map((p) => ({ id: p.id, name: p.name }))
        : conv.members.filter((m) => m.userId !== meId && !m.left && m.active).map((m) => ({ id: m.userId, name: m.name }))),
    [discussion, staff, conv.members, meId],
  );

  return (
    <>
      {/* Header */}
      <div className="flex items-center gap-3 border-b border-border px-3 py-2.5 sm:px-4">
        {discussion ? null : (
          <Link href="/messages" className="-ml-1 inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-hover md:hidden" aria-label="Back to conversations">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        )}
        <Avatar name={conv.displayTitle} group={isGroup} discussion={discussion} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{discussion ? "Discussion" : conv.displayTitle}</h2>
          <p className="truncate text-xs text-faint">{subtitle}</p>
        </div>
        {discussion && conv.subject ? <FollowButton following={following} pending={followPending} onClick={toggleFollow} /> : null}
        {conv.me.member && !conv.me.left ? (
          <button
            type="button"
            onClick={toggleMute}
            disabled={muting}
            aria-pressed={conv.me.muted}
            title={conv.me.muted ? "Muted: no sound or pop-up. Click to unmute." : "Mute: no sound or pop-up for this conversation"}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-text"
          >
            {conv.me.muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
            <span className="sr-only">{conv.me.muted ? "Unmute" : "Mute"}</span>
          </button>
        ) : null}
        {isGroup ? (
          <button type="button" onClick={() => setSettings(true)} title="Group: name and people" className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-text">
            <Settings2 className="h-4 w-4" />
            <span className="sr-only">Group settings</span>
          </button>
        ) : null}
      </div>

      {/* Messages */}
      <div ref={scroller} onScroll={onScroll} className="flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5" aria-live="polite" aria-relevant="additions">
        {hasOlder ? (
          <div className="mb-3 flex justify-center">
            <button type="button" onClick={loadOlder} disabled={loadingOlder} className="rounded-full border border-border px-3 py-1 text-xs text-muted hover:bg-surface-hover hover:text-text">
              {loadingOlder ? "Loading…" : "Load earlier messages"}
            </button>
          </div>
        ) : null}
        {items.length === 0 ? <p className="py-10 text-center text-sm text-faint">{discussion ? "No messages yet. Anyone who can open this record can read and post here." : "No messages yet. Say hello."}</p> : null}
        {items.map((m, i) => {
          const prev = items[i - 1];
          const newDay = !prev || lagosDayKey(prev.createdAt) !== lagosDayKey(m.createdAt);
          const mine = m.senderId === meId;
          const firstOfRun = newDay || !prev || prev.senderId !== m.senderId || prev.kind !== m.kind || Date.parse(m.createdAt) - Date.parse(prev.createdAt) > 5 * 60_000;
          return (
            <Fragment key={m.id}>
              {newDay ? (
                <div className="my-3 flex items-center gap-3 text-[11px] font-medium text-faint" role="separator">
                  <span className="h-px flex-1 bg-border" />
                  {dayLabel(m.createdAt)}
                  <span className="h-px flex-1 bg-border" />
                </div>
              ) : null}
              {m.kind === "system" ? (
                <p className="my-2 text-center text-xs text-faint">
                  {m.body} <span className="tabular">· {clock(m.createdAt)}</span>
                </p>
              ) : editing === m.id ? (
                <EditBox
                  message={m}
                  onDone={(updated) => {
                    setEditing(null);
                    if (updated) setItems((list) => merge(list, [updated]));
                  }}
                />
              ) : (
                <Bubble
                  m={m}
                  mine={mine}
                  meId={meId}
                  showName={(isGroup || discussion) && !mine && firstOfRun}
                  nameClass={nameColour.get(m.senderId)}
                  spaced={firstOfRun}
                  canAct={!conv.readOnly}
                  canEdit={mine && !m.deleted && !conv.readOnly && now - Date.parse(m.createdAt) <= EDIT_WINDOW_MS}
                  onReply={() => setReplyTo(m)}
                  onEdit={() => setEditing(m.id)}
                  onDelete={() => remove(m)}
                />
              )}
              {myLast && m.id === myLast.id && seenBy.length ? (
                <p className="mt-0.5 text-right text-[11px] text-faint">{isGroup ? `Seen by ${seenBy.join(", ")}` : "Seen"}</p>
              ) : null}
            </Fragment>
          );
        })}
      </div>

      {/* Composer */}
      {error ? (
        <div className="flex items-start gap-2 border-t border-danger/30 bg-danger-soft px-4 py-2 text-xs text-danger" role="alert">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      {conv.readOnly ? (
        <p className="border-t border-border bg-bg-subtle px-4 py-3 text-center text-xs text-muted">{conv.readOnlyReason}</p>
      ) : (
        <Composer
          onSend={(text, replyToId, files) => sendMessageAction(id, text, replyToId, files)}
          storage={storage}
          folder={async () => id}
          mentionable={mentionable}
          hint={discussion ? "Write to everyone on this record. Type @ to mention someone." : undefined}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSent={(m) => {
            setReplyTo(null);
            setError(null);
            stickToBottom.current = true;
            readUpTo.current = Math.max(readUpTo.current, m.id);
            setItems((list) => merge(list, [m]));
            window.dispatchEvent(new Event(LIST_STALE_EVENT));
          }}
          onError={setError}
        />
      )}

      {settings ? <GroupSettingsDialog meId={meId} conversation={conv} staff={staff} onClose={() => setSettings(false)} onChanged={poll} /> : null}
    </>
  );
}

export function FollowButton({ following, pending, onClick }: { following: boolean; pending: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      aria-pressed={following}
      title={following ? "You are told about new messages here. Click to stop." : "Be told about new messages here: unread count, sound and pop-up"}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium disabled:opacity-50",
        following ? "border-border text-muted hover:bg-surface-hover hover:text-text" : "border-accent/50 bg-accent-soft text-accent hover:bg-accent/20",
      )}
    >
      {following ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      {following ? "Unfollow" : "Follow"}
    </button>
  );
}

function Bubble({
  m,
  meId,
  mine,
  showName,
  nameClass,
  spaced,
  canAct,
  canEdit,
  onReply,
  onEdit,
  onDelete,
}: {
  m: MessageItem;
  meId: string;
  mine: boolean;
  showName: boolean;
  nameClass?: string;
  spaced: boolean;
  canAct: boolean;
  canEdit: boolean;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={cn("group flex", mine ? "justify-end" : "justify-start", spaced ? "mt-3" : "mt-0.5")}>
      <div className={cn("flex max-w-[85%] items-end gap-1 sm:max-w-[70%]", mine && "flex-row-reverse")}>
        <div
          className={cn(
            "min-w-0 rounded-2xl px-3 py-2 text-sm",
            m.deleted ? "border border-dashed border-border bg-transparent text-faint" : mine ? "bg-accent text-accent-text" : "bg-surface-2 text-text ring-1 ring-inset ring-border",
            mine ? "rounded-br-md" : "rounded-bl-md",
          )}
        >
          {showName ? <p className={cn("mb-0.5 text-xs font-semibold", nameClass)}>{m.senderName}</p> : null}
          {m.replyTo && !m.deleted ? (
            <div className={cn("mb-1.5 rounded-lg border-l-2 px-2 py-1 text-xs", mine ? "border-accent-text/60 bg-black/10" : "border-accent bg-bg-subtle")}>
              <p className="font-semibold">{m.replyTo.senderName}</p>
              <p className="line-clamp-2 opacity-80">{m.replyTo.body ?? "Message deleted"}</p>
            </div>
          ) : null}
          {m.deleted ? (
            <p className="italic">Message deleted{m.deletedByName && m.deletedByName !== m.senderName ? ` by ${m.deletedByName}` : ""}</p>
          ) : (
            <>
              {m.files.length ? <FileList files={m.files} mine={mine} /> : null}
              {m.body ? <MessageText body={m.body} links={m.links} mentions={m.mentions} meId={meId} onAccent={mine} className={m.files.length ? "mt-1.5" : undefined} /> : null}
            </>
          )}
          <p className={cn("mt-0.5 text-right text-[10px] tabular", mine && !m.deleted ? "text-accent-text/70" : "text-faint")} title={fullStamp(m.createdAt)}>
            {m.editedAt && !m.deleted ? <span title={`Edited ${fullStamp(m.editedAt)}`}>edited · </span> : null}
            {clock(m.createdAt)}
          </p>
        </div>
        {canAct && !m.deleted ? (
          <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100">
            <IconButton label="Reply" onClick={onReply}>
              <CornerUpLeft className="h-3.5 w-3.5" />
            </IconButton>
            {canEdit ? (
              <IconButton label="Edit (within 10 minutes of sending)" onClick={onEdit}>
                <Pencil className="h-3.5 w-3.5" />
              </IconButton>
            ) : null}
            {mine ? (
              <IconButton label="Delete" onClick={onDelete}>
                <Trash2 className="h-3.5 w-3.5" />
              </IconButton>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-faint hover:bg-surface-hover hover:text-text">
      {children}
    </button>
  );
}

function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [ref, value]);
}

/** The message box: Enter sends, Shift+Enter is a new line, "@" offers people to mention. */
export function Composer({
  onSend,
  storage = null,
  folder,
  mentionable,
  hint,
  replyTo,
  onCancelReply,
  onSent,
  onError,
}: {
  onSend: (text: string, replyToId: number | null, files: AttachmentRef[]) => Promise<ActionResult<MessageItem>>;
  /** Attachments are offered only when the Blob store is connected. */
  storage?: Storage;
  /** The conversation the files are uploaded for (a discussion may be started for it). */
  folder?: () => Promise<string>;
  mentionable: MentionItem[];
  hint?: string;
  replyTo: MessageItem | null;
  onCancelReply: () => void;
  onSent: (m: MessageItem) => void;
  onError: (e: string) => void;
}) {
  const [body, setBody] = useState("");
  const [caret, setCaret] = useState(0);
  // The highlighted person, for the query it was chosen in (a new query starts at the top).
  const [picked, setPicked] = useState<{ query: string; i: number }>({ query: "", i: 0 });
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(ref, body);
  const canAttach = !!storage && !!folder;

  useEffect(() => {
    if (replyTo) ref.current?.focus();
  }, [replyTo]);

  function addFiles(list: FileList | File[] | null) {
    if (!canAttach || !list) return;
    const next = [...files, ...Array.from(list)];
    const problems = messageFileProblems(next.map((f) => ({ name: f.name, type: messageFileType(f.name, f.type), size: f.size })));
    if (problems.length) onError(problems.join(" "));
    setFiles(next.filter((f) => messageFileType(f.name, f.type) && f.size > 0 && f.size <= MESSAGE_FILE_MAX_BYTES).slice(0, MESSAGE_FILES_MAX));
  }

  /** Puts each chosen file in the Blob store, one at a time, showing progress. */
  async function uploadAll(): Promise<AttachmentRef[]> {
    if (!files.length || !storage || !folder) return [];
    const cid = await folder();
    const send = storage === "oidc" ? uploadPresigned : upload;
    const out: AttachmentRef[] = [];
    for (const [i, f] of files.entries()) {
      const label = files.length > 1 ? `Uploading ${i + 1} of ${files.length}` : "Uploading";
      setUploading(`${label}…`);
      const blob = await send(messageUploadPathname(cid, f.name, crypto.randomUUID().slice(0, 8)), f, {
        access: "private",
        handleUploadUrl: "/api/message-files/upload",
        clientPayload: JSON.stringify({ conversationId: cid }),
        contentType: messageFileType(f.name, f.type)!,
        multipart: f.size > 8 * 1024 * 1024,
        onUploadProgress: ({ percentage }) => setUploading(`${label}… ${Math.round(percentage)}%`),
      });
      out.push({ pathname: blob.pathname, fileName: f.name });
    }
    return out;
  }

  // The @mention being typed, and who matches it.
  const at = mentionable.length ? mentionAtCaret(body, caret) : null;
  const choices = at && at.start !== dismissedAt ? matchPeople(mentionable, at.query) : [];
  const picking = choices.length > 0;
  const query = at?.query ?? "";
  const pick = picked.query === query ? picked.i : 0;
  const setPick = (f: number | ((i: number) => number)) => setPicked({ query, i: typeof f === "function" ? f(pick) : f });

  function choose(p: MentionItem) {
    if (!at) return;
    const before = body.slice(0, at.start);
    const after = body.slice(caret).replace(/^ /, "");
    const insert = `@${p.name} `;
    const pos = before.length + insert.length;
    setBody(before + insert + after);
    setCaret(pos);
    requestAnimationFrame(() => {
      const el = ref.current;
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  }

  function send() {
    const text = body;
    if ((!text.trim() && !files.length) || pending) return;
    start(async () => {
      let refs: AttachmentRef[] = [];
      try {
        refs = await uploadAll();
      } catch (err) {
        onError(err instanceof Error && err.message ? err.message.replace(/^Vercel Blob: /, "") : "The upload failed. Check the connection and try again.");
        return;
      } finally {
        setUploading(null);
      }
      const res = await onSend(text, replyTo?.id ?? null, refs);
      if (!res.ok) {
        onError(failure(res));
        return;
      }
      setFiles([]);
      setBody("");
      setCaret(0);
      setDismissedAt(null);
      onSent(res.data);
      ref.current?.focus();
    });
  }

  const left = MESSAGE_MAX - body.length;
  return (
    <form
      id="composer"
      data-live-ignore=""
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      onDragOver={(e) => {
        if (!canAttach || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!canAttach) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
      className={cn("border-t border-border px-3 py-2.5 sm:px-4", dragging && "bg-accent-soft/40 outline-2 -outline-offset-4 outline-dashed outline-accent/60")}
    >
      {files.length ? (
        <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Files to send">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex max-w-60 items-center gap-1.5 rounded-lg border border-border bg-bg-subtle py-1 pl-2 pr-1 text-xs">
              <FileText className="h-3.5 w-3.5 shrink-0 text-faint" />
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 text-faint">{formatBytes(f.size)}</span>
              <button type="button" disabled={pending} onClick={() => setFiles((l) => l.filter((_, k) => k !== i))} aria-label={`Remove ${f.name}`} className="rounded p-0.5 text-faint hover:bg-surface-hover hover:text-text">
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {uploading ? <p className="mb-1.5 text-[11px] text-muted" role="status">{uploading}</p> : null}
      {replyTo ? (
        <div className="mb-2 flex items-start gap-2 rounded-lg border-l-2 border-accent bg-bg-subtle px-2.5 py-1.5 text-xs">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Replying to {replyTo.senderName}</p>
            <p className="truncate text-muted">{replyTo.body || (replyTo.files.length ? "A file" : "")}</p>
          </div>
          <button type="button" onClick={onCancelReply} aria-label="Cancel reply" className="text-faint hover:text-text">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      <div className="relative flex items-end gap-2">
        {picking ? (
          <ul role="listbox" aria-label="People to mention" className="absolute bottom-full left-0 z-20 mb-1.5 w-72 max-w-full overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-card">
            {choices.map((p, i) => (
              <li key={p.id} role="option" aria-selected={i === pick}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(p);
                  }}
                  onMouseEnter={() => setPick(i)}
                  className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm", i === pick ? "bg-accent-soft text-text" : "text-muted")}
                >
                  <Avatar name={p.name} size="sm" />
                  <span className="truncate">{p.name}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {canAttach ? (
          <>
            <input
              ref={picker}
              type="file"
              multiple
              accept={MESSAGE_ACCEPT}
              className="hidden"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => picker.current?.click()}
              disabled={pending || files.length >= MESSAGE_FILES_MAX}
              title={`Attach PDF, JPEG or PNG files, up to ${MESSAGE_FILES_MAX} per message, ${formatBytes(MESSAGE_FILE_MAX_BYTES)} each. You can also drop or paste them here.`}
              aria-label="Attach files"
              className="inline-flex h-10 w-9 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-hover hover:text-text disabled:opacity-40"
            >
              <Paperclip className="h-4 w-4" />
            </button>
          </>
        ) : null}
        <textarea
          ref={ref}
          name="body"
          rows={1}
          value={body}
          maxLength={MESSAGE_MAX}
          onChange={(e) => {
            setBody(e.target.value);
            setCaret(e.target.selectionStart);
            if (dismissedAt !== null && !e.target.value.includes("@")) setDismissedAt(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={(e) => {
            if (canAttach && e.clipboardData.files.length) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            if (picking) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setPick((i) => (i + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                choose(choices[Math.min(pick, choices.length - 1)]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedAt(at?.start ?? null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
            if (e.key === "Escape" && replyTo) onCancelReply();
          }}
          placeholder={hint ?? "Write a message. Enter sends, Shift+Enter for a new line, @ to mention."}
          aria-label="Message"
          aria-autocomplete="list"
          className="max-h-50 min-h-10 flex-1 resize-none rounded-xl border border-border bg-bg-subtle px-3 py-2 text-sm placeholder:text-faint focus:border-focus focus:outline-none"
        />
        <button
          type="submit"
          disabled={(!body.trim() && !files.length) || pending}
          aria-label="Send"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-text hover:bg-accent-strong disabled:opacity-40"
        >
          <SendHorizontal className="h-4 w-4" />
        </button>
      </div>
      {left < 300 ? <p className={cn("mt-1 text-right text-[11px] tabular", left < 50 ? "text-warn" : "text-faint")}>{left} characters left</p> : null}
    </form>
  );
}

function EditBox({ message, onDone }: { message: MessageItem; onDone: (m: MessageItem | null) => void }) {
  const [body, setBody] = useState(message.body ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(ref, body);
  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, []);
  function save() {
    start(async () => {
      const res = await editMessageAction(message.id, body);
      if (res.ok) onDone(res.data);
      else setError(failure(res));
    });
  }
  return (
    <div className="mt-3 flex justify-end">
      <div className="w-full max-w-[85%] rounded-2xl border border-accent/50 bg-bg-subtle p-2 sm:max-w-[70%]">
        <textarea
          ref={ref}
          value={body}
          maxLength={MESSAGE_MAX}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              save();
            }
            if (e.key === "Escape") onDone(null);
          }}
          aria-label="Edit message"
          className="w-full resize-none rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm focus:border-focus focus:outline-none"
        />
        {error ? <p className="px-1 text-xs text-danger">{error}</p> : null}
        <div className="mt-1 flex items-center justify-end gap-2">
          <span className="mr-auto px-1 text-[11px] text-faint">The earlier text is kept.</span>
          <button type="button" onClick={() => onDone(null)} className="h-7 rounded-md px-2 text-xs text-muted hover:bg-surface-hover">
            Cancel
          </button>
          <button type="button" onClick={save} disabled={pending || !body.trim()} className="h-7 rounded-md bg-accent px-3 text-xs font-medium text-accent-text hover:bg-accent-strong disabled:opacity-50">
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Files on a message: images as thumbnails, PDFs as a card. Each opens in a new tab. */
export function FileList({ files, mine }: { files: MessageFileItem[]; mine?: boolean }) {
  const images = files.filter((f) => f.contentType.startsWith("image/"));
  const others = files.filter((f) => !f.contentType.startsWith("image/"));
  return (
    <div className="flex flex-col gap-1.5">
      {images.length ? (
        <div className={cn("grid w-64 max-w-full gap-1", images.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
          {images.map((f) => (
            <a key={f.id} href={messageFileHref(f.id)} target="_blank" rel="noopener" title={`${f.name} (${formatBytes(f.size)})`} className="block overflow-hidden rounded-lg bg-black/10">
              {/* eslint-disable-next-line @next/next/no-img-element -- streamed from the private store, not optimisable */}
              <img src={messageFileHref(f.id)} alt={f.name} loading="lazy" className="max-h-60 w-full object-cover" />
            </a>
          ))}
        </div>
      ) : null}
      {others.map((f) => (
        <a
          key={f.id}
          href={messageFileHref(f.id)}
          target="_blank"
          rel="noopener"
          className={cn("flex min-w-48 items-center gap-2 rounded-lg px-2 py-1.5", mine ? "bg-black/15 hover:bg-black/25" : "bg-bg-subtle ring-1 ring-inset ring-border hover:bg-surface-hover")}
        >
          <FileText className="h-5 w-5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{f.name}</span>
            <span className={cn("block text-[10px]", mine ? "opacity-70" : "text-faint")}>PDF · {formatBytes(f.size)}</span>
          </span>
        </a>
      ))}
    </div>
  );
}
