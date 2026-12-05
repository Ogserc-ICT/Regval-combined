/**
 * Emails sent from the app (Phase 13, docs/PLAN.md §11m).
 *
 * Every email is recorded before Microsoft 365 is asked to send it ("sending"), then marked
 * "sent" or "failed" in a transaction with its audit entry. The call to Microsoft is never
 * inside a database transaction, and a failure never undoes anything else. "Sent" means
 * Microsoft 365 accepted it: a later bounce arrives in the sending mailbox, not here.
 */
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { BODY_MAX, checkRecipients, emailTransport, graphConfig, redirectAddress, secretExpiry, SUBJECT_MAX, type SecretExpiry, type Transport } from "@/domain/email";
import type { LocalDate } from "@/domain/dates";
import type { Permission } from "@/domain/roles";
import { auditActor, authorize, type Actor } from "../auth/actor";
import { writeAudit, type AuditModule } from "../audit";
import type { Db, DbOrTx, Tx } from "../db/connect";
import { emailMessages, users, type EmailKind, type EmailStatus } from "../db/schema";
import { blocked, Problems, ServiceError } from "../errors";
import { getMailer, MailError, type Attachment, type Mailer, type SendOutcome } from "../email/mailer";
import { lagosToday } from "../time";
import { getSettings, updateSettings } from "./settings";

export const EMAIL_KIND_LABELS: Record<EmailKind, string> = {
  test: "Test email",
  acknowledgement: "Acknowledgement letter",
  deficiency: "Deficiency notice",
  certificate: "CERT-01 certificate",
  receipt: "Payment receipt",
};

export type EmailRow = typeof emailMessages.$inferSelect;

export type SendEmailInput = {
  kind: EmailKind;
  submissionId: string | null;
  documentId?: string | null;
  reference?: string | null;
  to: string | readonly string[];
  cc?: string | readonly string[];
  subject: string;
  body: string;
  attachment?: Attachment | null;
};

export type SendEmailOptions = {
  permission: Permission;
  mailer?: Mailer;
  /**
   * Runs in the transaction that marks the email sent: records what sending means for the
   * document (13b: its sent date). Returns the sent date it set, if any, and a line for the audit.
   */
  onSent?: (tx: Tx, today: LocalDate) => Promise<{ sentDateSet: LocalDate | null; note?: string } | void>;
  /** Kept copy of the attachment (13b); set before sending. */
  attachmentCopy?: { path: string; sha256: string } | null;
};

const auditModule = (kind: EmailKind): AuditModule => (kind === "test" ? "admin" : "registration");

function recipientsLine(to: string[], cc: string[]) {
  return `to ${to.join(", ")}${cc.length ? `; CC ${cc.join(", ")}` : ""}`;
}

/** Send one email and record it. Throws a "blocked" ServiceError naming the reason when it does not go. */
export async function sendEmail(db: Db, actor: Actor | null, input: SendEmailInput, opts: SendEmailOptions): Promise<EmailRow> {
  authorize(actor, opts.permission);
  const mailer = opts.mailer ?? getMailer();
  const problems = new Problems();
  const r = checkRecipients(input.to, input.cc ?? []);
  for (const p of r.problems) problems.field(p.field, p.message);
  const subject = input.subject.trim();
  const body = input.body.replace(/\r\n/g, "\n").trim();
  if (!subject) problems.field("subject", "Enter a subject.");
  else if (subject.length > SUBJECT_MAX) problems.field("subject", `The subject is too long (at most ${SUBJECT_MAX} characters).`);
  if (!body) problems.field("body", "Enter a message.");
  else if (body.length > BODY_MAX) problems.field("body", `The message is too long (at most ${BODY_MAX.toLocaleString("en-NG")} characters).`);
  problems.throwIfAny();
  if (!mailer.ready) throw blocked(mailer.notReady ?? "Email is not set up.");

  const settings = await getSettings(db);
  const now = new Date();
  const att = input.attachment ?? null;
  const [row] = await db
    .insert(emailMessages)
    .values({
      kind: input.kind,
      submissionId: input.submissionId,
      documentId: input.documentId ?? null,
      reference: input.reference ?? null,
      transport: mailer.transport,
      fromAddress: settings.emailFrom,
      toAddresses: r.to,
      ccAddresses: r.cc,
      subject,
      body,
      attachmentPath: opts.attachmentCopy?.path ?? null,
      attachmentName: att?.name ?? null,
      attachmentType: att?.contentType ?? null,
      attachmentSize: att ? att.bytes.byteLength : null,
      attachmentSha256: opts.attachmentCopy?.sha256 ?? null,
      status: "sending",
      attempts: 1,
      sentBy: actor.id,
      lastAttemptBy: actor.id,
      lastAttemptAt: now,
      createdAt: now,
    })
    .returning();
  return deliver(db, actor, row, att, mailer, opts);
}

