/**
 * Admin data tools (Admin › Data management): clear chosen registers and setup
 * (up to a factory reset), and delete single entries. Admin only; clearing
 * also needs the admin's password. Staff accounts and roles are always kept,
 * and the audit log is never cleared: every clear and delete is recorded in it.
 *
 * The database refuses deletes by default (migration 0003). These functions
 * set `ogserc.allow_delete` for their own transaction only (migration 0013).
 */
import { verifyPassword } from "better-auth/crypto";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import holidaySeed from "../../../seed/data/holidays.json";
import referenceSeed from "../../../seed/data/reference.json";
import { auditActor, authorize, type Actor } from "../auth/actor";
import { writeAudit } from "../audit";
import type { Db, DbOrTx, Tx } from "../db/connect";
import {
  accounts,
  conversationMembers,
  conversations,
  activities,
  counters,
  dailyReviewRuns,
  deficiencyNotices,
  emailMessages,
  emailTemplates,
  documentChecklist,
  evaluationAnswers,
  evaluations,
  feeSchedule,
  formDrafts,
  handoverBatches,
  handoverLines,
  holidays,
  listItems,
  messageEdits,
  messageFiles,
  messages,
  notifications,
  ownUseNotifications,
  ownUseUnits,
  payments,
  settings,
  signatories,
  submissionFiles,
  submissionLicences,
  submissionOtherActivities,
  submissions,
} from "../db/schema";
import { blocked, notFound, Problems } from "../errors";
import { blobStore, type FileStore } from "../blob";

/** What can be cleared. `recommended` groups are ticked by default (a factory reset of the entries). */
export const CLEAR_GROUPS = {
  register: { label: "Register entries", detail: "Every submission with its payments, documents checklist, uploaded files, evaluation, deficiency notices and the emails sent about it", recommended: true, setup: false },
  ownUse: { label: "Own-use notifications", detail: "Every notification with its generator units, payments and documents checklist", recommended: true, setup: false },
  handover: { label: "Payment handover batches", detail: "Every batch prepared for the Revenue Registry. Cleared only together with Register entries and Own-use notifications, so no payment is handed over twice", recommended: true, setup: false },
  notifications: { label: "Notifications", detail: "Everyone's bell notifications", recommended: true, setup: false },
  messages: { label: "Messages", detail: "Every staff conversation and discussion, message, earlier version of an edited message and file sent. Not ticked by default: messages are kept until an admin clears them", recommended: false, setup: false },
  drafts: { label: "Saved form drafts", detail: "Typing kept across an idle sign-out", recommended: true, setup: false },
  dailyReview: { label: "Daily review history", detail: "The record of past daily review runs (it can run again today)", recommended: false, setup: false },
  settings: { label: "Settings", detail: "Every setting back to its default, including the Effective Date placeholder and the email templates and standing copies", recommended: false, setup: true },
  fees: { label: "Fee table and activity map", detail: "Back to the workbook's Schedule 3 values and activity categories", recommended: false, setup: true },
  lists: { label: "Drop-down lists", detail: "Back to the workbook's lists (values you added are removed)", recommended: false, setup: true },
  holidays: { label: "Holidays", detail: "Back to the workbook's holiday list", recommended: false, setup: true },
  signatories: { label: "Signatories", detail: "Back to the seed: Jide Onakoya, Chairman / CEO, unconfirmed; no Secretary to the Commission", recommended: false, setup: true },
} as const;
export type ClearGroup = keyof typeof CLEAR_GROUPS;
export const isClearGroup = (g: string): g is ClearGroup => g in CLEAR_GROUPS;

const allowDeletes = (tx: Tx) => tx.execute(sql`select set_config('ogserc.allow_delete', 'on', true)`);
async function n(tx: DbOrTx, q: ReturnType<typeof sql>): Promise<number> {
  const r = await tx.execute<{ n: number }>(q);
  return Number(r.rows[0]?.n ?? 0);
}

/** How many records each group holds now (shown next to each checkbox). */
export async function dataCounts(db: DbOrTx): Promise<Record<ClearGroup, number>> {
  return {
    register: await n(db, sql`select count(*)::int as n from ${submissions}`),
    ownUse: await n(db, sql`select count(*)::int as n from ${ownUseNotifications}`),
    handover: await n(db, sql`select count(*)::int as n from ${handoverBatches}`),
    notifications: await n(db, sql`select count(*)::int as n from ${notifications}`),
    messages: await n(db, sql`select count(*)::int as n from ${messages} where ${messages.kind} = 'text'`),
    drafts: await n(db, sql`select count(*)::int as n from ${formDrafts}`),
    dailyReview: await n(db, sql`select count(*)::int as n from ${dailyReviewRuns}`),
    settings: await n(db, sql`select count(*)::int as n from ${settings}`),
    fees: await n(db, sql`select count(*)::int as n from ${feeSchedule}`),
    lists: await n(db, sql`select count(*)::int as n from ${listItems}`),
    holidays: await n(db, sql`select count(*)::int as n from ${holidays}`),
    signatories: await n(db, sql`select count(*)::int as n from ${signatories}`),
  };
}

