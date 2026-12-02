/**
 * Staff messaging (docs/PLAN.md §11l, Phase 12).
 *
 * Messages stay out of the audit chain on purpose: every audit row re-renders
 * every open page (8a). Admin actions on other people's conversations (reading
 * one they are not in, deleting a message, changing a group) are audited.
 *
 * Access, always checked here: a member reads their conversation (someone who
 * left reads it up to when they left) and posts while still in it; an admin
 * reads any conversation through Admin › Messages.
 *
 * Discussions (12b, kind "submission") belong to a Register entry or an own-use
 * notification: anyone who may read the record reads and posts, and nobody is
 * a fixed member. Members are followers (for unread counts and alerts): people
 * who posted, were @mentioned or chose Follow; Unfollow sets left_at.
 */
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { lagosInstant, addDays, isLocalDate, type LocalDate } from "@/domain/dates";
import { ROLE_LABELS, isRole } from "@/domain/roles";
import {
  EDIT_WINDOW_MS,
  GROUP_MAX,
  GROUP_MIN,
  GROUP_TITLE_MAX,
  MESSAGE_MAX,
  PAGE_SIZE,
  conversationHref,
  discussionHref,
  type ConversationKind,
  type ConversationSummary,
  type DiscussionPage,
  type DiscussionSummary,
  type AttachmentRef,
  type MentionItem,
  type MessageFileItem,
  type ConversationView,
  type MemberItem,
  type MessageAlert,
  type MessageChanges,
  type MessageItem,
  type MessagesPage,
  type MessagesPulse,
  type StaffOption,
  type Subject,
  type SubjectType,
} from "@/lib/messages";
import { mentionsIn, referenceCandidates } from "@/lib/message-text";
import { auditActor, authorize, can, type Actor } from "../auth/actor";
import { writeAudit } from "../audit";
import { all, type Db, type DbOrTx, type Tx } from "../db/connect";
import { auditLog, conversationMembers, conversations, deficiencyNotices, messageEdits, messageFiles, messages, ownUseNotifications, payments, submissions, userRoles, users } from "../db/schema";
import { blocked, forbidden, invalid, notFound, Problems } from "../errors";
import { lagosToday } from "../time";
import { notify } from "./notifications";
import { blobStore, type FileStore } from "../blob";
import { inMessageFolder, MESSAGE_FILE_MAX_BYTES, MESSAGE_FILE_TYPES, MESSAGE_FILES_MAX, messageFileProblems } from "@/domain/files";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

type Conversation = typeof conversations.$inferSelect;
type Member = typeof conversationMembers.$inferSelect;

const nextRev = sql`nextval('message_rev_seq')`;
const isActiveUser = sql<boolean>`(${users.active} and ${users.removedAt} is null)`;

// ---------------------------------------------------------------- text

/** Plain text: line endings unified, trailing spaces and blank edges trimmed. */
export function cleanBody(raw: unknown, allowEmpty = false): string {
  const text = (typeof raw === "string" ? raw : "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
  const p = new Problems();
  if (!text.trim() && allowEmpty) return "";
  if (!text.trim() && !allowEmpty) p.field("body", "Type a message.");
  else if (text.length > MESSAGE_MAX) p.field("body", `A message can be at most ${MESSAGE_MAX.toLocaleString("en-GB")} characters (this one is ${text.length.toLocaleString("en-GB")}).`);
  p.throwIfAny();
  return text;
}

function cleanTitle(raw: unknown): string | null {
  const t = (typeof raw === "string" ? raw : "").replace(/\s+/g, " ").trim();
  if (t.length > GROUP_TITLE_MAX) throw invalid({ title: [`A group name can be at most ${GROUP_TITLE_MAX} characters.`] });
  return t || null;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// ---------------------------------------------------------------- people

/** Everyone a person may start a conversation with: active, confirmed staff other than themselves. */
export async function staffDirectory(db: DbOrTx, actor: Actor | null): Promise<StaffOption[]> {
  authorize(actor, "messages:use");
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.active, true), isNull(users.removedAt), eq(users.pendingConfirmation, false), sql`${users.id} <> ${actor.id}`))
    .orderBy(asc(users.name));
  if (!rows.length) return [];
  const roles = await db.select().from(userRoles).where(inArray(userRoles.userId, rows.map((r) => r.id)));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    roles: roles.filter((x) => x.userId === r.id).map((x) => x.role).filter(isRole).map((x) => ROLE_LABELS[x]).join(", "),
  }));
}

/** The given people, each active and confirmed; every reason at once otherwise. */
async function requireStaff(tx: DbOrTx, ids: string[], field: string): Promise<Map<string, string>> {
  const p = new Problems();
  const bad = ids.filter((id) => !isUuid(id));
  if (bad.length) p.field(field, "Choose people from the list.");
  const good = ids.filter(isUuid);
  const rows = good.length
    ? await tx
        .select({ id: users.id, name: users.name, active: isActiveUser, pending: users.pendingConfirmation })
        .from(users)
        .where(inArray(users.id, good))
    : [];
  const found = new Map(rows.map((r) => [r.id, r]));
  for (const id of good) {
    const r = found.get(id);
    if (!r) p.field(field, "Someone you chose is no longer on the staff list.");
    else if (!r.active || r.pending) p.field(field, `${r.name}'s account is not active, so they cannot be messaged.`);
  }
  p.throwIfAny();
  return new Map(rows.map((r) => [r.id, r.name]));
}

// ---------------------------------------------------------------- loading and access

async function getConversation(db: DbOrTx, id: string): Promise<Conversation> {
  if (!isUuid(id)) throw notFound("Conversation");
  const [c] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!c) throw notFound("Conversation");
  return c;
}

async function getMember(db: DbOrTx, conversationId: string, userId: string): Promise<Member | null> {
  const [m] = await db
    .select()
    .from(conversationMembers)
    .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)));
  return m ?? null;
}

/**
 * Who may read a conversation outside Admin › Messages: its members (and those who
 * left), or, for a discussion, anyone who may read the record. Returns the
 * person's member row (null in a discussion they do not follow).
 */
async function requireReader(db: DbOrTx, actor: Actor, c: Conversation): Promise<Member | null> {
  const m = await getMember(db, c.id, actor.id);
  if (c.kind === "submission") {
    if (!can(actor, "registers:read")) throw notFound("Conversation");
    return m;
  }
  if (!m) throw notFound("Conversation");
  return m;
}

/** Who may post: a member still in the conversation, or, in a discussion, anyone who may read the record. */
async function requirePoster(db: DbOrTx, actor: Actor, c: Conversation): Promise<Member | null> {
  if (c.kind === "submission") return requireReader(db, actor, c);
  const m = await getMember(db, c.id, actor.id);
  if (!m) throw notFound("Conversation");
  if (m.leftAt) throw blocked("You are no longer in this group, so you cannot post in it.");
  return m;
}

/** Messages a member may see: all of them, or up to when they left. A discussion shows everything to every reader. */
const visibleTo = (c: Pick<Conversation, "kind">, m: Member | null): SQL | undefined =>
  c.kind !== "submission" && m?.leftAt ? sql`${messages.createdAt} <= ${m.leftAt}` : undefined;

/**
 * Make people followers of a discussion (or bring them back). A new or returning
 * follower has read up to `upTo`; someone already following keeps their place.
 */
