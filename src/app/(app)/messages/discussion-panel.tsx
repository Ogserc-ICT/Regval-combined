"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { DiscussionPage, StaffOption } from "@/lib/messages";
import { PULSE_NOW_EVENT } from "@/lib/pulse";
import { followDiscussionAction, openDiscussionAction, postInDiscussionAction } from "./actions";
import { Avatar } from "./avatar";
import { Composer, ConversationPane, failure, FollowButton, type Storage } from "./conversation-pane";

/**
 * A record's Discussion (docs/PLAN.md §11l, 12b): everyone who may read the record
 * reads and posts here. The conversation is made by the first message or Follow.
 */
export function DiscussionPanel({ meId, discussion, staff, storage = null }: { meId: string; discussion: DiscussionPage; staff: StaffOption[]; storage?: Storage }) {
  return (
    <div id="discussion" className="flex h-[min(40rem,75dvh)] min-h-[24rem] scroll-mt-20 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-card">
      {discussion.page ? (
        <ConversationPane key={discussion.page.conversation.id} meId={meId} initial={discussion.page} staff={staff} storage={storage} />
      ) : (
        <NotStarted meId={meId} discussion={discussion} staff={staff} storage={storage} />
      )}
    </div>
  );
}

function NotStarted({ discussion, staff, storage }: { meId: string; discussion: DiscussionPage; staff: StaffOption[]; storage: Storage }) {
  const router = useRouter();
  const { subject } = discussion;
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const done = () => {
    router.refresh();
    window.dispatchEvent(new Event(PULSE_NOW_EVENT));
  };
  function followIt() {
    start(async () => {
      const res = await followDiscussionAction(subject.type, subject.id, true);
      if (!res.ok) setError(failure(res));
      else done();
    });
  }
  return (
    <>
      <div className="flex items-center gap-3 border-b border-border px-3 py-2.5 sm:px-4">
        <Avatar name="Discussion" discussion />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">Discussion</h2>
          <p className="truncate text-xs text-faint">No one has posted yet</p>
        </div>
        <FollowButton following={false} pending={pending} onClick={followIt} />
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <p className="text-sm font-medium">Talk about {subject.reference} here</p>
        <p className="max-w-md text-xs text-muted">
          Everyone who can open this record can read and post. Type @ and a name to tell someone; they get a notification and follow the discussion. Numbers such as ACK, PAY, OUN, DEF and REG become links.
        </p>
      </div>
      {error ? (
        <div className="flex items-start gap-2 border-t border-danger/30 bg-danger-soft px-4 py-2 text-xs text-danger" role="alert">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      <Composer
        onSend={(text, _reply, files) => postInDiscussionAction(subject.type, subject.id, text, null, files)}
        storage={storage}
        folder={async () => {
          const res = await openDiscussionAction(subject.type, subject.id);
          if (!res.ok) throw new Error(failure(res));
          return res.data;
        }}
        mentionable={staff.map((p) => ({ id: p.id, name: p.name }))}
        hint="Write to everyone on this record. Type @ to mention someone."
        replyTo={null}
        onCancelReply={() => undefined}
        onSent={done}
        onError={setError}
      />
    </>
  );
}