async function checkPassword(db: DbOrTx, actor: Actor, password: string) {
  const [acc] = await db
    .select({ hash: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, actor.id), eq(accounts.providerId, "credential")));
  const ok = !!acc?.hash && !!password && (await verifyPassword({ hash: acc.hash, password }));
  if (!ok) new Problems().field("password", "That is not your password.").throwIfAny("blocked");
}

/** A series restarts at 1 once nothing holds one of its numbers. */
async function restartEmptySeries(tx: Tx): Promise<string[]> {
  const held: Record<string, number> = {
    ACK: (await n(tx, sql`select count(*)::int as n from ${submissions}`)) + (await n(tx, sql`select count(*)::int as n from ${ownUseNotifications}`)),
    PAY: await n(tx, sql`select count(*)::int as n from ${payments}`),
    OUN: await n(tx, sql`select count(*)::int as n from ${ownUseNotifications} where ${ownUseNotifications.ounNo} is not null`),
    DEF: await n(tx, sql`select count(*)::int as n from ${deficiencyNotices}`),
    REG:
      (await n(tx, sql`select count(*)::int as n from ${submissions} where ${submissions.registrationNo} is not null`)) +
      (await n(tx, sql`select count(*)::int as n from ${ownUseNotifications} where ${ownUseNotifications.registrationNo} is not null`)),
    CERT: await n(tx, sql`select count(*)::int as n from ${submissions} where ${submissions.certificateSerial} is not null`),
    EXP: await n(tx, sql`select count(*)::int as n from ${handoverBatches}`),
  };
  const empty = Object.entries(held).filter(([, v]) => v === 0).map(([k]) => k);
  if (!empty.length) return [];
  const gone = await tx.delete(counters).where(inArray(counters.series, empty)).returning({ series: counters.series });
  return [...new Set(gone.map((g) => g.series))].sort();
}

/** `files` collects the Blob pathnames to delete once the transaction commits. */
/** `messageFiles` collects the files sent in their discussions (default: with the others). */
async function clearSubmissions(tx: Tx, files: string[], ids?: string[], messageFilePaths: string[] = files): Promise<number> {
  const only = <T>(col: T) => (ids ? inArray(col as never, ids) : undefined);
  const kept = await tx.delete(submissionFiles).where(only(submissionFiles.submissionId)).returning({ path: submissionFiles.blobPath, removedAt: submissionFiles.removedAt });
  files.push(...kept.filter((f) => !f.removedAt).map((f) => f.path));
  const mailed = await tx.delete(emailMessages).where(ids ? inArray(emailMessages.submissionId, ids) : sql`${emailMessages.submissionId} is not null`).returning({ path: emailMessages.attachmentPath });
  files.push(...mailed.map((m) => m.path).filter((p): p is string => !!p));
  await tx.delete(deficiencyNotices).where(only(deficiencyNotices.submissionId));
  await tx.delete(evaluationAnswers).where(only(evaluationAnswers.submissionId));
  await tx.delete(evaluations).where(only(evaluations.submissionId));
  await tx.delete(submissionLicences).where(only(submissionLicences.submissionId));
  await tx.delete(submissionOtherActivities).where(only(submissionOtherActivities.submissionId));
  await tx.delete(documentChecklist).where(and(eq(documentChecklist.ownerType, "submission"), only(documentChecklist.ownerId)));
  await tx.delete(payments).where(and(eq(payments.ownerType, "submission"), only(payments.ownerId)));
  const gone = await tx.delete(submissions).where(only(submissions.id)).returning({ id: submissions.id });
  await clearDiscussions(tx, "submission", messageFilePaths, ids);
  return gone.length;
}

async function clearOwnUse(tx: Tx, files: string[], ids?: string[]): Promise<number> {
  const only = <T>(col: T) => (ids ? inArray(col as never, ids) : undefined);
  await tx.delete(ownUseUnits).where(only(ownUseUnits.notificationId));
  await tx.delete(documentChecklist).where(and(eq(documentChecklist.ownerType, "own_use"), only(documentChecklist.ownerId)));
  await tx.delete(payments).where(and(eq(payments.ownerType, "own_use"), only(payments.ownerId)));
  const gone = await tx.delete(ownUseNotifications).where(only(ownUseNotifications.id)).returning({ id: ownUseNotifications.id });
  await clearDiscussions(tx, "own_use", files, ids);
  return gone.length;
}