async function follow(tx: DbOrTx, conversationId: string, userIds: string[], upTo: number | "latest") {
  if (!userIds.length) return;
  const read =
    upTo === "latest"
      ? sql<number>`(select coalesce(max(${messages.id}), 0) from ${messages} where ${messages.conversationId} = ${conversationId})`
      : sql<number>`${Math.max(0, upTo)}::bigint`;
  const now = new Date();
  for (const userId of [...new Set(userIds)]) {
    await tx
      .insert(conversationMembers)
      .values({ conversationId, userId, joinedAt: now, lastReadMessageId: read })
      .onConflictDoUpdate({
        target: [conversationMembers.conversationId, conversationMembers.userId],
        set: {
          lastReadMessageId: sql`case when ${conversationMembers.leftAt} is null then ${conversationMembers.lastReadMessageId} else greatest(${conversationMembers.lastReadMessageId}, excluded.last_read_message_id) end`,
          leftAt: null,
        },
      });
  }
}

// ---------------------------------------------------------------- records a discussion belongs to

type SubjectKey = { subjectType: SubjectType | null; subjectId: string | null };

/** The records behind discussions, by record id: their reference (ACK, or OUN for own-use) and name. */
async function subjectsFor(db: DbOrTx, keys: SubjectKey[]): Promise<Map<string, Subject>> {
  const ids = (t: SubjectType) => [...new Set(keys.filter((k) => k.subjectType === t && k.subjectId).map((k) => k.subjectId!))];
  const subIds = ids("submission");
  const ouIds = ids("own_use");
  const [subs, ous] = await all(db, [
    () =>
      subIds.length
        ? db.select({ id: submissions.id, ref: submissions.ackNo, name: submissions.registeredName }).from(submissions).where(inArray(submissions.id, subIds))
        : Promise.resolve([]),
    () =>
      ouIds.length
        ? db
            .select({ id: ownUseNotifications.id, ack: ownUseNotifications.ackNo, oun: ownUseNotifications.ounNo, name: ownUseNotifications.name })
            .from(ownUseNotifications)
            .where(inArray(ownUseNotifications.id, ouIds))
        : Promise.resolve([]),
  ]);
  const out = new Map<string, Subject>();
  for (const r of subs) out.set(r.id, { type: "submission", id: r.id, reference: r.ref, name: r.name, href: discussionHref("submission", r.id) });
  for (const r of ous) out.set(r.id, { type: "own_use", id: r.id, reference: r.oun ?? r.ack, name: r.name, href: discussionHref("own_use", r.id) });
  return out;
}

const subjectTitle = (s: Subject | null | undefined) => (s ? `${s.reference} · ${s.name}` : "Discussion (record deleted)");

async function getSubject(db: DbOrTx, type: unknown, id: unknown): Promise<Subject> {
  if ((type !== "submission" && type !== "own_use") || !isUuid(id)) throw notFound("Record");
  const s = (await subjectsFor(db, [{ subjectType: type, subjectId: id }])).get(id);
  if (!s) throw notFound("Record");
  return s;
}

// ---------------------------------------------------------------- mentions and reference links

const firstLine = (body: string) => body.split("\n").find((l) => l.trim()) ?? "";

/** The people @mentioned in a message: in a discussion, any active member of staff; elsewhere, people in the conversation. Never the sender. */
async function resolveMentions(tx: DbOrTx, actor: Actor, c: Conversation, body: string): Promise<MentionItem[]> {
  if (!body.includes("@")) return [];
  const pool =
    c.kind === "submission"
      ? await tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(and(eq(users.active, true), isNull(users.removedAt), eq(users.pendingConfirmation, false)))
      : await tx
          .select({ id: users.id, name: users.name })
          .from(conversationMembers)
          .innerJoin(users, eq(users.id, conversationMembers.userId))
          .where(and(eq(conversationMembers.conversationId, c.id), isNull(conversationMembers.leftAt), eq(users.active, true), isNull(users.removedAt)));
  const found = new Set(mentionsIn(body, pool));
  return pool.filter((p) => found.has(p.id) && p.id !== actor.id);
}

/** A bell notification for each person newly @mentioned (8b), leading to the conversation. */
async function notifyMentions(tx: Tx, actor: Actor, c: Conversation, people: MentionItem[], body: string) {
  if (!people.length) return;
  const subject = c.kind === "submission" ? ((await subjectsFor(tx, [c])).get(c.subjectId!) ?? null) : null;
  const where = subject ? `in the discussion on ${subject.reference}` : c.kind === "group" ? `in ${c.title ? `“${c.title}”` : "a group"}` : "in a message";
  await notify(tx, actor, {
    kind: "message:mention",
    title: `${actor.name} mentioned you ${where}`,
    body: truncate(firstLine(body), 140),
    reference: subject?.reference ?? null,
    href: subject?.href ?? conversationHref(c.id),
    to: { users: people.map((p) => p.id) },
  });
}

/**
 * Where each ACK, PAY, OUN, DEF and REG number leads, for those that exist.
 * Keys are upper-cased, and so are the lookups. Every role that can message
 * can read the registers, and the record pages check access again.
 */
export async function resolveReferences(db: DbOrTx, refs: string[]): Promise<Record<string, string>> {
  const want = [...new Set(refs.map((r) => r.toUpperCase()))].slice(0, 200);
  if (!want.length) return {};
  const up = (col: AnyColumn) => sql`upper(${col})`;
  const [subs, ous, pays, defs] = await all(db, [
    () =>
      db
        .select({ id: submissions.id, ack: submissions.ackNo, reg: submissions.registrationNo })
        .from(submissions)
        .where(or(inArray(up(submissions.ackNo), want), inArray(up(submissions.registrationNo), want))),
    () =>
      db
        .select({ id: ownUseNotifications.id, ack: ownUseNotifications.ackNo, oun: ownUseNotifications.ounNo, reg: ownUseNotifications.registrationNo })
        .from(ownUseNotifications)
        .where(or(inArray(up(ownUseNotifications.ackNo), want), inArray(up(ownUseNotifications.ounNo), want), inArray(up(ownUseNotifications.registrationNo), want))),
    () => db.select({ no: payments.payNo, ownerType: payments.ownerType, ownerId: payments.ownerId }).from(payments).where(inArray(up(payments.payNo), want)),
    () => db.select({ no: deficiencyNotices.defNo, sid: deficiencyNotices.submissionId }).from(deficiencyNotices).where(inArray(up(deficiencyNotices.defNo), want)),
  ]);
  const out: Record<string, string> = {};
  const put = (no: string | null, href: string) => {
    if (no && want.includes(no.toUpperCase())) out[no.toUpperCase()] = href;
  };
  for (const r of subs) {
    put(r.ack, `/register/${r.id}`);
    put(r.reg, `/register/${r.id}`);
  }
  for (const r of ous) for (const no of [r.ack, r.oun, r.reg]) put(no, `/own-use/${r.id}`);
  for (const r of pays) put(r.no, r.ownerType === "own_use" ? `/own-use/${r.ownerId}` : `/register/${r.ownerId}?tab=payments`);
  for (const r of defs) put(r.no, `/register/${r.sid}?tab=evaluation`);
  return out;
}

