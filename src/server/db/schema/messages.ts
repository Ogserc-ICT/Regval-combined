/**
 * Staff messaging (docs/PLAN.md §11l, Phase 12). Messages stay out of the audit
 * chain: every audit row re-renders every open page (8a), so a message would
 * refresh every screen. Instead each message row carries `rev`, drawn from one
 * sequence and taken again on every edit or deletion, so an open conversation
 * asks only for what changed since the `rev` it last saw.
 */
import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, index, integer, pgSequence, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";

export const messageRevSeq = pgSequence("message_rev_seq", { startWith: 1, increment: 1 });

export const CONVERSATION_KINDS = ["direct", "group", "submission"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

/** What a discussion (kind "submission") is about: a Register entry or an own-use notification (12b). */
export const SUBJECT_TYPES = ["submission", "own_use"] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull().$type<ConversationKind>(),
    /** Groups only. */
    title: text("title"),
    /** Direct chats only: the two people's ids, sorted and joined by ":", so a pair has one chat. */
    directKey: text("direct_key").unique(),
    /** Discussions only: the record it belongs to (no foreign key: two tables). One discussion per record. */
    subjectType: text("subject_type").$type<SubjectType>(),
    subjectId: uuid("subject_id"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  },
  (t) => [
    check("conversations_kind_check", sql`${t.kind} in ('direct', 'group', 'submission')`),
    check("conversations_direct_key_check", sql`(${t.kind} = 'direct') = (${t.directKey} is not null)`),
    check("conversations_subject_check", sql`(${t.kind} = 'submission') = (${t.subjectType} is not null and ${t.subjectId} is not null)`),
    check("conversations_subject_type_check", sql`${t.subjectType} is null or ${t.subjectType} in ('submission', 'own_use')`),
    uniqueIndex("conversations_subject_uq").on(t.subjectType, t.subjectId),
    index("conversations_last_message_idx").on(t.lastMessageAt),
  ],
);

/**
 * Who is in a conversation. Someone who leaves or is removed keeps a row with
 * `left_at`, and still sees what was said up to then.
 */
export const conversationMembers = pgTable(
  "conversation_members",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
    /** The newest message id this person has seen here (0: none). */
    lastReadMessageId: bigint("last_read_message_id", { mode: "number" }).notNull().default(0),
    /** No chime or pop-up for this conversation; it still counts as unread. */
    muted: boolean("muted").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.userId] }), index("conversation_members_user_idx").on(t.userId)],
);

export const MESSAGE_KINDS = ["text", "system"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const messages = pgTable(
  "messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    /** "system": a line such as "Ada added Tunde", written by the app. */
    kind: text("kind").notNull().default("text").$type<MessageKind>(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id),
    /** Empty only when the message is files alone (12c). */
    body: text("body").notNull(),
    replyToId: bigint("reply_to_id", { mode: "number" }),
    /** People @mentioned (12b); each is notified once, when first mentioned. */
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** Deleting hides a message; its text stays in the database. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id),
    deletedReason: text("deleted_reason"),
    /** Taken from message_rev_seq on insert, edit and deletion. */
    rev: bigint("rev", { mode: "number" })
      .notNull()
      .default(sql`nextval('message_rev_seq')`),
  },
  (t) => [
    check("messages_kind_check", sql`${t.kind} in ('text', 'system')`),
    check("messages_body_length_check", sql`char_length(${t.body}) <= 4000`),
    index("messages_conversation_idx").on(t.conversationId, t.id),
    index("messages_conversation_rev_idx").on(t.conversationId, t.rev),
  ],
);

/** Every earlier text of an edited message. */
export const messageEdits = pgTable(
  "message_edits",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    messageId: bigint("message_id", { mode: "number" })
      .notNull()
      .references(() => messages.id),
    previousBody: text("previous_body").notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("message_edits_message_idx").on(t.messageId)],
);

/**
 * Files sent with a message (12c): PDF, JPEG or PNG, up to 5 per message, kept in
 * the private Blob store under messages/{conversation id}/. A deleted message's
 * files stay stored (an admin can still open them); only clearing erases them.
 */
export const messageFiles = pgTable(
  "message_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: bigint("message_id", { mode: "number" })
      .notNull()
      .references(() => messages.id),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    blobPath: text("blob_path").notNull().unique(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    position: integer("position").notNull().default(0),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("message_files_message_idx").on(t.messageId), index("message_files_conversation_idx").on(t.conversationId)],
);