/** A record's discussion goes with it (docs/PLAN.md §11l): its messages, earlier versions and followers. */
async function clearDiscussions(tx: Tx, type: "submission" | "own_use", files: string[], ids?: string[]) {
  const convs = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.subjectType, type), ids ? inArray(conversations.subjectId, ids) : undefined));
  if (!convs.length) return;
  const cids = convs.map((c) => c.id);
  const sent = await tx.delete(messageFiles).where(inArray(messageFiles.conversationId, cids)).returning({ path: messageFiles.blobPath });
  files.push(...sent.map((f) => f.path));
  await tx.delete(messageEdits).where(inArray(messageEdits.messageId, tx.select({ id: messages.id }).from(messages).where(inArray(messages.conversationId, cids))));
  await tx.delete(messages).where(inArray(messages.conversationId, cids));
  await tx.delete(conversationMembers).where(inArray(conversationMembers.conversationId, cids));
  await tx.delete(conversations).where(inArray(conversations.id, cids));
}

type RefSeed = {
  fees: { category: string; registrationFee: number; lateInitial: number; lateDaily: number; lateCap: number; lateTier: number | null; description: string }[];
  activities: { name: string; code: string; cat10MwPlus: string; cat1To10Mw: string; catBelow1Mw: string; capacityBased: boolean; sort: number }[];
  lists: { listKey: string; value: string; sort: number }[];
  signatories: { name: string; designation: string }[];
};
type HolidaySeed = { date: string; name: string; status: "Fixed" | "Provisional" | "Estimated" | "State-declared"; note?: string }[];

/** `files` collects the signatories' e-signature files to delete once the transaction commits. */
async function restoreSetup(tx: Tx, group: ClearGroup, files: string[]): Promise<number> {
  const ref = referenceSeed as unknown as RefSeed;
  switch (group) {
    case "settings":
      return (await tx.delete(settings).returning({ k: settings.key })).length + (await tx.delete(emailTemplates).returning({ k: emailTemplates.kind })).length;
    case "fees": {
      for (const f of ref.fees) {
        await tx.insert(feeSchedule).values(f).onConflictDoUpdate({ target: feeSchedule.category, set: { ...f, updatedAt: new Date() } });
      }
      for (const a of ref.activities) {
        await tx.insert(activities).values({ ...a, active: true }).onConflictDoUpdate({ target: activities.code, set: { ...a, active: true } });
      }
      return ref.fees.length + ref.activities.length;
    }
    case "lists": {
      await tx.delete(listItems);
      await tx.insert(listItems).values(ref.lists.map((l) => ({ ...l, active: true })));
      return ref.lists.length;
    }
    case "holidays": {
      await tx.delete(holidays);
      const rows = holidaySeed as HolidaySeed;
      if (rows.length) await tx.insert(holidays).values(rows.map((h) => ({ date: h.date, name: h.name, status: h.status, note: h.note ?? null })));
      return rows.length;
    }
    case "signatories": {
      const gone = await tx.delete(signatories).returning({ path: signatories.signaturePath });
      files.push(...gone.map((g) => g.path).filter((x): x is string => !!x));
      for (const sg of ref.signatories) {
        const role = /chairman/i.test(sg.designation) ? "chairman_ceo" : /secretary/i.test(sg.designation) ? "secretary" : "other";
        await tx.insert(signatories).values({
          name: sg.name,
          designation: role === "chairman_ceo" ? "Chairman / Chief Executive Officer" : sg.designation,
          role,
          confirmed: false,
          note: `From the workbook (designation “${sg.designation}”). Confirm before use (Q12).`,
        });
      }
      return ref.signatories.length;
    }
    default:
      return 0;
  }
}

export type ClearResult = { cleared: Partial<Record<ClearGroup, number>>; restarted: string[] };

/**
 * Clear the chosen groups in one transaction (all or nothing). Ticking every
 * group is a factory reset; staff, roles and the audit log always stay.
 */