async function memberItems(db: DbOrTx, conversationId: string) {
  return db
    .select({
      userId: conversationMembers.userId,
      name: users.name,
      active: isActiveUser,
      leftAt: conversationMembers.leftAt,
      lastRead: conversationMembers.lastReadMessageId,
      muted: conversationMembers.muted,
    })
    .from(conversationMembers)
    .innerJoin(users, eq(users.id, conversationMembers.userId))
    .where(eq(conversationMembers.conversationId, conversationId))
    .orderBy(asc(users.name));
}

function displayTitle(c: Pick<Conversation, "kind" | "title">, others: { name: string; left: boolean }[]): string {
  if (c.kind !== "direct" && c.title) return c.title;
  const names = others.filter((o) => !o.left).map((o) => o.name);
  if (c.kind === "direct") return others[0]?.name ?? "Conversation";
  if (!names.length) return "Group (no one else left)";
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : listNames(names);
}

async function buildView(db: DbOrTx, actor: Actor, c: Conversation, me: Member | null, adminMode: boolean): Promise<ConversationView> {
  const rows = await memberItems(db, c.id);
  const members: MemberItem[] = rows.map((r) => ({ userId: r.userId, name: r.name, active: !!r.active, left: !!r.leftAt, lastReadMessageId: Number(r.lastRead) }));
  const others = members.filter((m) => m.userId !== actor.id);
  const inIt = !!me && !me.leftAt;
  const isAdmin = can(actor, "messages:admin");
  const discussion = c.kind === "submission";
  const subject = discussion ? ((await subjectsFor(db, [c])).get(c.subjectId!) ?? null) : null;
  let readOnlyReason: string | null = null;
  if (discussion) readOnlyReason = subject ? null : "The record this discussion belonged to was deleted.";
  else if (!me) readOnlyReason = "You are reading this conversation as an admin. You are not in it, so you cannot post here.";
  else if (me.leftAt) readOnlyReason = "You are no longer in this group. You can read what was said until you left.";
  else if (c.kind === "direct" && others[0] && !others[0].active) readOnlyReason = `${others[0].name}'s account is not active, so they cannot read new messages.`;
  return {
    id: c.id,
    kind: c.kind,
    title: c.title,
    displayTitle: discussion ? subjectTitle(subject) : displayTitle(c, others),
    createdById: c.createdBy,
    href: subject?.href ?? conversationHref(c.id),
    subject,
    members,
    me: { member: !!me, left: !!me?.leftAt, muted: me?.muted ?? false, lastReadMessageId: Number(me?.lastReadMessageId ?? 0) },
    canManage: c.kind === "group" && ((inIt && c.createdBy === actor.id) || (isAdmin && (adminMode || inIt))),
    readOnly: readOnlyReason !== null,
    readOnlyReason,
  };
}

const deleter = alias(users, "deleter");

/** Message rows with names, replies and (for an admin reading) what was deleted or edited. */
async function loadItems(db: DbOrTx, where: SQL | undefined, order: "asc" | "desc", limit: number, adminMode: boolean): Promise<MessageItem[]> {
  const rows = await db
    .select({ m: messages, senderName: users.name, deletedByName: deleter.name })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .leftJoin(deleter, eq(deleter.id, messages.deletedBy))
    .where(where)
    .orderBy(order === "asc" ? asc(messages.id) : desc(messages.id))
    .limit(limit);
  const replyIds = [...new Set(rows.map((r) => r.m.replyToId).filter((x): x is number => x !== null))];
  const editedIds = adminMode ? rows.filter((r) => r.m.editedAt).map((r) => r.m.id) : [];
  const mentionIds = [...new Set(rows.flatMap((r) => (r.m.deletedAt ? [] : r.m.mentions)))];
  const refs = new Map(rows.filter((r) => !r.m.deletedAt && r.m.kind === "text").map((r) => [r.m.id, referenceCandidates(r.m.body)]));
  const allRefs = [...new Set([...refs.values()].flat())];
  const withFiles = rows.filter((r) => adminMode || !r.m.deletedAt).map((r) => r.m.id);
  const [replies, edits, mentioned, links, fileRows] = await all(db, [
    () =>
      replyIds.length
        ? db
            .select({ id: messages.id, senderName: users.name, body: messages.body, deletedAt: messages.deletedAt })
            .from(messages)
            .innerJoin(users, eq(users.id, messages.senderId))
            .where(inArray(messages.id, replyIds))
        : Promise.resolve([]),
    () => (editedIds.length ? db.select().from(messageEdits).where(inArray(messageEdits.messageId, editedIds)).orderBy(asc(messageEdits.id)) : Promise.resolve([])),
    () => (mentionIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, mentionIds)) : Promise.resolve([])),
    () => resolveReferences(db, allRefs),
    () =>
      withFiles.length
        ? db
            .select({ id: messageFiles.id, messageId: messageFiles.messageId, name: messageFiles.fileName, contentType: messageFiles.contentType, size: messageFiles.sizeBytes })
            .from(messageFiles)
            .where(inArray(messageFiles.messageId, withFiles))
            .orderBy(asc(messageFiles.position))
        : Promise.resolve([]),
  ]);
  const names = new Map(mentioned.map((u) => [u.id, u.name]));
  const replyMap = new Map(replies.map((r) => [Number(r.id), r]));
  return rows.map(({ m, senderName, deletedByName }) => {
    const reply = m.replyToId !== null ? replyMap.get(Number(m.replyToId)) : undefined;
    const item: MessageItem = {
      id: Number(m.id),
      kind: m.kind,
      senderId: m.senderId,
      senderName,
      body: m.deletedAt ? null : m.body,
      createdAt: m.createdAt.toISOString(),
      editedAt: m.editedAt?.toISOString() ?? null,
      deleted: !!m.deletedAt,
      deletedByName: m.deletedAt ? (deletedByName ?? null) : null,
      replyTo: reply ? { id: Number(reply.id), senderName: reply.senderName, body: reply.deletedAt ? null : truncate(reply.body, 140) || "A file" } : null,
      mentions: m.deletedAt ? [] : m.mentions.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! })),
      files: fileRows.filter((f) => Number(f.messageId) === Number(m.id)).map((f): MessageFileItem => ({ id: f.id, name: f.name, contentType: f.contentType, size: Number(f.size) })),
      links: Object.fromEntries((refs.get(m.id) ?? []).filter((r) => links[r]).map((r) => [r, links[r]])),
      rev: Number(m.rev),
    };
    if (adminMode) {
      item.deletedReason = m.deletedReason;
      item.deletedBody = m.deletedAt ? m.body : null;
      item.earlierVersions = edits.filter((e) => Number(e.messageId) === Number(m.id)).map((e) => ({ body: e.previousBody, editedAt: e.editedAt.toISOString() }));
    }
    return item;
  });
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function maxRev(db: DbOrTx, c: Conversation, me: Member | null): Promise<number> {
  const [r] = await db
    .select({ rev: sql<string | null>`max(${messages.rev})` })
    .from(messages)
    .where(and(eq(messages.conversationId, c.id), visibleTo(c, me)));
  return Number(r?.rev ?? 0);
}

