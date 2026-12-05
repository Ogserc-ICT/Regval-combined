/**
 * Emails sent from the app (Phase 13a): every send recorded before and after, failures kept
 * and audited, what was sent locked. A fake mailer stands in for Microsoft 365.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { FileStore } from "../../src/server/blob";
import { MailError, type Mailer, type OutgoingEmail } from "../../src/server/email/mailer";
import { auditLog, emailMessages, submissions } from "../../src/server/db/schema";
import { ServiceError } from "../../src/server/errors";
import { deleteSubmission } from "../../src/server/services/data-admin";
import { emailSetup, listEmails, sendEmail, sendTestEmail, setSendingMailbox } from "../../src/server/services/email";
import { goLiveChecks } from "../../src/server/services/go-live";
import { createSubmission } from "../../src/server/services/submissions/save";
import { dbErrorMessage, makeActor, resetTables, testDb } from "./helpers";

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

const noStore: FileStore = { stat: async () => null, open: async () => null, remove: async () => {} };

let n = 0;
const filing = () => ({
  filingType: "NEW",
  formFiled: "REG-01D",
  registeredName: `Email Test ${++n} Ltd`,
  dateSubmitted: "2026-11-04",
  timeReceived: "10:00",
  submissionChannel: "By hand",
  principalLga: "Sagamu",
  primaryActivity: "GEN",
  installedCapacityMw: 5,
  licenceStatus: "OGSERC licence/permit",
  licences: [{ licenceNo: `EM/${n}`, expiryDate: "2030-01-01" }],
  operatingOnEffectiveDate: "Y",
});

/** An email's audit entries (filed under its Register entry, or under the email for a test email). */
const audits = (id: string) => db.select({ action: auditLog.action, detail: auditLog.detail }).from(auditLog).where(sql`${auditLog.data}->>'emailId' = ${id}`).orderBy(auditLog.seq);

describe("test email", () => {
  it("goes from the sending mailbox to the admin, recorded and audited", async () => {
    const admin = await makeActor(db, ["admin"]);
    const mailer = fakeMailer();
    const row = await sendTestEmail(db, admin, mailer);
    expect(row).toMatchObject({ kind: "test", status: "sent", transport: "graph", fromAddress: "registration@ogserc.org.ng", toAddresses: [admin.email.toLowerCase()], attempts: 1, requestId: "req-1" });
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(mailer.sent[0]).toMatchObject({ trackingId: row.id, from: "registration@ogserc.org.ng" });
    expect((await audits(row.id)).map((a) => a.action)).toEqual(["Test email sent"]);
  });

  it("is for admins only", async () => {
    const registration = await makeActor(db, ["registration"]);
    expect((await failure(sendTestEmail(db, registration, fakeMailer()))).status).toBe(403);
  });

  it("uses the mailbox an admin sets, audited as a setting change", async () => {
    const admin = await makeActor(db, ["admin"]);
    expect((await failure(setSendingMailbox(db, admin, "not an address"))).fieldErrors.emailFrom).toBeDefined();
    await setSendingMailbox(db, admin, " Licensing@OGSERC.org.ng ");
    const row = await sendTestEmail(db, admin, fakeMailer());
    expect(row.fromAddress).toBe("licensing@ogserc.org.ng");
    expect((await emailSetup(db, {} as unknown as NodeJS.ProcessEnv)).from).toBe("licensing@ogserc.org.ng");
  });
});

