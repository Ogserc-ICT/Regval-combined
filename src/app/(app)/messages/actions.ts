"use server";

/**
 * Messaging actions (docs/PLAN.md §11l). Each one is checked again by the
 * service: who may post, edit, delete or change a group is decided there.
 * Plain arguments, not FormData: the Messages screen calls them directly.
 */
import { revalidatePath } from "next/cache";
import { getCurrentActor } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { toResult, type ActionResult } from "@/server/errors";
import type { AttachmentRef, MessageItem, SubjectType } from "@/lib/messages";
import {
  addGroupMembers,
  createGroup,
  deleteMessage,
  editMessage,
  followDiscussion,
  leaveGroup,
  markConversationRead,
  openDiscussion,
  removeGroupMember,
  postInDiscussion,
  renameGroup,
  sendMessage,
  setConversationMuted,
  startDirect,
} from "@/server/services/messages";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 100) : []);
/** Only the two fields the service reads; it checks every file again in the store. */
const refs = (v: unknown): AttachmentRef[] =>
  Array.isArray(v) ? v.slice(0, 20).map((r) => ({ pathname: str((r as AttachmentRef)?.pathname), fileName: str((r as AttachmentRef)?.fileName) })) : [];
const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : 0);
const subjectType = (v: unknown): SubjectType => (v === "own_use" ? "own_use" : "submission");

export async function startDirectAction(userId: string): Promise<ActionResult<string>> {
  const actor = await getCurrentActor();
  return toResult(() => startDirect(db, actor, str(userId)));
}

export async function createGroupAction(title: string, memberIds: string[]): Promise<ActionResult<string>> {
  const actor = await getCurrentActor();
  return toResult(() => createGroup(db, actor, { title: str(title), memberIds: ids(memberIds) }));
}

export async function sendMessageAction(conversationId: string, body: string, replyToId: number | null, attachments: AttachmentRef[] = []): Promise<ActionResult<MessageItem>> {
  const actor = await getCurrentActor();
  return toResult(() => sendMessage(db, actor, str(conversationId), { body: str(body), replyToId: num(replyToId) || null, attachments: refs(attachments) }));
}

export async function editMessageAction(id: number, body: string): Promise<ActionResult<MessageItem>> {
  const actor = await getCurrentActor();
  return toResult(() => editMessage(db, actor, num(id), str(body)));
}

/** The sender deletes their own; an admin anyone's, with a reason (audited). */
export async function deleteMessageAction(id: number, reason?: string): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  const res = await toResult(() => deleteMessage(db, actor, num(id), str(reason)));
  if (res.ok && reason) revalidatePath("/admin/messages", "layout");
  return res;
}

export async function markConversationReadAction(conversationId: string, upTo: number): Promise<void> {
  const actor = await getCurrentActor();
  if (!actor) return;
  await markConversationRead(db, actor, str(conversationId), num(upTo));
}

export async function setConversationMutedAction(conversationId: string, muted: boolean): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  return toResult(() => setConversationMuted(db, actor, str(conversationId), muted === true));
}

export async function renameGroupAction(conversationId: string, title: string): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  const res = await toResult(() => renameGroup(db, actor, str(conversationId), str(title)));
  if (res.ok) revalidatePath("/admin/messages", "layout");
  return res;
}

export async function addGroupMembersAction(conversationId: string, userIds: string[]): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  const res = await toResult(() => addGroupMembers(db, actor, str(conversationId), ids(userIds)));
  if (res.ok) revalidatePath("/admin/messages", "layout");
  return res;
}

export async function removeGroupMemberAction(conversationId: string, userId: string): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  const res = await toResult(() => removeGroupMember(db, actor, str(conversationId), str(userId)));
  if (res.ok) revalidatePath("/admin/messages", "layout");
  return res;
}

export async function leaveGroupAction(conversationId: string): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  return toResult(() => leaveGroup(db, actor, str(conversationId)));
}

/** Post in a record's discussion (12b), starting it with the first message. */
export async function postInDiscussionAction(type: SubjectType, id: string, body: string, replyToId: number | null, attachments: AttachmentRef[] = []): Promise<ActionResult<MessageItem>> {
  const actor = await getCurrentActor();
  return toResult(async () => (await postInDiscussion(db, actor, subjectType(type), str(id), { body: str(body), replyToId: num(replyToId) || null, attachments: refs(attachments) })).message);
}

export async function followDiscussionAction(type: SubjectType, id: string, on: boolean): Promise<ActionResult<void>> {
  const actor = await getCurrentActor();
  return toResult(() => followDiscussion(db, actor, subjectType(type), str(id), on === true));
}

/** Where a record's discussion keeps its files, before its first message (12c). */
export async function openDiscussionAction(type: SubjectType, id: string): Promise<ActionResult<string>> {
  const actor = await getCurrentActor();
  return toResult(() => openDiscussion(db, actor, subjectType(type), str(id)));
}