async function page(db: DbOrTx, actor: Actor, c: Conversation, me: Member | null, adminMode: boolean, before?: number): Promise<MessagesPage> {
  const where = and(eq(messages.conversationId, c.id), visibleTo(c, me), before ? lt(messages.id, before) : undefined);
  const [conversation, rows, rev] = await all(db, [
    () => buildView(db, actor, c, me, adminMode),
    () => loadItems(db, where, "desc", PAGE_SIZE + 1, adminMode),
    () => maxRev(db, c, me),
  ]);
  return { conversation, messages: rows.slice(0, PAGE_SIZE).reverse(), hasOlder: rows.length > PAGE_SIZE, rev };
}

/** A conversation the actor is (or was) in, or a discussion they may read: the latest messages, or those before `before`. */
export async function loadConversation(db: DbOrTx, actor: Actor | null, id: string, opts: { before?: number } = {}): Promise<MessagesPage> {
  authorize(actor, "messages:use");
  const c = await getConversation(db, id);
  const me = await requireReader(db, actor, c);
  return page(db, actor, c, me, false, opts.before);
}

/** What changed in a conversation since `sinceRev`: new, edited and deleted messages, and its people. */
export async function conversationChanges(db: DbOrTx, actor: Actor | null, id: string, sinceRev: number): Promise<MessageChanges> {
  authorize(actor, "messages:use");
  const c = await getConversation(db, id);
  const me = await requireReader(db, actor, c);
  const since = Number.isSafeInteger(sinceRev) && sinceRev > 0 ? sinceRev : 0;
  const [conversation, rows] = await all(db, [
    () => buildView(db, actor, c, me, false),
    () => loadItems(db, and(eq(messages.conversationId, c.id), visibleTo(c, me), gt(messages.rev, since)), "asc", 500, false),
  ]);
  const rev = rows.reduce((r, m) => Math.max(r, m.rev), since);
  return { conversation, messages: rows, rev };
}

// ---------------------------------------------------------------- starting conversations

/** The direct chat between the actor and one other person, started if there is none. */
export async function startDirect(db: Db, actor: Actor | null, otherId: string): Promise<string> {
  authorize(actor, "messages:use");
  if (otherId === actor.id) throw invalid({ userId: ["Choose someone other than yourself."] });
  await requireStaff(db, [otherId], "userId");
  const directKey = [actor.id, otherId].sort().join(":");
  return db.transaction(async (tx) => {
    const [made] = await tx
      .insert(conversations)
      .values({ kind: "direct", directKey, createdBy: actor.id })
      .onConflictDoNothing({ target: conversations.directKey })
      .returning({ id: conversations.id });
    const id = made?.id ?? (await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.directKey, directKey)))[0]!.id;
    await tx
      .insert(conversationMembers)
      .values([actor.id, otherId].map((userId) => ({ conversationId: id, userId })))
      .onConflictDoNothing();
    return id;
  });
}

/** A new group of 2 to 30 people, the actor included. */
export async function createGroup(db: Db, actor: Actor | null, input: { title?: unknown; memberIds: string[] }): Promise<string> {
  authorize(actor, "messages:use");
  const title = cleanTitle(input.title);
  const ids = [...new Set(input.memberIds)].filter((id) => id !== actor.id);
  const total = ids.length + 1;
  if (total < GROUP_MIN) throw invalid({ memberIds: ["Choose at least one other person."] });
  if (total > GROUP_MAX) throw invalid({ memberIds: [`A group can have at most ${GROUP_MAX} people, you included (${total} chosen).`] });
  const names = await requireStaff(db, ids, "memberIds");
  return db.transaction(async (tx) => {
    const [c] = await tx.insert(conversations).values({ kind: "group", title, createdBy: actor.id, lastMessageAt: new Date() }).returning({ id: conversations.id });
    await tx.insert(conversationMembers).values([actor.id, ...ids].map((userId) => ({ conversationId: c.id, userId })));
    await systemLine(tx, c.id, actor, `${actor.name} started the group${title ? ` “${title}”` : ""} with ${listNames(ids.map((i) => names.get(i)!))}.`);
    return c.id;
  });
}

async function systemLine(tx: Tx, conversationId: string, actor: Actor, body: string) {
  await tx.insert(messages).values({ conversationId, kind: "system", senderId: actor.id, body: truncate(body, MESSAGE_MAX) });
  await tx.update(conversations).set({ lastMessageAt: new Date() }).where(eq(conversations.id, conversationId));
}

// ---------------------------------------------------------------- posting

export type SendInput = { body: unknown; replyToId?: number | null; attachments?: AttachmentRef[] };

/** A message: text, files (12c) or both. Files must already be in the conversation's Blob folder. */
export async function sendMessage(db: Db, actor: Actor | null, conversationId: string, input: SendInput, store: FileStore = blobStore): Promise<MessageItem> {
  authorize(actor, "messages:use");
  const refs = cleanAttachments(input.attachments);
  const body = cleanBody(input.body, refs.length > 0);
  let files: CheckedFile[] = [];
  if (refs.length) {
    const c0 = await getConversation(db, conversationId);
    await requirePoster(db, actor, c0);
    files = await checkAttachments(c0.id, refs, store);
  }
  try {
    return await postIt(db, actor, conversationId, body, input.replyToId ?? null, files);
  } catch (e) {
    await store.remove(files.map((f) => f.pathname));
    throw e;
  }
}

async function postIt(db: Db, actor: Actor, conversationId: string, body: string, replyToIdIn: number | null, files: CheckedFile[]): Promise<MessageItem> {
  const input = { replyToId: replyToIdIn };
  return db.transaction(async (tx) => {
    const c = await getConversation(tx, conversationId);
    const me = await requirePoster(tx, actor, c);
    if (c.kind === "direct") {
      const [other] = await tx
        .select({ name: users.name, active: isActiveUser })
        .from(conversationMembers)
        .innerJoin(users, eq(users.id, conversationMembers.userId))
        .where(and(eq(conversationMembers.conversationId, c.id), sql`${conversationMembers.userId} <> ${actor.id}`));
      if (other && !other.active) throw blocked(`${other.name}'s account is not active, so they cannot read new messages.`);
    }
    let replyToId: number | null = null;
    if (input.replyToId) {
      const [r] = await tx
        .select({ id: messages.id, kind: messages.kind })
        .from(messages)
        .where(and(eq(messages.id, input.replyToId), eq(messages.conversationId, c.id), visibleTo(c, me)));
      if (!r || r.kind !== "text") throw invalid({ replyToId: ["The message you are replying to is not in this conversation."] });
      replyToId = Number(r.id);
    }
    const mentioned = await resolveMentions(tx, actor, c, body);
    const [m] = await tx
      .insert(messages)
      .values({ conversationId: c.id, senderId: actor.id, body, replyToId, mentions: mentioned.map((p) => p.id) })
      .returning({ id: messages.id, createdAt: messages.createdAt });
    if (files.length) {
      await tx.insert(messageFiles).values(
        files.map((f, position) => ({ messageId: Number(m.id), conversationId: c.id, blobPath: f.pathname, fileName: f.fileName, contentType: f.contentType, sizeBytes: f.size, position, uploadedBy: actor.id })),
      );
    }
    await tx.update(conversations).set({ lastMessageAt: m.createdAt }).where(eq(conversations.id, c.id));
    if (c.kind === "submission") {
      // Posting follows the discussion; being @mentioned does too, with this message unread.
      await follow(tx, c.id, [actor.id], "latest");
      await follow(tx, c.id, mentioned.map((p) => p.id), Number(m.id) - 1);
    }
    await notifyMentions(tx, actor, c, mentioned, body);
    await tx
      .update(conversationMembers)
      .set({ lastReadMessageId: Number(m.id) })
      .where(and(eq(conversationMembers.conversationId, c.id), eq(conversationMembers.userId, actor.id)));
    const [item] = await loadItems(tx, eq(messages.id, Number(m.id)), "asc", 1, false);
    return item;
  });
}