export async function clearData(db: Db, actor: Actor | null, groups: string[], password: string, store: FileStore = blobStore): Promise<ClearResult> {
  authorize(actor, "data:clear");
  const chosen = [...new Set(groups)].filter(isClearGroup);
  if (!chosen.length) new Problems().reason("Tick at least one thing to clear.").throwIfAny("blocked");
  await checkPassword(db, actor, password);
  const files: string[] = [];
  const result = await db.transaction(async (tx) => {
    const batches = await n(tx, sql`select count(*)::int as n from ${handoverBatches}`);
    if (batches) {
      const p = new Problems();
      if ((chosen.includes("register") || chosen.includes("ownUse")) && !chosen.includes("handover"))
        p.reason(`${batches} payment handover batch(es) list payments in these registers: tick Payment handover batches too.`);
      if (chosen.includes("handover") && !(chosen.includes("register") && chosen.includes("ownUse")))
        p.reason("Payment handover batches can be cleared only together with Register entries and Own-use notifications; otherwise their payments would be handed over again.");
      p.throwIfAny("blocked");
    }
    await allowDeletes(tx);
    const cleared: Partial<Record<ClearGroup, number>> = {};
    if (chosen.includes("handover")) {
      await tx.delete(handoverLines);
      cleared.handover = (await tx.delete(handoverBatches).returning({ id: handoverBatches.id })).length;
    }
    if (chosen.includes("register")) cleared.register = await clearSubmissions(tx, files);
    if (chosen.includes("ownUse")) cleared.ownUse = await clearOwnUse(tx, files);
    if (chosen.includes("notifications")) cleared.notifications = (await tx.delete(notifications).returning({ id: notifications.id })).length;
    if (chosen.includes("messages")) cleared.messages = await clearMessages(tx, files);
    if (chosen.includes("drafts")) cleared.drafts = (await tx.delete(formDrafts).returning({ id: formDrafts.id })).length;
    if (chosen.includes("dailyReview")) cleared.dailyReview = (await tx.delete(dailyReviewRuns).returning({ d: dailyReviewRuns.lagosDate })).length;
    for (const g of chosen) if (CLEAR_GROUPS[g].setup) cleared[g] = await restoreSetup(tx, g, files);
    const restarted = await restartEmptySeries(tx);
    const all = (Object.keys(CLEAR_GROUPS) as ClearGroup[]).every((g) => chosen.includes(g));
    await writeAudit(tx, {
      actor: auditActor(actor),
      action: all ? "Factory reset" : "Data cleared",
      module: "admin",
      detail: `${(Object.entries(cleared) as [ClearGroup, number][]).map(([g, c]) => `${CLEAR_GROUPS[g].label}: ${CLEAR_GROUPS[g].setup ? "back to defaults" : `${c} removed`}`).join("; ")}${restarted.length ? `. Number series restarted at 1: ${restarted.join(", ")}` : ""}. Staff, roles and the audit log kept.`,
      data: { cleared, restarted },
    });
    return { cleared, restarted };
  });
  await store.remove(files);
  return result;
}

/** Payments already handed over to the Revenue Registry stay: the Revenue Registry holds them. */
async function handedOver(tx: Tx, ownerType: "submission" | "own_use", ownerId: string, paymentId?: string): Promise<string[]> {
  const rows = await tx
    .select({ payNo: payments.payNo, batchNo: handoverBatches.batchNo })
    .from(handoverLines)
    .innerJoin(payments, eq(payments.id, handoverLines.paymentId))
    .innerJoin(handoverBatches, eq(handoverBatches.id, handoverLines.batchId))
    .where(and(eq(payments.ownerType, ownerType), eq(payments.ownerId, ownerId), paymentId ? eq(payments.id, paymentId) : undefined));
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.payNo) && seen.add(r.payNo))
    .map((r) => `${r.payNo} was handed over to the Revenue Registry in ${r.batchNo}, so it cannot be deleted here. Reverse it instead if it was wrong.`);
}

/** Notifications that point at a deleted entry would lead nowhere. */
async function dropNotificationsFor(tx: Tx, hrefPrefix: string) {
  await tx.delete(notifications).where(or(eq(notifications.href, hrefPrefix), like(notifications.href, `${hrefPrefix}?%`)));
}

