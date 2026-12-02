import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { can } from "@/server/auth/actor";
import { requirePermission } from "@/server/auth/session";
import { blobMode } from "@/server/blob";
import { all } from "@/server/db/connect";
import { db } from "@/server/db/client";
import { ServiceError } from "@/server/errors";
import { listConversations, loadConversation, staffDirectory } from "@/server/services/messages";
import { MessagesShell } from "../messages-shell";

export const metadata: Metadata = { title: "Messages" };

export default async function ConversationPage({ params }: PageProps<"/messages/[id]">) {
  const { id } = await params;
  const actor = await requirePermission("messages:use");
  let open;
  try {
    open = await loadConversation(db, actor, id);
  } catch (e) {
    if (!(e instanceof ServiceError) || e.kind !== "not_found") throw e;
    // An admin who is not in it reads it through Admin › Messages, where that is recorded.
    if (can(actor, "messages:admin")) redirect(`/admin/messages/${id}`);
    notFound();
  }
  // A record's discussion is read on the record.
  if (open.conversation.kind === "submission") redirect(open.conversation.href);
  const [list, staff] = await all(db, [() => listConversations(db, actor), () => staffDirectory(db, actor)]);
  return <MessagesShell meId={actor.id} initialList={list} staff={staff} open={open} storage={blobMode()} />;
}