async function getMessage(db: DbOrTx, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw notFound("Message");
  const [m] = await db.select().from(messages).where(eq(messages.id, id));
  if (!m) throw notFound("Message");
  return m;
}

/** The sender changes their own message, within 10 minutes of sending it. The earlier text is kept. */
export async function editMessage(db: Db, actor: Actor | null, id: number, rawBody: unknown, now: Date = new Date()): Promise<MessageItem> {
  authorize(actor, "messages:use");
  const body = cleanBody(rawBody);
  return db.transaction(async (tx) => {
    const m = await getMessage(tx, id);
    if (m.senderId !== actor.id || m.kind !== "text") throw forbidden("Only the person who sent a message can change it.");
    const c = await getConversation(tx, m.conversationId);
    await requirePoster(tx, actor, c);
    if (m.deletedAt) throw blocked("This message was deleted.");
    if (now.getTime() - m.createdAt.getTime() > EDIT_WINDOW_MS) throw blocked("A message can be changed only within 10 minutes of sending it.");
    if (body !== m.body) {
      const mentioned = await resolveMentions(tx, actor, c, body);
      const before = new Set(m.mentions);
      const fresh = mentioned.filter((p) => !before.has(p.id));
      await tx.insert(messageEdits).values({ messageId: m.id, previousBody: m.body, editedAt: now });
      // Someone mentioned earlier stays on the list (they were told); only newly mentioned people are notified.
      await tx
        .update(messages)
        .set({ body, editedAt: now, rev: nextRev, mentions: [...new Set([...m.mentions, ...fresh.map((p) => p.id)])] })
        .where(eq(messages.id, m.id));
      if (c.kind === "submission") await follow(tx, c.id, fresh.map((p) => p.id), Number(m.id) - 1);
      await notifyMentions(tx, actor, c, fresh, body);
    }
    const [item] = await loadItems(tx, eq(messages.id, m.id), "asc", 1, false);
    return item;
  });
}

/**
 * Hide a message: its sender at any time, or an admin with a reason (audited).
 * The text stays in the database; everyone sees "Message deleted".
 */
export async function deleteMessage(db: Db, actor: Actor | null, id: number, reason?: string | null): Promise<void> {
  authorize(actor, "messages:use");
  await db.transaction(async (tx) => {
    const m = await getMessage(tx, id);
    const own = m.senderId === actor.id && m.kind === "text";
    const me = own ? await getMember(tx, m.conversationId, actor.id) : null;
    const why = (reason ?? "").trim();
    if (!(own && me)) {
      if (!can(actor, "messages:admin")) throw forbidden("Only the person who sent a message, or an admin, can delete it.");
      if (why.length < 3) throw invalid({ reason: ["Give the reason for deleting someone else's message."] });
    }
    if (m.deletedAt) throw blocked("This message was already deleted.");
    await tx
      .update(messages)
      .set({ deletedAt: new Date(), deletedBy: actor.id, deletedReason: own && me ? why || null : why, rev: nextRev })
      .where(eq(messages.id, m.id));
    if (!(own && me)) {
      const c = await getConversation(tx, m.conversationId);
      const [sender] = await tx.select({ name: users.name }).from(users).where(eq(users.id, m.senderId));
      await writeAudit(tx, {
        actor: auditActor(actor),
        action: "Message deleted by admin",
        module: "admin",
        entityType: "conversation",
        entityId: c.id,
        detail: `A message from ${sender?.name ?? "someone"} sent ${m.createdAt.toISOString()} was hidden. Reason: ${why}. Its text is kept.`,
        data: { messageId: Number(m.id) },
      });
    }
  });
}

// ---------------------------------------------------------------- the person's own settings in a conversation

/** Seen up to `upTo` (never moves back). */
export async function markConversationRead(db: DbOrTx, actor: Actor | null, conversationId: string, upTo: number): Promise<void> {
  authorize(actor, "messages:use");
  if (!isUuid(conversationId) || !Number.isSafeInteger(upTo) || upTo <= 0) return;
  await db
    .update(conversationMembers)
    .set({
      lastReadMessageId: sql`greatest(${conversationMembers.lastReadMessageId}, least(${upTo}::bigint, (select coalesce(max(${messages.id}), 0) from ${messages} where ${messages.conversationId} = ${conversationId})))`,
    })
    .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, actor.id), isNull(conversationMembers.leftAt)));
}

export async function setConversationMuted(db: DbOrTx, actor: Actor | null, conversationId: string, muted: boolean): Promise<void> {
  authorize(actor, "messages:use");
  if (!isUuid(conversationId)) throw notFound("Conversation");
  const done = await db
    .update(conversationMembers)
    .set({ muted })
    .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, actor.id)))
    .returning({ id: conversationMembers.userId });
  if (!done.length) throw notFound("Conversation");
}

// ---------------------------------------------------------------- groups

/** A group the actor may change: its creator while still in it, or an admin (audited when not in it). */
async function requireManager(tx: Tx, actor: Actor, conversationId: string) {
  const c = await getConversation(tx, conversationId);
  const me = await getMember(tx, c.id, actor.id);
  const isAdmin = can(actor, "messages:admin");
  if (!me && !isAdmin) throw notFound("Conversation");
  if (c.kind !== "group") throw blocked("Only a group can be renamed or have people added or removed.");
  const inIt = !!me && !me.leftAt;
  if (!((inIt && c.createdBy === actor.id) || isAdmin)) throw forbidden("Only the person who started the group, or an admin, can change it.");
  return { c, asOutsider: !inIt };
}

async function auditGroupChange(tx: Tx, actor: Actor, c: Conversation, detail: string) {
  await writeAudit(tx, { actor: auditActor(actor), action: "Group changed by admin", module: "admin", entityType: "conversation", entityId: c.id, detail });
}

export async function renameGroup(db: Db, actor: Actor | null, conversationId: string, rawTitle: unknown): Promise<void> {
  authorize(actor, "messages:use");
  const title = cleanTitle(rawTitle);
  await db.transaction(async (tx) => {
    const { c, asOutsider } = await requireManager(tx, actor, conversationId);
    if ((c.title ?? null) === title) return;
    await tx.update(conversations).set({ title }).where(eq(conversations.id, c.id));
    const line = title ? `${actor.name} renamed the group “${title}”.` : `${actor.name} removed the group's name.`;
    await systemLine(tx, c.id, actor, line);
    if (asOutsider) await auditGroupChange(tx, actor, c, line);
  });
}

