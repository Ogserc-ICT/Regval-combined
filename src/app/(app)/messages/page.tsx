import type { Metadata } from "next";
import { requirePermission } from "@/server/auth/session";
import { blobMode } from "@/server/blob";
import { all } from "@/server/db/connect";
import { db } from "@/server/db/client";
import { listConversations, staffDirectory } from "@/server/services/messages";
import { MessagesShell } from "./messages-shell";

export const metadata: Metadata = { title: "Messages" };

export default async function MessagesPage() {
  const actor = await requirePermission("messages:use");
  const [list, staff] = await all(db, [() => listConversations(db, actor), () => staffDirectory(db, actor)]);
  return <MessagesShell meId={actor.id} initialList={list} staff={staff} open={null} storage={blobMode()} />;
}