/**
 * Try a recorded email again: one that failed, or one left "sending" past STUCK_AFTER_MS (the
 * server stopped mid-send; it may have gone). Same record, same recipients and text, the same
 * kept attachment. Throws "blocked" when it is already sent or another attempt is under way.
 */
export async function resendEmail(db: Db, actor: Actor | null, emailId: string, attachment: Attachment | null, opts: SendEmailOptions): Promise<EmailRow> {
  authorize(actor, opts.permission);
  const mailer = opts.mailer ?? getMailer();
  if (!mailer.ready) throw blocked(mailer.notReady ?? "Email is not set up.");
  const now = new Date();
  const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS);
  const [row] = await db
    .update(emailMessages)
    .set({ status: "sending", attempts: sql`${emailMessages.attempts} + 1`, lastAttemptBy: actor.id, lastAttemptAt: now })
    .where(
      and(
        eq(emailMessages.id, emailId),
        sql`(${emailMessages.status} = 'failed' or (${emailMessages.status} = 'sending' and (${emailMessages.lastAttemptAt} is null or ${emailMessages.lastAttemptAt} < ${stuckBefore})))`,
      ),
    )
    .returning();
  if (!row) throw blocked("This email has already gone, or is being sent now: refresh the page.");
  if (row.transport !== mailer.transport) {
    // Recorded on a deployment that only logged it; never send it for real from here.
    await db.update(emailMessages).set({ status: "failed", error: "Recorded by a deployment that does not send email; send the document again." }).where(eq(emailMessages.id, row.id));
    throw blocked("This email was recorded by a deployment that does not send email. Send the document again instead.");
  }
  return deliver(db, actor, row, attachment, mailer, opts);
}

/** Ask the mailer to send a recorded email, then mark it sent or failed. */
async function deliver(db: Db, actor: Actor, row: EmailRow, att: Attachment | null, mailer: Mailer, opts: SendEmailOptions): Promise<EmailRow> {
  const label = EMAIL_KIND_LABELS[row.kind];
  let out: SendOutcome;
  try {
    out = await mailer.send({
      trackingId: row.id,
      from: row.fromAddress,
      to: row.toAddresses,
      cc: row.ccAddresses,
      subject: row.subject,
      text: row.body,
      attachments: att ? [att] : [],
    });
  } catch (e) {
    const message = e instanceof MailError ? e.message : "Something went wrong while sending; the email may not have gone.";
    const detail = e instanceof MailError ? e.detail : e instanceof Error ? e.message : String(e);
    if (!(e instanceof MailError)) console.error(`email ${row.id} failed`, e);
    await db.transaction(async (tx) => {
      await tx.update(emailMessages).set({ status: "failed", error: message, errorDetail: detail || null }).where(and(eq(emailMessages.id, row.id), sql`${emailMessages.status} <> 'sent'`));
      await writeAudit(tx, {
        actor: auditActor(actor),
        action: "Email failed",
        module: auditModule(row.kind),
        entityType: row.submissionId ? "submission" : "email",
        entityId: row.submissionId ?? row.id,
        reference: row.reference,
        detail: `${label} ${recipientsLine(row.toAddresses, row.ccAddresses)} not sent: ${message}`,
        data: { emailId: row.id, error: message, detail },
      });
    });
    throw blocked(`Not sent: ${message}`);
  }

  const how = out.transport === "log" ? " (not really sent: this deployment only logs emails)" : out.redirectedTo ? ` (test copy: went only to ${out.redirectedTo})` : "";
  const markSent = (tx: Tx, effect: { sentDateSet: LocalDate | null; note?: string }) =>
    tx
      .update(emailMessages)
      .set({ status: "sent", sentAt: new Date(), requestId: out.requestId, redirectedTo: out.redirectedTo, error: null, errorDetail: null, sentDateSet: effect.sentDateSet })
      .where(eq(emailMessages.id, row.id))
      .returning()
      .then(async ([done]) => {
        await writeAudit(tx, {
          actor: auditActor(actor),
          action: row.kind === "test" ? "Test email sent" : `${label} emailed`,
          module: auditModule(row.kind),
          entityType: row.submissionId ? "submission" : "email",
          entityId: row.submissionId ?? row.id,
          reference: row.reference,
          detail: [`${label} ${recipientsLine(row.toAddresses, row.ccAddresses)}${how}`, effect.note].filter(Boolean).join(". "),
          data: { emailId: row.id, from: row.fromAddress, to: row.toAddresses, cc: row.ccAddresses, subject: row.subject, transport: out.transport, requestId: out.requestId, redirectedTo: out.redirectedTo, sentDateSet: effect.sentDateSet },
        });
        return done;
      });

  try {
    return await db.transaction(async (tx) => markSent(tx, (await opts.onSent?.(tx, lagosToday())) ?? { sentDateSet: null }));
  } catch (e) {
    // The email went; only recording what it means for the document failed. Keep it as sent and say so.
    const why = e instanceof ServiceError ? e.reasons.join(" ") : e instanceof Error ? e.message : String(e);
    if (!(e instanceof ServiceError)) console.error(`email ${row.id}: sent, but recording its effect failed`, e);
    return db.transaction(async (tx) => markSent(tx, { sentDateSet: null, note: `The sent date was not recorded: ${why}` }));
  }
}