export async function addGroupMembers(db: Db, actor: Actor | null, conversationId: string, userIds: string[]): Promise<void> {
  authorize(actor, "messages:use");
  await db.transaction(async (tx) => {
    const { c, asOutsider } = await requireManager(tx, actor, conversationId);
    const current = await tx.select().from(conversationMembers).where(eq(conversationMembers.conversationId, c.id));
    const inNow = new Set(current.filter((m) => !m.leftAt).map((m) => m.userId));
    const ids = [...new Set(userIds)].filter((id) => !inNow.has(id));
    if (!ids.length) throw invalid({ memberIds: ["Choose someone who is not already in the group."] });
    if (inNow.size + ids.length > GROUP_MAX) throw invalid({ memberIds: [`A group can have at most ${GROUP_MAX} people.`] });
    const names = await requireStaff(tx, ids, "memberIds");
    const now = new Date();
    for (const userId of ids) {
      await tx
        .insert(conversationMembers)
        .values({ conversationId: c.id, userId, joinedAt: now })
        .onConflictDoUpdate({ target: [conversationMembers.conversationId, conversationMembers.userId], set: { leftAt: null, joinedAt: now } });
    }
    const line = `${actor.name} added ${listNames(ids.map((i) => names.get(i)!))}.`;
    await systemLine(tx, c.id, actor, line);
    if (asOutsider) await auditGroupChange(tx, actor, c, line);
  });
}

export async function removeGroupMember(db: Db, actor: Actor | null, conversationId: string, userId: string): Promise<void> {
  authorize(actor, "messages:use");
  await db.transaction(async (tx) => {
    const { c, asOutsider } = await requireManager(tx, actor, conversationId);
    if (userId === actor.id) throw blocked("To leave the group, use Leave group.");
    const m = isUuid(userId) ? await getMember(tx, c.id, userId) : null;
    if (!m || m.leftAt) throw blocked("That person is not in the group.");
    await tx
      .update(conversationMembers)
      .set({ leftAt: new Date() })
      .where(and(eq(conversationMembers.conversationId, c.id), eq(conversationMembers.userId, userId)));
    const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
    const line = `${actor.name} removed ${u?.name ?? "someone"}.`;
    await systemLine(tx, c.id, actor, line);
    if (asOutsider) await auditGroupChange(tx, actor, c, line);
  });
}

export async function leaveGroup(db: Db, actor: Actor | null, conversationId: string): Promise<void> {
  authorize(actor, "messages:use");
  await db.transaction(async (tx) => {
    const c = await getConversation(tx, conversationId);
    if (c.kind !== "group") throw blocked("Only a group can be left.");
    await requirePoster(tx, actor, c);
    await systemLine(tx, c.id, actor, `${actor.name} left.`);
    await tx
      .update(conversationMembers)
      .set({ leftAt: new Date() })
      .where(and(eq(conversationMembers.conversationId, c.id), eq(conversationMembers.userId, actor.id)));
  });
}

// ---------------------------------------------------------------- the list and the pulse

type SummaryRow = {
  id: string;
  kind: ConversationKind;
  title: string | null;
  subject_type: SubjectType | null;
  subject_id: string | null;
  last_message_at: Date | null;
  created_at: Date;
  left_at: Date | null;
  muted: boolean;
  unread: number;
  lm_kind: "text" | "system" | null;
  lm_body: string | null;
  lm_deleted: boolean | null;
  lm_at: Date | null;
  lm_sender_id: string | null;
  lm_sender: string | null;
};

/** The actor's conversations and the discussions they follow, newest first, with unread counts and the last line. */
export async function listConversations(db: DbOrTx, actor: Actor | null): Promise<ConversationSummary[]> {
  authorize(actor, "messages:use");
  const r = await db.execute<SummaryRow>(sql`
    select c.id, c.kind, c.title, c.subject_type, c.subject_id, c.last_message_at, c.created_at, cm.left_at, cm.muted,
      case when cm.left_at is null then (
        select count(*)::int from ${messages} m
        where m.conversation_id = c.id and m.id > cm.last_read_message_id and m.sender_id <> ${actor.id}
          and m.kind = 'text' and m.deleted_at is null
      ) else 0 end as unread,
      lm.kind as lm_kind, lm.body as lm_body, lm.deleted_at is not null as lm_deleted, lm.created_at as lm_at,
      lm.sender_id as lm_sender_id, lm.sender as lm_sender
    from ${conversationMembers} cm
    join ${conversations} c on c.id = cm.conversation_id
    left join lateral (
      select m.kind, m.body, m.deleted_at, m.created_at, m.sender_id, u.name as sender
      from ${messages} m join ${users} u on u.id = m.sender_id
      where m.conversation_id = c.id and (cm.left_at is null or m.created_at <= cm.left_at)
      order by m.id desc limit 1
    ) lm on true
    where cm.user_id = ${actor.id} and (c.kind <> 'submission' or cm.left_at is null)
    order by coalesce(c.last_message_at, c.created_at) desc
    limit 300`);
  const rows = r.rows;
  if (!rows.length) return [];
  const chats = rows.filter((x) => x.kind !== "submission").map((x) => x.id);
  const [people, subjects] = await all(db, [
    () =>
      chats.length
        ? db
            .select({ conversationId: conversationMembers.conversationId, userId: conversationMembers.userId, name: users.name, leftAt: conversationMembers.leftAt })
            .from(conversationMembers)
            .innerJoin(users, eq(users.id, conversationMembers.userId))
            .where(inArray(conversationMembers.conversationId, chats))
            .orderBy(asc(users.name))
        : Promise.resolve([]),
    () => subjectsFor(db, rows.map((x) => ({ subjectType: x.subject_type, subjectId: x.subject_id }))),
  ]);
  return rows.map((x) => {
    const others = people.filter((p) => p.conversationId === x.id && p.userId !== actor.id).map((p) => ({ name: p.name, left: !!p.leftAt }));
    const subject = x.subject_id ? subjects.get(x.subject_id) : undefined;
    return {
      id: x.id,
      kind: x.kind,
      displayTitle: x.kind === "submission" ? subjectTitle(subject) : displayTitle({ kind: x.kind, title: x.title }, others),
      href: subject?.href ?? conversationHref(x.id),
      others: others.filter((o) => !o.left).map((o) => o.name),
      last: x.lm_at
        ? { senderName: x.lm_sender ?? "", body: x.lm_deleted ? null : truncate(x.lm_body ?? "", 120) || "Sent a file", kind: x.lm_kind ?? "text", createdAt: new Date(x.lm_at).toISOString(), mine: x.lm_sender_id === actor.id }
        : null,
      lastMessageAt: x.last_message_at ? new Date(x.last_message_at).toISOString() : null,
      unread: Number(x.unread),
      muted: !!x.muted,
      left: !!x.left_at,
    };
  });
}

/**
 * For the pulse: unread messages in the person's conversations, and the newest
 * one in a conversation they have not muted (for the chime and pop-up).
 */
