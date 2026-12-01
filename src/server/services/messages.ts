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
 */
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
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
  type ConversationKind,
  type ConversationSummary,
  type ConversationView,
  type MemberItem,
  type MessageAlert,
  type MessageChanges,
  type MessageItem,
  type MessagesPage,
  type MessagesPulse,
  type StaffOption,
} from "@/lib/messages";
import { auditActor, authorize, can, type Actor } from "../auth/actor";
import { writeAudit } from "../audit";
import { all, type Db, type DbOrTx, type Tx } from "../db/connect";
import { auditLog, conversationMembers, conversations, messageEdits, messages, userRoles, users } from "../db/schema";
import { blocked, forbidden, invalid, notFound, Problems } from "../errors";
import { lagosToday } from "../time";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

type Conversation = typeof conversations.$inferSelect;
type Member = typeof conversationMembers.$inferSelect;

const nextRev = sql`nextval('message_rev_seq')`;
const isActiveUser = sql<boolean>`(${users.active} and ${users.removedAt} is null)`;

// ---------------------------------------------------------------- text

/** Plain text: line endings unified, trailing spaces and blank edges trimmed. */
export function cleanBody(raw: unknown): string {
  const text = (typeof raw === "string" ? raw : "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
  const p = new Problems();
  if (!text.trim()) p.field("body", "Type a message.");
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

/** A member, still in the conversation: the only people who may post. */
async function requirePoster(db: DbOrTx, actor: Actor, c: Conversation): Promise<Member> {
  const m = await getMember(db, c.id, actor.id);
  if (!m) throw notFound("Conversation");
  if (m.leftAt) throw blocked("You are no longer in this group, so you cannot post in it.");
  return m;
}

/** Messages a member may see: all of them, or up to when they left. */
const visibleTo = (m: Member | null): SQL | undefined => (m?.leftAt ? sql`${messages.createdAt} <= ${m.leftAt}` : undefined);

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
  let readOnlyReason: string | null = null;
  if (!me) readOnlyReason = "You are reading this conversation as an admin. You are not in it, so you cannot post here.";
  else if (me.leftAt) readOnlyReason = "You are no longer in this group. You can read what was said until you left.";
  else if (c.kind === "direct" && others[0] && !others[0].active) readOnlyReason = `${others[0].name}'s account is not active, so they cannot read new messages.`;
  return {
    id: c.id,
    kind: c.kind,
    title: c.title,
    displayTitle: displayTitle(c, others),
    createdById: c.createdBy,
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
  const [replies, edits] = await all(db, [
    () =>
      replyIds.length
        ? db
            .select({ id: messages.id, senderName: users.name, body: messages.body, deletedAt: messages.deletedAt })
            .from(messages)
            .innerJoin(users, eq(users.id, messages.senderId))
            .where(inArray(messages.id, replyIds))
        : Promise.resolve([]),
    () => (editedIds.length ? db.select().from(messageEdits).where(inArray(messageEdits.messageId, editedIds)).orderBy(asc(messageEdits.id)) : Promise.resolve([])),
  ]);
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
      replyTo: reply ? { id: Number(reply.id), senderName: reply.senderName, body: reply.deletedAt ? null : truncate(reply.body, 140) } : null,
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

async function maxRev(db: DbOrTx, conversationId: string, me: Member | null): Promise<number> {
  const [r] = await db
    .select({ rev: sql<string | null>`max(${messages.rev})` })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), visibleTo(me)));
  return Number(r?.rev ?? 0);
}

async function page(db: DbOrTx, actor: Actor, c: Conversation, me: Member | null, adminMode: boolean, before?: number): Promise<MessagesPage> {
  const where = and(eq(messages.conversationId, c.id), visibleTo(me), before ? lt(messages.id, before) : undefined);
  const [conversation, rows, rev] = await all(db, [
    () => buildView(db, actor, c, me, adminMode),
    () => loadItems(db, where, "desc", PAGE_SIZE + 1, adminMode),
    () => maxRev(db, c.id, me),
  ]);
  return { conversation, messages: rows.slice(0, PAGE_SIZE).reverse(), hasOlder: rows.length > PAGE_SIZE, rev };
}

/** A conversation the actor is (or was) in: the latest messages, or those before `before`. */
export async function loadConversation(db: DbOrTx, actor: Actor | null, id: string, opts: { before?: number } = {}): Promise<MessagesPage> {
  authorize(actor, "messages:use");
  const c = await getConversation(db, id);
  const me = await getMember(db, c.id, actor.id);
  if (!me) throw notFound("Conversation");
  return page(db, actor, c, me, false, opts.before);
}