describe("sending", () => {
  it("records a failure in plain words, audits it, and reports it", async () => {
    const admin = await makeActor(db, ["admin"]);
    const err = await failure(sendTestEmail(db, admin, fakeMailer(new MailError("Microsoft 365 is busy (too many requests). Try again in a minute.", "HTTP 429"))));
    expect(err.kind).toBe("blocked");
    expect(err.reasons).toEqual(["Not sent: Microsoft 365 is busy (too many requests). Try again in a minute."]);
    const [row] = await listEmails(db);
    expect(row).toMatchObject({ status: "failed", errorDetail: "HTTP 429", sentAt: null, sentByName: admin.name });
    expect((await audits(row.id)).map((a) => a.action)).toEqual(["Email failed"]);
  });

  it("checks every field and the mailer before recording anything", async () => {
    const registration = await makeActor(db, ["registration"]);
    const s = await createSubmission(db, registration, filing());
    const base = { kind: "acknowledgement" as const, submissionId: s.id, reference: s.ackNo, subject: "Acknowledgement", body: "Attached." };
    const bad = await failure(sendEmail(db, registration, { ...base, to: "nope", cc: "x@", subject: " ", body: "" }, { permission: "email:send", mailer: fakeMailer() }));
    expect(Object.keys(bad.fieldErrors).sort()).toEqual(["body", "cc", "subject", "to"]);
    const notReady: Mailer = { transport: "graph", ready: false, notReady: "Email through Microsoft 365 is not set up.", send: async () => ({ transport: "graph", requestId: null, redirectedTo: null }) };
    expect((await failure(sendEmail(db, registration, { ...base, to: "a@b.ng" }, { permission: "email:send", mailer: notReady }))).reasons).toEqual(["Email through Microsoft 365 is not set up."]);
    expect(await listEmails(db)).toEqual([]);
    const viewer = await makeActor(db, ["viewer"]);
    expect((await failure(sendEmail(db, viewer, { ...base, to: "a@b.ng" }, { permission: "email:send", mailer: fakeMailer() }))).status).toBe(403);
  });

  it("records what sending means for the document in the same transaction, and keeps a sent email sent if that fails", async () => {
    const registration = await makeActor(db, ["registration"]);
    const s = await createSubmission(db, registration, filing());
    const base = { kind: "acknowledgement" as const, submissionId: s.id, reference: s.ackNo, to: "officer@operator.ng", cc: "head@ogserc.org.ng", subject: "Acknowledgement", body: "Attached." };

    const ok = await sendEmail(db, registration, base, { permission: "email:send", mailer: fakeMailer(), onSent: async (_tx, today) => ({ sentDateSet: today, note: "Sent date recorded" }) });
    expect(ok.status).toBe("sent");
    expect(ok.sentDateSet).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const [a] = await audits(ok.id);
    expect(a.action).toBe("Acknowledgement letter emailed");
    expect(a.detail).toBe("Acknowledgement letter to officer@operator.ng; CC head@ogserc.org.ng. Sent date recorded");

    const mailer = fakeMailer();
    const half = await sendEmail(db, registration, base, {
      permission: "email:send",
      mailer,
      onSent: async () => {
        throw new ServiceError("blocked", ["The notice was already recorded as sent."]);
      },
    });
    expect(mailer.sent).toHaveLength(1);
    expect(half).toMatchObject({ status: "sent", sentDateSet: null });
    expect((await audits(half.id))[0].detail).toBe("Acknowledgement letter to officer@operator.ng; CC head@ogserc.org.ng. The sent date was not recorded: The notice was already recorded as sent.");
    expect((await listEmails(db, { submissionId: s.id })).map((e) => e.id)).toEqual([half.id, ok.id]);
  });
});

describe("the record", () => {
  it("locks what was sent, keeps a sent email sent, and refuses deletes", async () => {
    const admin = await makeActor(db, ["admin"]);
    const row = await sendTestEmail(db, admin, fakeMailer());
    expect(await dbErrorMessage(db.update(emailMessages).set({ subject: "Changed" }).where(eq(emailMessages.id, row.id)))).toMatch(/locked/);
    expect(await dbErrorMessage(db.update(emailMessages).set({ toAddresses: ["x@y.ng"] }).where(eq(emailMessages.id, row.id)))).toMatch(/locked/);
    expect(await dbErrorMessage(db.update(emailMessages).set({ status: "failed", sentAt: null }).where(eq(emailMessages.id, row.id)))).toMatch(/locked|stays sent/);
    expect(await dbErrorMessage(db.delete(emailMessages).where(eq(emailMessages.id, row.id)))).toMatch(/delete/i);
    expect(await dbErrorMessage(db.execute(sql`update email_messages set status = 'failed' where id = ${row.id}`))).toMatch(/stays sent|email_messages_sent_check/);
  });

  it("goes with its Register entry when an admin deletes the entry", async () => {
    const registration = await makeActor(db, ["registration"]);
    const admin = await makeActor(db, ["admin"]);
    const s = await createSubmission(db, registration, filing());
    await sendEmail(db, registration, { kind: "acknowledgement", submissionId: s.id, reference: s.ackNo, to: "o@op.ng", subject: "Ack", body: "Attached." }, { permission: "email:send", mailer: fakeMailer() });
    const test = await sendTestEmail(db, admin, fakeMailer());
    await deleteSubmission(db, admin, s.id, s.ackNo, noStore);
    expect(await db.select({ id: submissions.id }).from(submissions).where(eq(submissions.id, s.id))).toEqual([]);
    expect((await listEmails(db)).map((e) => e.id)).toEqual([test.id]);
  });
});

describe("go-live", () => {
  it("is blocking only when production would log instead of send, or the secret has expired", async () => {
    const check = async (env: Record<string, string>) => (await goLiveChecks(db, env as unknown as NodeJS.ProcessEnv)).checks.find((c) => c.label === "Email (Microsoft 365)")!;
    expect((await check({})).state).toBe("info");
    expect((await check({ VERCEL_ENV: "production", EMAIL_TRANSPORT: "log" })).state).toBe("fail");
    const unset = await check({ VERCEL_ENV: "production" });
    expect(unset.state).toBe("warn");
    expect(unset.detail).toMatch(/MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET are not set/);
    const set = { VERCEL_ENV: "production", MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s" };
    expect((await check({ ...set, MS_CLIENT_SECRET_EXPIRES: "2020-01-01" })).state).toBe("fail");
    const untested = await check({ ...set, MS_CLIENT_SECRET_EXPIRES: "2099-01-01" });
    expect(untested.state).toBe("warn");
    expect(untested.detail).toMatch(/Send a test email/);

    const admin = await makeActor(db, ["admin"]);
    await sendTestEmail(db, admin, fakeMailer());
    expect((await check({ ...set, MS_CLIENT_SECRET_EXPIRES: "2099-01-01" })).state).toBe("ok");
  });
});