export async function messagesPulse(db: DbOrTx, userId: string): Promise<MessagesPulse> {
  const unreadWhere = sql`cm.user_id = ${userId} and cm.left_at is null and m.id > cm.last_read_message_id
    and m.sender_id <> ${userId} and m.kind = 'text' and m.deleted_at is null`;
  const [count, newest] = await all(db, [
    () => db.execute<{ n: number }>(sql`select count(*)::int as n from ${messages} m join ${conversationMembers} cm on cm.conversation_id = m.conversation_id where ${unreadWhere}`),
    () =>
      db.execute<{ id: string; conversation_id: string; body: string; sender: string; kind: ConversationKind; title: string | null; subject_type: SubjectType | null; subject_id: string | null }>(sql`
        select m.id, m.conversation_id, m.body, u.name as sender, c.kind, c.title, c.subject_type, c.subject_id
        from ${messages} m
        join ${conversationMembers} cm on cm.conversation_id = m.conversation_id
        join ${conversations} c on c.id = m.conversation_id
        join ${users} u on u.id = m.sender_id
        where ${unreadWhere} and not cm.muted
        order by m.id desc limit 1`),
  ]);
  const n = newest.rows[0];
  let alert: MessageAlert | null = null;
  if (n) {
    const subject = n.kind === "submission" ? (await subjectsFor(db, [{ subjectType: n.subject_type, subjectId: n.subject_id }])).get(n.subject_id ?? "") : undefined;
    alert = {
      id: Number(n.id),
      conversationId: n.conversation_id,
      senderName: n.sender,
      title: n.kind === "group" ? `${n.sender} in ${n.title ?? "a group"}` : subject ? `${n.sender} on ${subject.reference}` : n.sender,
      preview: truncate(firstLine(n.body), 100) || "Sent a file",
      href: subject?.href ?? conversationHref(n.conversation_id),
    };
  }
  return { unread: Number(count.rows[0]?.n ?? 0), newest: alert };
}

// ---------------------------------------------------------------- Admin › Messages

export type AdminConversationRow = {
  id: string;
  kind: ConversationKind;
  displayTitle: string;
  people: string[];
  messageCount: number;
  lastMessageAt: string | null;
};

export type AdminFilters = { person?: string; q?: string; from?: string; to?: string };

/** Every conversation, filtered by person, words in a message, or the dates messages were sent. */
export async function adminListConversations(db: DbOrTx, actor: Actor | null, f: AdminFilters = {}): Promise<AdminConversationRow[]> {
  authorize(actor, "messages:admin");
  const conds: SQL[] = [sql`true`];
  if (f.person && isUuid(f.person)) conds.push(sql`exists (select 1 from ${conversationMembers} x where x.conversation_id = c.id and x.user_id = ${f.person})`);
  const msgConds: SQL[] = [];
  const q = (f.q ?? "").trim();
  if (q) msgConds.push(sql`m.body ilike ${`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`}`);
  if (f.from && isLocalDate(f.from)) msgConds.push(sql`m.created_at >= ${lagosInstant(f.from as LocalDate)}`);
  if (f.to && isLocalDate(f.to)) msgConds.push(sql`m.created_at < ${lagosInstant(addDays(f.to as LocalDate, 1))}`);
  if (msgConds.length) conds.push(sql`exists (select 1 from ${messages} m where m.conversation_id = c.id and m.kind = 'text' and ${sql.join(msgConds, sql` and `)})`);
  const r = await db.execute<{ id: string; kind: ConversationKind; title: string | null; subject_type: SubjectType | null; subject_id: string | null; last_message_at: Date | null; n: number }>(sql`
    select c.id, c.kind, c.title, c.subject_type, c.subject_id, c.last_message_at,
      (select count(*)::int from ${messages} m where m.conversation_id = c.id and m.kind = 'text') as n
    from ${conversations} c
    where ${sql.join(conds, sql` and `)}
    order by coalesce(c.last_message_at, c.created_at) desc
    limit 300`);
  if (!r.rows.length) return [];
  const [people, subjects] = await all(db, [
    () =>
      db
        .select({ conversationId: conversationMembers.conversationId, name: users.name, leftAt: conversationMembers.leftAt })
        .from(conversationMembers)
        .innerJoin(users, eq(users.id, conversationMembers.userId))
        .where(inArray(conversationMembers.conversationId, r.rows.map((x) => x.id)))
        .orderBy(asc(users.name)),
    () => subjectsFor(db, r.rows.map((x) => ({ subjectType: x.subject_type, subjectId: x.subject_id }))),
  ]);
  return r.rows.map((x) => {
    const ps = people.filter((p) => p.conversationId === x.id);
    return {
      id: x.id,
      kind: x.kind,
      displayTitle:
        x.kind === "submission"
          ? subjectTitle(x.subject_id ? subjects.get(x.subject_id) : null)
          : x.kind === "direct"
            ? ps.map((p) => p.name).join(" and ")
            : (x.title ?? listNames(ps.filter((p) => !p.leftAt).map((p) => p.name))),
      people: ps.map((p) => p.name + (p.leftAt ? (x.kind === "submission" ? " (unfollowed)" : " (left)") : "")),
      messageCount: Number(x.n),
      lastMessageAt: x.last_message_at ? new Date(x.last_message_at).toISOString() : null,
    };
  });
}

/**
 * An admin reads any conversation, with deleted messages and earlier versions
 * shown. Reading one they are not in is audited, once per conversation per day
 * (an audit row re-renders open pages, so this page must not audit on every render).
 */
export async function adminLoadConversation(db: Db, actor: Actor | null, id: string, opts: { before?: number } = {}): Promise<MessagesPage> {
  authorize(actor, "messages:admin");
  const c = await getConversation(db, id);
  const me = await getMember(db, c.id, actor.id);
  // A record's discussion is open to everyone who can read the record, so reading it is not recorded.
  if (!me && c.kind !== "submission") await auditAdminRead(db, actor, c);
  return page(db, actor, c, null, true, opts.before);
}

async function auditAdminRead(db: Db, actor: Actor, c: Conversation) {
  const since = lagosInstant(lagosToday());
  const action = "Conversation read by admin";
  const seen = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.userId, actor.id), eq(auditLog.action, action), eq(auditLog.entityType, "conversation"), eq(auditLog.entityId, c.id), sql`${auditLog.at} >= ${since}`))
    .limit(1);
  if (seen.length) return;
  const people = (await memberItems(db, c.id)).map((m) => m.name);
  await db.transaction((tx) =>
    writeAudit(tx, {
      actor: auditActor(actor),
      action,
      module: "admin",
      entityType: "conversation",
      entityId: c.id,
      detail: `${c.kind === "direct" ? "Direct chat" : c.kind === "group" ? `Group${c.title ? ` “${c.title}”` : ""}` : "Discussion"} between ${listNames(people)}.`,
    }),
  );
}

// ---------------------------------------------------------------- discussions on records (12b)

async function findDiscussion(db: DbOrTx, subject: Pick<Subject, "type" | "id">): Promise<Conversation | null> {
  const [c] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.subjectType, subject.type), eq(conversations.subjectId, subject.id)));
  return c ?? null;
}

/** The record's discussion, started (empty) if there is none. */
async function ensureDiscussion(db: DbOrTx, actor: Actor, subject: Subject): Promise<Conversation> {
  const [made] = await db
    .insert(conversations)
    .values({ kind: "submission", subjectType: subject.type, subjectId: subject.id, createdBy: actor.id })
    .onConflictDoNothing({ target: [conversations.subjectType, conversations.subjectId] })
    .returning();
  return made ?? (await findDiscussion(db, subject))!;
}

/** A record's Discussion tab: the record, and its conversation if anyone has posted or followed. */
export async function loadDiscussion(db: DbOrTx, actor: Actor | null, type: SubjectType, id: string, opts: { before?: number } = {}): Promise<DiscussionPage> {
  authorize(actor, "messages:use");
  authorize(actor, "registers:read");
  const subject = await getSubject(db, type, id);
  const c = await findDiscussion(db, subject);
  if (!c) return { subject, page: null };
  const me = await getMember(db, c.id, actor.id);
  return { subject, page: await page(db, actor, c, me, false, opts.before) };
}