/** Admin › Email: a test email to yourself from the sending mailbox. */
export async function sendTestEmail(db: Db, actor: Actor | null, mailer?: Mailer): Promise<EmailRow> {
  authorize(actor, "email:settings");
  const settings = await getSettings(db);
  return sendEmail(
    db,
    actor,
    {
      kind: "test",
      submissionId: null,
      to: actor.email,
      subject: "Test email from the OGSERC Registration app",
      body: [
        `This is a test email sent by ${actor.name} from Admin › Email in the OGSERC Registration app.`,
        "",
        `It was sent from ${settings.emailFrom} through Microsoft 365. If it arrived, the app can email documents to operators, and a copy of this email is in that mailbox's Sent Items.`,
        "",
        "Nothing needs doing.",
      ].join("\n"),
    },
    { permission: "email:settings", mailer },
  );
}

/** Admin › Email: change the sending mailbox (audited as a setting change). */
export async function setSendingMailbox(db: Db, actor: Actor | null, address: string) {
  authorize(actor, "email:settings");
  return updateSettings(db, actor, { emailFrom: address.trim().toLowerCase() });
}

export type EmailListRow = EmailRow & { sentByName: string; lastAttemptByName: string | null };

export async function listEmails(db: DbOrTx, opts: { submissionId?: string; kind?: EmailKind; limit?: number } = {}): Promise<EmailListRow[]> {
  const by = alias(users, "sent_by_user");
  const last = alias(users, "last_attempt_user");
  const where: SQL[] = [];
  if (opts.submissionId) where.push(eq(emailMessages.submissionId, opts.submissionId));
  if (opts.kind) where.push(eq(emailMessages.kind, opts.kind));
  const rows = await db
    .select({ e: emailMessages, sentByName: by.name, lastAttemptByName: last.name })
    .from(emailMessages)
    .innerJoin(by, eq(by.id, emailMessages.sentBy))
    .leftJoin(last, eq(last.id, emailMessages.lastAttemptBy))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(emailMessages.createdAt))
    .limit(opts.limit ?? 50);
  return rows.map((r) => ({ ...r.e, sentByName: r.sentByName, lastAttemptByName: r.lastAttemptByName }));
}

/** An email still "sending" after this long was cut off (the server stopped mid-send). */
export const STUCK_AFTER_MS = 5 * 60_000;

export function displayStatus(row: Pick<EmailRow, "status" | "lastAttemptAt" | "transport">, now = Date.now()): { label: string; tone: "accent" | "warn" | "danger" | "neutral" } {
  const s: EmailStatus = row.status;
  if (s === "sent") return row.transport === "log" ? { label: "Logged, not sent", tone: "neutral" } : { label: "Sent", tone: "accent" };
  if (s === "failed") return { label: "Failed", tone: "danger" };
  const stuck = row.lastAttemptAt && now - row.lastAttemptAt.getTime() > STUCK_AFTER_MS;
  return stuck ? { label: "Not confirmed", tone: "warn" } : { label: "Sending…", tone: "warn" };
}

export type EmailSetup = {
  transport: Transport;
  production: boolean;
  from: string;
  ready: boolean;
  notReady: string | null;
  missing: string[];
  expiry: SecretExpiry;
  redirectTo: string | null;
  lastTest: EmailRow | null;
  lastTestOk: EmailRow | null;
};

/** What Admin › Email and the go-live check show. */
export async function emailSetup(db: DbOrTx, env: NodeJS.ProcessEnv = process.env): Promise<EmailSetup> {
  const settings = await getSettings(db);
  const transport = emailTransport(env);
  const mailer = getMailer(env);
  const tests = await db.select().from(emailMessages).where(and(eq(emailMessages.kind, "test"), isNull(emailMessages.submissionId))).orderBy(desc(emailMessages.createdAt)).limit(20);
  return {
    transport,
    production: env.VERCEL_ENV === "production",
    from: settings.emailFrom,
    ready: mailer.ready,
    notReady: mailer.notReady,
    missing: transport === "graph" ? graphConfig(env).missing : [],
    expiry: secretExpiry(env.MS_CLIENT_SECRET_EXPIRES, lagosToday()),
    redirectTo: redirectAddress(env),
    lastTest: tests[0] ?? null,
    lastTestOk: tests.find((t) => t.status === "sent" && t.transport === "graph") ?? null,
  };
}