/** Delete one Register entry with its payments, documents, evaluation and deficiency notices. */
export async function deleteSubmission(db: Db, actor: Actor | null, id: string, confirmAck: string, store: FileStore = blobStore): Promise<string> {
  authorize(actor, "data:clear");
  const files: string[] = [];
  const sentFiles: string[] = [];
  const ack = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(submissions).where(eq(submissions.id, id)).for("update");
    if (!row) throw notFound("Submission");
    const p = new Problems();
    if (confirmAck.trim().toUpperCase() !== row.ackNo.toUpperCase()) p.field("confirmAck", `Type ${row.ackNo} to confirm.`);
    const linked = await tx
      .select({ ack: submissions.ackNo })
      .from(submissions)
      .where(eq(submissions.linkedSubmissionId, id));
    for (const l of linked) p.reason(`${l.ack} is an update or annual confirmation linked to this registration: delete it first.`);
    for (const r of await handedOver(tx, "submission", id)) p.reason(r);
    p.throwIfAny("blocked");
    await allowDeletes(tx);
    const pays = await tx.select({ no: payments.payNo }).from(payments).where(and(eq(payments.ownerType, "submission"), eq(payments.ownerId, id)));
    await clearSubmissions(tx, files, [id], sentFiles);
    await dropNotificationsFor(tx, `/register/${id}`);
    await writeAudit(tx, {
      actor: auditActor(actor),
      action: "Submission deleted",
      module: "admin",
      entityType: "submission",
      entityId: id,
      reference: row.ackNo,
      detail: `${row.registeredName} (${row.status ?? "not saved"})${row.registrationNo ? `, ${row.registrationNo}` : ""}; ${pays.length} payment(s) deleted with it${pays.length ? `: ${pays.map((x) => x.no).join(", ")}` : ""}${files.length ? `; ${files.length} uploaded file(s) deleted` : ""}. Its numbers are not reused.`,
    });
    return row.ackNo;
  });
  await store.remove([...files, ...sentFiles]);
  return ack;
}

/** Delete one own-use notification with its units, payments and documents. */
export async function deleteOwnUse(db: Db, actor: Actor | null, id: string, confirmAck: string, store: FileStore = blobStore): Promise<string> {
  authorize(actor, "data:clear");
  const files: string[] = [];
  const ack = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(ownUseNotifications).where(eq(ownUseNotifications.id, id)).for("update");
    if (!row) throw notFound("Own-use notification");
    const p = new Problems();
    if (confirmAck.trim().toUpperCase() !== row.ackNo.toUpperCase()) p.field("confirmAck", `Type ${row.ackNo} to confirm.`);
    for (const r of await handedOver(tx, "own_use", id)) p.reason(r);
    p.throwIfAny("blocked");
    await allowDeletes(tx);
    const pays = await tx.select({ no: payments.payNo }).from(payments).where(and(eq(payments.ownerType, "own_use"), eq(payments.ownerId, id)));
    await clearOwnUse(tx, files, [id]);
    await dropNotificationsFor(tx, `/own-use/${id}`);
    await writeAudit(tx, {
      actor: auditActor(actor),
      action: "Own-use notification deleted",
      module: "admin",
      entityType: "own_use",
      entityId: id,
      reference: row.ackNo,
      detail: `${row.name}${row.ounNo ? ` (${row.ounNo})` : ""}; ${pays.length} payment(s) deleted with it. Its numbers are not reused.`,
    });
    return row.ackNo;
  });
  await store.remove(files);
  return ack;
}

/**
 * Delete one payment recorded in error. A confirmed payment counts towards the Finance gate, so
 * it must be reversed first (Finance or Admin); pending, rejected and reversed ones can go.
 */
export async function deletePayment(db: Db, actor: Actor | null, id: string): Promise<string> {
  authorize(actor, "data:clear");
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, id)).for("update");
    if (!p) throw notFound("Payment");
    if (p.financeStatus === "Confirmed" && !p.reversed) throw blocked(`${p.payNo} is confirmed by Finance and counts towards the gate. Reverse it first, then delete it.`);
    const sent = await handedOver(tx, p.ownerType, p.ownerId, id);
    if (sent.length) throw blocked(...sent);
    await allowDeletes(tx);
    await tx.delete(payments).where(eq(payments.id, id));
    await writeAudit(tx, {
      actor: auditActor(actor),
      action: "Payment deleted",
      module: "admin",
      entityType: p.ownerType === "submission" ? "submission" : "own_use",
      entityId: p.ownerId,
      reference: p.reference,
      detail: `${p.payNo} (${p.financeStatus}${p.reversed ? ", reversed" : ""}), ${p.amount / 100} NGN, recorded by ${p.recordedByName}. Its number is not reused.`,
    });
    return p.payNo;
  });
}

/** Every conversation with its people, messages and earlier versions (Phase 12). Counts messages, not system lines. */
/** Every conversation, message, earlier version and sent file; `files` collects the stored files to delete. */
async function clearMessages(tx: Tx, files: string[]): Promise<number> {
  const sent = await tx.delete(messageFiles).returning({ path: messageFiles.blobPath });
  files.push(...sent.map((f) => f.path));
  await tx.delete(messageEdits);
  const gone = await tx.delete(messages).returning({ kind: messages.kind });
  await tx.delete(conversationMembers);
  await tx.delete(conversations);
  return gone.filter((m) => m.kind === "text").length;
}
