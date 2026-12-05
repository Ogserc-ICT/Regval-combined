/**
 * Emailing documents to the operator (Phase 13b): who may, what goes, the copy kept, the
 * sending officer always copied (Q31), sent dates recorded only when Microsoft 365 accepts it,
 * retries, and the per-document templates. Fake mailer, Blob store and signature store.
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AUTO_CHECKS, DECISION_CHECKS } from "../../src/domain/registration/checks";
import { addDays } from "../../src/domain/dates";
import type { CopyStore, SignatureStore } from "../../src/server/blob";
import { MailError, type Mailer, type OutgoingEmail } from "../../src/server/email/mailer";
import { auditLog, deficiencyNotices, emailMessages, submissions, users } from "../../src/server/db/schema";
import { ServiceError } from "../../src/server/errors";
import { lagosToday } from "../../src/server/time";
import { emailDocument, prepareDocumentEmail, resetTemplate, retryDocumentEmail, saveTemplate, type DocRef } from "../../src/server/services/email-documents";
import { confirmPayment, recordPayment, reversePayment } from "../../src/server/services/payments";
import { saveSignatory } from "../../src/server/services/signatories";
import { createSubmission, type SubmissionInput } from "../../src/server/services/submissions/save";
import { loadSubmission } from "../../src/server/services/submissions/load";
import { answerChecks, approve, assignOfficers, confirmCategory, issueDeficiency, markComplete, recordDeficiencySent, setDocument } from "../../src/server/services/submissions/workflow";
import { makeActor, resetTables, testDb } from "./helpers";

const db = testDb(10);
afterAll(() => db.$client.end());
beforeEach(() => resetTables(db));

async function failure(p: Promise<unknown>): Promise<ServiceError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return e;
    throw e;
  }
  throw new Error("expected a ServiceError");
}

function fakeMailer(fail?: MailError): Mailer & { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    transport: "graph",
    ready: true,
    notReady: null,
    sent,
    async send(e) {
      if (fail) throw fail;
      sent.push(e);
      return { transport: "graph", requestId: "req-1", redirectedTo: null };
    },
  };
}

function fakeCopies(enabled = true): CopyStore & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    enabled: () => enabled,
    async save(path, bytes) {
      if (files.has(path)) throw new Error("exists");
      files.set(path, Buffer.from(bytes));
    },
    async read(path) {
      return files.get(path) ?? null;
    },
  };
}

const noSignatures: SignatureStore = { save: async () => {}, read: async () => null, remove: async () => {} };
const ORIGIN = "https://app.test";

let n = 0;
const input = (over: Partial<SubmissionInput> = {}): SubmissionInput => ({
  filingType: "NEW",
  formFiled: "REG-01D",
  registeredName: `Mail Power ${++n} Ltd`,
  dateSubmitted: "2026-11-04",
  timeReceived: "10:00",
  submissionChannel: "By hand",
  registrantType: "Company",
  cacNo: `RC${800000 + n}`,
  registeredAddress: "2 Sample Street, Abeokuta",
  complianceOfficer: "A. Compliance",
  email: "Officer@Operator.ng",
  principalLga: "Sagamu",
  primaryActivity: "GEN",
  installedCapacityMw: 5,
  licenceStatus: "OGSERC licence/permit",
  licences: [{ licenceNo: `ML/${n}`, expiryDate: "2030-01-01" }],
  phone: "08021846578",
  operatingOnEffectiveDate: "Y",
  ...over,
});

async function released() {
  const [registry, finance, evaluator, supervisor, approver, admin] = await Promise.all([
    makeActor(db, ["registration"], "Reg Officer"),
    makeActor(db, ["finance"]),
    makeActor(db, ["evaluator"]),
    makeActor(db, ["supervisor"]),
    makeActor(db, ["approver"]),
    makeActor(db, ["admin"]),
  ]);
  const s = await createSubmission(db, registry, input());
  await recordPayment(db, registry, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 30_000_000 });
  const [p] = (await db.execute<{ id: string }>(sql`select id from payments where reference = ${s.ackNo}`)).rows;
  await confirmPayment(db, finance, p.id, { verifiedWithBank: true });
  await assignOfficers(db, supervisor, s.id, { evaluatingOfficerId: evaluator.id, reviewingSupervisorId: supervisor.id, approvingOfficerId: approver.id });
  return { registry, finance, evaluator, supervisor, approver, admin, s, paymentId: p.id };
}

async function registered(t: Awaited<ReturnType<typeof released>>) {
  const manual = Object.fromEntries(DECISION_CHECKS.filter((c) => !AUTO_CHECKS.has(c)).map((c) => [c, "Y"]));
  await answerChecks(db, t.evaluator, t.s.id, manual);
  const l0 = await loadSubmission(db, t.s.id);
  for (const d of l0.a.documents.items.filter((i) => !i.automatic)) await setDocument(db, t.registry, t.s.id, d.key, "Y");
  await confirmCategory(db, t.evaluator, t.s.id, "D", null);
  await markComplete(db, t.evaluator, t.s.id);
  await approve(db, t.approver, t.s.id);
}

type Actor = Awaited<ReturnType<typeof makeActor>>;

async function send(actor: Actor, ref: DocRef, opts: { mailer?: Mailer; copies?: CopyStore; edit?: Partial<{ to: string; cc: string; subject: string; body: string }> } = {}) {
  const p = await prepareDocumentEmail(db, actor, ref, { origin: ORIGIN, signatures: noSignatures, copies: opts.copies });
  return emailDocument(
    db,
    actor,
    ref,
    { to: p.to, cc: p.cc.join(", "), subject: p.subject, body: p.body, ...opts.edit },
    { origin: ORIGIN, mailer: opts.mailer ?? fakeMailer(), signatures: noSignatures, copies: opts.copies ?? fakeCopies() },
  );
}

const historyOf = (submissionId: string) =>
  db.select({ action: auditLog.action, detail: auditLog.detail }).from(auditLog).where(sql`${auditLog.entityType} = 'submission' and ${auditLog.entityId} = ${submissionId}`).orderBy(auditLog.seq);

describe("the acknowledgement letter", () => {
  it("goes to the entry's email, copying the sending officer, with the PDF and a kept copy", async () => {
    const registry = await makeActor(db, ["registration"], "Reg Officer");
    const s = await createSubmission(db, registry, input());
    const ref: DocRef = { kind: "acknowledgement", submissionId: s.id };

    const p = await prepareDocumentEmail(db, registry, ref, { origin: ORIGIN, signatures: noSignatures });
    expect(p).toMatchObject({ to: "officer@operator.ng", cc: [], sender: registry.email.toLowerCase(), unfilled: [], notSendable: null, sentDateNote: null });
    expect(p.subject).toBe(`Acknowledgement of your filing ${s.ackNo}: ${p.registeredName}`);
    expect(p.body).toContain("Dear A. Compliance,");
    expect(p.body).toContain("Reg Officer");

    const mailer = fakeMailer();
    const copies = fakeCopies();
    const row = await send(registry, ref, { mailer, copies });
    expect(row).toMatchObject({ kind: "acknowledgement", status: "sent", reference: s.ackNo, toAddresses: ["officer@operator.ng"], ccAddresses: [registry.email.toLowerCase()], sentDateSet: null });
    const att = mailer.sent[0]!.attachments![0]!;
    expect(att.name).toMatch(/^Acknowledgement-.*\.pdf$/);
    expect(Buffer.from(att.bytes).subarray(0, 5).toString()).toBe("%PDF-");
    const kept = copies.files.get(row.attachmentPath!)!;
    expect(row.attachmentPath).toMatch(new RegExp(`^emails/${s.id}/`));
    expect(createHash("sha256").update(kept).digest("hex")).toBe(row.attachmentSha256);
    expect(kept.equals(Buffer.from(att.bytes))).toBe(true);
    expect((await historyOf(s.id)).map((a) => a.action)).toContain("Acknowledgement letter emailed");
  });

  it("is for Registration officers only, needs file storage, and refuses an unfinished template", async () => {
    const registry = await makeActor(db, ["registration"]);
    const s = await createSubmission(db, registry, input());
    const ref: DocRef = { kind: "acknowledgement", submissionId: s.id };
    for (const role of ["viewer", "evaluator", "finance", "admin"] as const) {
      expect((await failure(send(await makeActor(db, [role]), ref))).status).toBe(403);
    }
    expect((await failure(send(registry, ref, { copies: fakeCopies(false) }))).reasons[0]).toMatch(/File storage is not set up/);
    expect((await failure(send(registry, ref, { edit: { body: "Dear {complianceOfficer}, see {payNo}" } }))).reasons[0]).toBe("Fill in or remove {complianceOfficer}, {payNo} before sending.");
    expect((await failure(send(registry, ref, { edit: { to: "" } }))).fieldErrors.to).toBeDefined();
    expect(await db.select().from(emailMessages)).toEqual([]);
  });
});

describe("a deficiency notice", () => {
  it("is recorded as sent today once Microsoft 365 accepts it; a later email is a copy", async () => {
    const t = await released();
    await issueDeficiency(db, t.supervisor, t.s.id, { confirm: true });
    const [notice] = await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.submissionId, t.s.id));
    const ref: DocRef = { kind: "deficiency", submissionId: t.s.id, documentId: notice.id };
    const today = lagosToday();
    const due = addDays(today, 14);

    const p = await prepareDocumentEmail(db, t.registry, ref, { origin: ORIGIN, signatures: noSignatures });
    expect(p.sentDateNote).toMatch(/Sending records .* as sent today/);
    expect(p.subject).toContain(notice.defNo);

    // A failure records nothing on the notice.
    await failure(send(t.registry, ref, { mailer: fakeMailer(new MailError("Microsoft 365 is busy.", "HTTP 429")) }));
    expect((await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.id, notice.id)))[0].sentOn).toBeNull();

    const row = await send(t.registry, ref);
    expect(row).toMatchObject({ status: "sent", sentDateSet: today, reference: notice.defNo, documentId: notice.id });
    const [after] = await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.id, notice.id));
    expect(after).toMatchObject({ sentOn: today, responseDue: due });
    expect((await db.select({ d: submissions.deficiencyNoticeDate }).from(submissions).where(eq(submissions.id, t.s.id)))[0].d).toBe(today);
    const history = (await historyOf(t.s.id)).map((a) => `${a.action}: ${a.detail}`);
    expect(history.some((h) => h.startsWith("Deficiency notice sent:") && h.includes("(emailed)"))).toBe(true);
    expect(history.some((h) => h.startsWith("Deficiency notice emailed:"))).toBe(true);

    const again = await prepareDocumentEmail(db, t.registry, ref, { origin: ORIGIN, signatures: noSignatures });
    expect(again.sentDateNote).toMatch(/already recorded as sent .* That date stays/);
    const copy = await send(t.registry, ref);
    expect(copy).toMatchObject({ status: "sent", sentDateSet: null });
  });

  it("can be tried again after a failure, which then records the sent date", async () => {
    const t = await released();
    await issueDeficiency(db, t.supervisor, t.s.id, { confirm: true });
    const [notice] = await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.submissionId, t.s.id));
    const copies = fakeCopies();
    await failure(send(t.registry, { kind: "deficiency", submissionId: t.s.id, documentId: notice.id }, { copies, mailer: fakeMailer(new MailError("Busy.", "429")) }));
    const [failed] = await db.select().from(emailMessages);
    expect(failed.status).toBe("failed");

    const mailer = fakeMailer();
    const row = await retryDocumentEmail(db, t.registry, failed.id, { mailer, copies });
    expect(row).toMatchObject({ id: failed.id, status: "sent", attempts: 2, sentDateSet: lagosToday() });
    expect(Buffer.from(mailer.sent[0]!.attachments![0]!.bytes).equals(copies.files.get(failed.attachmentPath!)!)).toBe(true);
    expect((await failure(retryDocumentEmail(db, t.registry, failed.id, { mailer, copies }))).reasons[0]).toMatch(/already gone/);
  });

  it("keeps a date recorded by hand", async () => {
    const t = await released();
    await issueDeficiency(db, t.supervisor, t.s.id, { confirm: true });
    const [notice] = await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.submissionId, t.s.id));
    await recordDeficiencySent(db, t.registry, t.s.id, notice.issuedOn);
    const row = await send(t.registry, { kind: "deficiency", submissionId: t.s.id, documentId: notice.id });
    expect(row.sentDateSet).toBeNull();
    expect((await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.id, notice.id)))[0].sentOn).toBe(notice.issuedOn);
  });
});

describe("the certificate", () => {
  it("cannot be emailed as a draft; once both signatories are confirmed it goes and records the sent date", async () => {
    const t = await released();
    await saveSignatory(db, t.admin, null, { name: "Jide Chair", designation: "Chairman / Chief Executive Officer", role: "chairman_ceo", active: true, confirmed: true });
    await saveSignatory(db, t.admin, null, { name: "Toyin Secretary", designation: "Secretary to the Commission", role: "secretary", active: true, confirmed: false });
    await registered(t);
    const ref: DocRef = { kind: "certificate", submissionId: t.s.id };
    expect((await prepareDocumentEmail(db, t.registry, ref, { origin: ORIGIN, signatures: noSignatures })).notSendable).toMatch(/still a draft/);
    expect((await failure(send(t.registry, ref))).reasons[0]).toMatch(/still a draft/);

    await db.execute(sql`update signatories set confirmed = true where role = 'secretary'`);
    const row = await send(t.registry, ref);
    expect(row).toMatchObject({ status: "sent", sentDateSet: lagosToday() });
    expect(row.subject).toMatch(/^Certificate of Registration /);
    expect((await db.select({ d: submissions.certificateSentOn }).from(submissions).where(eq(submissions.id, t.s.id)))[0].d).toBe(lagosToday());
  });
});

describe("a payment receipt", () => {
  it("goes for a confirmed payment of this entry, not a reversed one or another entry's", async () => {
    const t = await released();
    await saveSignatory(db, t.admin, null, { name: "Fola Finance", designation: "Head of Finance", role: "head_of_finance", active: true, confirmed: true });
    const ref: DocRef = { kind: "receipt", submissionId: t.s.id, documentId: t.paymentId };
    const row = await send(t.registry, ref);
    expect(row.subject).toMatch(/^Payment receipt OGSERC\/PAY\/\d{4}\/\d+: /);
    expect(row.body).toContain("₦300,000"); // amounts are kept in kobo

    const other = await createSubmission(db, t.registry, input());
    expect((await failure(send(t.registry, { ...ref, submissionId: other.id }))).kind).toBe("not_found");

    await reversePayment(db, t.finance, t.paymentId, "Bank recalled it");
    expect((await failure(send(t.registry, ref))).reasons[0]).toMatch(/was reversed/);
  });
});

describe("templates and standing copies", () => {
  it("are set per document by an admin, checked, audited, and used by the next email", async () => {
    const [admin, registry, head] = await Promise.all([makeActor(db, ["admin"]), makeActor(db, ["registration"]), makeActor(db, ["supervisor"], "Head Registration")]);
    const gone = await makeActor(db, ["registration"], "Gone Officer");
    await db.update(users).set({ active: false }).where(eq(users.id, gone.id));

    expect((await failure(saveTemplate(db, registry, "acknowledgement", { subject: "x", body: "y", ccUserIds: [], ccAddresses: "" }))).status).toBe(403);
    const bad = await failure(saveTemplate(db, admin, "acknowledgement", { subject: "Ack {payNo}", body: "", ccUserIds: [], ccAddresses: "not-an-address" }));
    expect(Object.keys(bad.fieldErrors).sort()).toEqual(["body", "ccAddresses", "subject"]);

    await saveTemplate(db, admin, "acknowledgement", { subject: "Filing {ackNo}", body: "Hello {complianceOfficer}.\n\n{officerName}", ccUserIds: [head.id, gone.id], ccAddresses: "Registry@ogserc.org.ng; officer@operator.ng" });
    const s = await createSubmission(db, registry, input());
    const p = await prepareDocumentEmail(db, registry, { kind: "acknowledgement", submissionId: s.id }, { origin: ORIGIN, signatures: noSignatures });
    // The inactive account is left out, and the operator's own address stays in To only.
    expect(p.cc).toEqual([head.email.toLowerCase(), "registry@ogserc.org.ng"]);
    expect(p.subject).toBe(`Filing ${s.ackNo}`);
    const audit = await db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.entityType, "email_template"));
    expect(audit.map((a) => a.action)).toEqual(["Email template changed"]);

    expect(await resetTemplate(db, admin, "acknowledgement")).toBe(true);
    expect((await prepareDocumentEmail(db, registry, { kind: "acknowledgement", submissionId: s.id }, { origin: ORIGIN, signatures: noSignatures })).cc).toEqual([]);
  });
});