/** What changed in a conversation since `sinceRev`: new, edited and deleted messages, and its people. */
export async function conversationChanges(db: DbOrTx, actor: Actor | null, id: string, sinceRev: number): Promise<MessageChanges> {
  authorize(actor, "messages:use");
  const c = await getConversation(db, id);
  const me = await getMember(db, c.id, actor.id);
  if (!me) throw notFound("Conversation");
  const since = Number.isSafeInteger(sinceRev) && sinceRev > 0 ? sinceRev : 0;
  const [conversation, rows] = await all(db, [
    () => buildView(db, actor, c, me, false),
    () => loadItems(db, and(eq(messages.conversationId, c.id), visibleTo(me), gt(messages.rev, since)), "asc", 500, false),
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

export async function sendMessage(db: Db, actor: Actor | null, conversationId: string, input: { body: unknown; replyToId?: number | null }): Promise<MessageItem> {
  authorize(actor, "messages:use");
  const body = cleanBody(input.body);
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
        .where(and(eq(messages.id, input.replyToId), eq(messages.conversationId, c.id), visibleTo(me)));
      if (!r || r.kind !== "text") throw invalid({ replyToId: ["The message you are replying to is not in this conversation."] });
      replyToId = Number(r.id);
    }
    const [m] = await tx.insert(messages).values({ conversationId: c.id, senderId: actor.id, body, replyToId }).returning({ id: messages.id, createdAt: messages.createdAt });
    await tx.update(conversations).set({ lastMessageAt: m.createdAt }).where(eq(conversations.id, c.id));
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
      await tx.insert(messageEdits).values({ messageId: m.id, previousBody: m.body, editedAt: now });
      await tx.update(messages).set({ body, editedAt: now, rev: nextRev }).where(eq(messages.id, m.id));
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

/** The actor's conversations, newest first, with unread counts and the last line. */
export async function listConversations(db: DbOrTx, actor: Actor | null): Promise<ConversationSummary[]> {
  authorize(actor, "messages:use");
  const r = await db.execute<SummaryRow>(sql`
    select c.id, c.kind, c.title, c.last_message_at, c.created_at, cm.left_at, cm.muted,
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
    where cm.user_id = ${actor.id} and c.kind <> 'submission'
    order by coalesce(c.last_message_at, c.created_at) desc
    limit 300`);
  const rows = r.rows;
  if (!rows.length) return [];
  const people = await db
    .select({ conversationId: conversationMembers.conversationId, userId: conversationMembers.userId, name: users.name, leftAt: conversationMembers.leftAt })
    .from(conversationMembers)
    .innerJoin(users, eq(users.id, conversationMembers.userId))
    .where(inArray(conversationMembers.conversationId, rows.map((x) => x.id)))
    .orderBy(asc(users.name));
  return rows.map((x) => {
    const others = people.filter((p) => p.conversationId === x.id && p.userId !== actor.id).map((p) => ({ name: p.name, left: !!p.leftAt }));
    return {
      id: x.id,
      kind: x.kind,
      displayTitle: displayTitle({ kind: x.kind, title: x.title }, others),
      others: others.filter((o) => !o.left).map((o) => o.name),
      last: x.lm_at
        ? { senderName: x.lm_sender ?? "", body: x.lm_deleted ? null : truncate(x.lm_body ?? "", 120), kind: x.lm_kind ?? "text", createdAt: new Date(x.lm_at).toISOString(), mine: x.lm_sender_id === actor.id }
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
      db.execute<{ id: string; conversation_id: string; body: string; sender: string; kind: ConversationKind; title: string | null }>(sql`
        select m.id, m.conversation_id, m.body, u.name as sender, c.kind, c.title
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
    const firstLine = n.body.split("\n").find((l) => l.trim()) ?? "";
    alert = {
      id: Number(n.id),
      conversationId: n.conversation_id,
      senderName: n.sender,
      title: n.kind === "group" ? `${n.sender} in ${n.title ?? "a group"}` : n.sender,
      preview: truncate(firstLine, 100),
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
  const r = await db.execute<{ id: string; kind: ConversationKind; title: string | null; last_message_at: Date | null; n: number }>(sql`
    select c.id, c.kind, c.title, c.last_message_at,
      (select count(*)::int from ${messages} m where m.conversation_id = c.id and m.kind = 'text') as n
    from ${conversations} c
    where ${sql.join(conds, sql` and `)}
    order by coalesce(c.last_message_at, c.created_at) desc
    limit 300`);
  if (!r.rows.length) return [];
  const people = await db
    .select({ conversationId: conversationMembers.conversationId, name: users.name, leftAt: conversationMembers.leftAt })
    .from(conversationMembers)
    .innerJoin(users, eq(users.id, conversationMembers.userId))
    .where(inArray(conversationMembers.conversationId, r.rows.map((x) => x.id)))
    .orderBy(asc(users.name));
  return r.rows.map((x) => {
    const ps = people.filter((p) => p.conversationId === x.id);
    return {
      id: x.id,
      kind: x.kind,
      displayTitle: x.kind === "direct" ? ps.map((p) => p.name).join(" and ") : (x.title ?? listNames(ps.filter((p) => !p.leftAt).map((p) => p.name))),
      people: ps.map((p) => p.name + (p.leftAt ? " (left)" : "")),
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
  if (!me) await auditAdminRead(db, actor, c);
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