/** Post in a record's discussion, starting it with the first message. */
export async function postInDiscussion(
  db: Db,
  actor: Actor | null,
  type: SubjectType,
  id: string,
  input: SendInput,
  store: FileStore = blobStore,
): Promise<{ conversationId: string; message: MessageItem }> {
  authorize(actor, "messages:use");
  authorize(actor, "registers:read");
  cleanBody(input.body, (input.attachments?.length ?? 0) > 0); // an empty message starts nothing
  const subject = await getSubject(db, type, id);
  const c = await ensureDiscussion(db, actor, subject);
  return { conversationId: c.id, message: await sendMessage(db, actor, c.id, input, store) };
}

/** Follow (unread counts, chime and pop-up) or unfollow a record's discussion. */
export async function followDiscussion(db: Db, actor: Actor | null, type: SubjectType, id: string, on: boolean): Promise<void> {
  authorize(actor, "messages:use");
  authorize(actor, "registers:read");
  const subject = await getSubject(db, type, id);
  if (on) {
    const c = await ensureDiscussion(db, actor, subject);
    await follow(db, c.id, [actor.id], "latest");
    return;
  }
  const c = await findDiscussion(db, subject);
  if (!c) return;
  await db
    .update(conversationMembers)
    .set({ leftAt: new Date() })
    .where(and(eq(conversationMembers.conversationId, c.id), eq(conversationMembers.userId, actor.id), isNull(conversationMembers.leftAt)));
}

/** For the record's Summary and the Discussion tab's count. */
export async function discussionSummary(db: DbOrTx, actor: Actor | null, type: SubjectType, id: string): Promise<DiscussionSummary> {
  authorize(actor, "registers:read");
  const empty: DiscussionSummary = { count: 0, last: null, following: false, followers: 0 };
  if (!isUuid(id)) return empty;
  const c = await findDiscussion(db, { type, id });
  if (!c) return empty;
  const live = and(eq(messages.conversationId, c.id), eq(messages.kind, "text"), isNull(messages.deletedAt));
  const [[n], [last], members] = await all(db, [
    () => db.select({ n: sql<number>`count(*)::int` }).from(messages).where(live),
    () =>
      db
        .select({ senderName: users.name, body: messages.body, createdAt: messages.createdAt })
        .from(messages)
        .innerJoin(users, eq(users.id, messages.senderId))
        .where(live)
        .orderBy(desc(messages.id))
        .limit(1),
    () =>
      db
        .select({ userId: conversationMembers.userId })
        .from(conversationMembers)
        .where(and(eq(conversationMembers.conversationId, c.id), isNull(conversationMembers.leftAt))),
  ]);
  return {
    count: Number(n?.n ?? 0),
    last: last ? { senderName: last.senderName, body: truncate(last.body, 200) || "Sent a file", createdAt: last.createdAt.toISOString() } : null,
    following: members.some((m) => m.userId === actor.id),
    followers: members.length,
  };
}

// ---------------------------------------------------------------- files sent with messages (12c)

type CheckedFile = { pathname: string; fileName: string; contentType: string; size: number };

function cleanAttachments(raw: unknown): AttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  const refs = raw
    .filter((r): r is AttachmentRef => !!r && typeof r === "object" && typeof (r as AttachmentRef).pathname === "string")
    .map((r) => ({ pathname: r.pathname.trim(), fileName: (typeof r.fileName === "string" ? r.fileName : "").trim().slice(0, 200) }));
  const unique = [...new Map(refs.map((r) => [r.pathname, r])).values()];
  if (unique.length > MESSAGE_FILES_MAX) throw invalid({ attachments: [`A message can carry at most ${MESSAGE_FILES_MAX} files (${unique.length} chosen).`] });
  return unique;
}

/** Checks each uploaded file in the store; any problem removes them all, with every reason given. */
async function checkAttachments(conversationId: string, refs: AttachmentRef[], store: FileStore): Promise<CheckedFile[]> {
  if (refs.some((r) => !inMessageFolder(conversationId, r.pathname))) throw blocked("Those files were not uploaded for this conversation.");
  const stats = await Promise.all(refs.map((r) => store.stat(r.pathname)));
  const files = refs.map((r, i) => {
    const st = stats[i];
    const contentType = st ? st.contentType.split(";")[0].trim().toLowerCase() : null;
    return { pathname: r.pathname, fileName: r.fileName || r.pathname.split("/").pop()!, contentType, size: st?.size ?? -1 };
  });
  const p = new Problems();
  for (const f of files) if (f.size < 0) p.reason(`The upload of ${f.fileName} did not finish. Try again.`);
  for (const r of messageFileProblems(files.filter((f) => f.size >= 0).map((f) => ({ name: f.fileName, type: f.contentType, size: f.size })))) p.reason(r);
  if (p.any) {
    await store.remove(refs.map((r) => r.pathname));
    p.throwIfAny();
  }
  return files.map((f) => ({ ...f, contentType: f.contentType! }));
}

/**
 * Before the browser is given an upload token: the person may post in this
 * conversation, and the file goes in its folder. Returns the token's limits.
 */
export async function authorizeMessageUpload(db: DbOrTx, actor: Actor | null, conversationId: string, pathname: string) {
  authorize(actor, "messages:use");
  const c = await getConversation(db, conversationId);
  await requirePoster(db, actor, c);
  if (!inMessageFolder(c.id, pathname)) throw blocked("That upload path is not allowed.");
  return { allowedContentTypes: Object.keys(MESSAGE_FILE_TYPES), maximumSizeInBytes: MESSAGE_FILE_MAX_BYTES, addRandomSuffix: false };
}

/**
 * A message file to stream: to someone who may read the conversation (and saw
 * the message: not deleted, not after they left), or to an admin. Null otherwise.
 */
export async function openMessageFile(db: DbOrTx, actor: Actor | null, fileId: string, store: FileStore = blobStore) {
  authorize(actor, "messages:use");
  if (!isUuid(fileId)) return null;
  const [row] = await db
    .select({ f: messageFiles, deletedAt: messages.deletedAt, createdAt: messages.createdAt })
    .from(messageFiles)
    .innerJoin(messages, eq(messages.id, messageFiles.messageId))
    .where(eq(messageFiles.id, fileId));
  if (!row) return null;
  if (!can(actor, "messages:admin")) {
    const c = await getConversation(db, row.f.conversationId);
    let me: Member | null;
    try {
      me = await requireReader(db, actor, c);
    } catch {
      return null;
    }
    if (row.deletedAt) return null;
    if (c.kind !== "submission" && me?.leftAt && row.createdAt > me.leftAt) return null;
  }
  const body = await store.open(row.f.blobPath);
  return body ? { file: row.f, ...body } : null;
}


/** The id of a record's discussion, started (empty) if needed: files are uploaded into its folder before the first message is sent. */
export async function openDiscussion(db: DbOrTx, actor: Actor | null, type: SubjectType, id: string): Promise<string> {
  authorize(actor, "messages:use");
  authorize(actor, "registers:read");
  const subject = await getSubject(db, type, id);
  return (await ensureDiscussion(db, actor, subject)).id;
}
