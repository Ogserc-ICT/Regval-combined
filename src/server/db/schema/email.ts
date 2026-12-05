/**
 * Emails sent from the app (Phase 13, docs/PLAN.md §11m). One row per email, written before
 * Microsoft 365 is asked to send it ("sending") and marked "sent" or "failed" after; a failed
 * email can be tried again and keeps the same row. Nothing is ever deleted except with its
 * Register entry (Admin › Data management); what was sent, to whom and by whom is locked.
 */
import { sql } from "drizzle-orm";
import { bigint, check, date, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { submissions } from "./registration";

export const EMAIL_KINDS = ["test", "acknowledgement", "deficiency", "certificate", "receipt"] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

export const EMAIL_STATUSES = ["sending", "sent", "failed"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const emailMessages = pgTable(
  "email_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull().$type<EmailKind>(),
    /** The Register entry it is about; null for a test email. */
    submissionId: uuid("submission_id").references(() => submissions.id),
    /** The deficiency notice or payment it carries, for those documents. */
    documentId: uuid("document_id"),
    /** The business number on the document (ACK, DEF, REG, PAY), as shown to staff. */
    reference: text("reference"),
    /** "graph" (Microsoft 365) or "log" (development and previews: not sent). */
    transport: text("transport").notNull().$type<"graph" | "log">(),
    fromAddress: text("from_address").notNull(),
    toAddresses: text("to_addresses").array().notNull(),
    ccAddresses: text("cc_addresses").array().notNull().default(sql`'{}'::text[]`),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    /** The exact PDF sent, kept in the private Blob store (13b). */
    attachmentPath: text("attachment_path").unique(),
    attachmentName: text("attachment_name"),
    attachmentType: text("attachment_type"),
    attachmentSize: bigint("attachment_size", { mode: "number" }),
    attachmentSha256: text("attachment_sha256"),
    status: text("status").notNull().$type<EmailStatus>(),
    /** The last failure, in plain words for staff; `errorDetail` is Microsoft's own, for IT. */
    error: text("error"),
    errorDetail: text("error_detail"),
    /** Microsoft's request-id for the call that sent it. */
    requestId: text("request_id"),
    /** Outside production: the one address it went to instead (EMAIL_REDIRECT_TO). */
    redirectedTo: text("redirected_to"),
    attempts: integer("attempts").notNull().default(0),
    sentBy: uuid("sent_by")
      .notNull()
      .references(() => users.id),
    lastAttemptBy: uuid("last_attempt_by").references(() => users.id),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** The sent date this email recorded on the document (Lagos date), when it set one. */
    sentDateSet: date("sent_date_set", { mode: "string" }),
  },
  (t) => [
    check("email_messages_kind_check", sql`${t.kind} in ('test', 'acknowledgement', 'deficiency', 'certificate', 'receipt')`),
    check("email_messages_status_check", sql`${t.status} in ('sending', 'sent', 'failed')`),
    check("email_messages_transport_check", sql`${t.transport} in ('graph', 'log')`),
    check("email_messages_subject_check", sql`(${t.kind} = 'test') = (${t.submissionId} is null)`),
    check("email_messages_sent_check", sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`),
    index("email_messages_submission_idx").on(t.submissionId, t.createdAt),
    index("email_messages_created_idx").on(t.createdAt),
  ],
);
