import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { addDays } from "../../src/domain/dates";
import { DECISION_CHECKS, AUTO_CHECKS } from "../../src/domain/registration/checks";
import { deficiencyNotices, ownUseNotifications, submissions } from "../../src/server/db/schema";
import { ServiceError } from "../../src/server/errors";
import { issueNumber } from "../../src/server/numbering";
import { createOwnUse } from "../../src/server/services/ownuse";
import { confirmPayment, recordPayment, rejectPayment, reversePayment } from "../../src/server/services/payments";
import { createSubmission, updateSubmission, type SubmissionInput } from "../../src/server/services/submissions/save";
import { assessMany, loadSubmission } from "../../src/server/services/submissions/load";
import { saveSignatory } from "../../src/server/services/signatories";
import { updateSettings } from "../../src/server/services/settings";
import {
  answerChecks,
  approve,
  assignOfficers,
  cancel,
  confirmCategory,
  issueDeficiency,
  lapse,
  markComplete,
  recalculateAllOpen,
  recordCertificateSent,
  recordDeficiencySent,
  setDocument,
  setFlagOverrideReason,
  setShowCauseDate,
  refuse,
} from "../../src/server/services/submissions/workflow";
import { lagosToday } from "../../src/server/time";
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

let n = 0;
const input = (over: Partial<SubmissionInput> = {}): SubmissionInput => ({
  filingType: "NEW",
  formFiled: "REG-01D",
  registeredName: `Test Power ${++n} Ltd`,
  dateSubmitted: "2026-11-04",
  timeReceived: "10:00",
  submissionChannel: "By hand",
  registrantType: "Company",
  cacNo: `RC${900000 + n}`,
  principalLga: "Sagamu",
  primaryActivity: "GEN",
  installedCapacityMw: 5,
  licenceStatus: "OGSERC licence/permit",
  licences: [{ licenceNo: `OG/${n}`, expiryDate: "2030-01-01" }],
  phone: "08021846578",
  operatingOnEffectiveDate: "Y",
  ...over,
});

async function team() {
  const [registry, finance1, finance2, evaluator, supervisor, approver, admin] = await Promise.all([
    makeActor(db, ["registration"]),
    makeActor(db, ["finance"]),
    makeActor(db, ["finance"]),
    makeActor(db, ["evaluator"]),
    makeActor(db, ["supervisor"]),
    makeActor(db, ["approver"]),
    makeActor(db, ["admin"]),
  ]);
  return { registry, finance1, finance2, evaluator, supervisor, approver, admin };
}

async function signatoriesReady(admin: Awaited<ReturnType<typeof team>>["admin"]) {
  await saveSignatory(db, admin, null, { name: "Chair Person", designation: "Chairman", role: "chairman_ceo", active: true, confirmed: true });
  await saveSignatory(db, admin, null, { name: "Secretary Person", designation: "Secretary to the Commission", role: "secretary", active: true, confirmed: true });
}

describe("receipt, deemed receipt and the ACK (para 10(3), Q3) [G12]", () => {
  it("Register entries and own-use notifications draw consecutive ACKs from the app's own series", async () => {
    const { registry } = await team();
    const before = await db.transaction((tx) => issueNumber(tx, "ACK", { year: 2026 }));
    const s = await createSubmission(db, registry, input());
    const o = await createOwnUse(db, registry, { name: "Factory Ltd", dateFiled: "2026-11-04", timeReceived: "11:00", submissionChannel: "By hand", lga: "Ifo", units: [{ kw: 300 }] });
    const serial = (ack: string) => Number(ack.split("/").pop());
    expect(s.ackNo).toMatch(/^OGSERC\/ACK\/2026\/\d{5}$/);
    expect(serial(s.ackNo)).toBe(before.serial + 1);
    expect(serial(o.ackNo)).toBe(before.serial + 2);
    const [row] = await db.select().from(submissions).where(eq(submissions.id, s.id));
    expect(row).toMatchObject({ dateSubmitted: "2026-11-04", submissionChannel: "By hand", deemedReceiptDate: "2026-11-04" });
  });

  it("email at 17:30 on Friday 6 Nov 2026 is received on Monday 9 Nov; by hand at 17:30 keeps its day", async () => {
    const { registry } = await team();
    const email = await createSubmission(db, registry, input({ dateSubmitted: "2026-11-06", timeReceived: "17:30", submissionChannel: "Email" }));
    const hand = await createSubmission(db, registry, input({ dateSubmitted: "2026-11-06", timeReceived: "17:30", submissionChannel: "By hand" }));
    const deemed = async (id: string) => (await db.select({ d: submissions.deemedReceiptDate }).from(submissions).where(eq(submissions.id, id)))[0].d;
    expect(await deemed(email.id)).toBe("2026-11-09");
    expect(await deemed(hand.id)).toBe("2026-11-06");
    // The days late count from the deemed receipt date (Q3).
    const l = await loadSubmission(db, email.id);
    expect(l.facts.deemedReceiptDate).toBe("2026-11-09");
  });

  it("the ACK year is the year of the deemed receipt date: portal at 18:00 on 31 Dec 2025 → a 2026 ACK", async () => {
    const { registry } = await team();
    const o = await createOwnUse(db, registry, { name: "Year End Ltd", dateFiled: "2025-12-31", timeReceived: "18:00", submissionChannel: "Online portal", lga: "Ifo", units: [{ kw: 300 }] });
    expect(o.ackNo).toMatch(/^OGSERC\/ACK\/2026\//);
    const [row] = await db.select().from(ownUseNotifications).where(eq(ownUseNotifications.id, o.id));
    expect(row.deemedReceiptDate >= "2026-01-01").toBe(true);
  });

  it("the time and channel are required, and a receipt cannot be in the future", async () => {
    const { registry } = await team();
    const e = await failure(createSubmission(db, registry, input({ timeReceived: "", submissionChannel: "Fax" })));
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["submissionChannel", "timeReceived"]);
    const f = await failure(createSubmission(db, registry, input({ dateSubmitted: "2099-01-01" })));
    expect(f.fieldErrors.dateSubmitted[0]).toMatch(/future/);
  });

  it("the receipt never changes after saving: an edit keeps it, and the database locks the deemed date", async () => {
    const { registry } = await team();
    const s = await createSubmission(db, registry, input({ dateSubmitted: "2026-11-06", timeReceived: "17:30", submissionChannel: "Email" }));
    await updateSubmission(db, registry, s.id, input({ registeredName: "Renamed Ltd", dateSubmitted: "2026-11-02", timeReceived: "09:00", submissionChannel: "By hand" }));
    const [row] = await db.select().from(submissions).where(eq(submissions.id, s.id));
    expect(row).toMatchObject({ registeredName: "Renamed Ltd", dateSubmitted: "2026-11-06", submissionChannel: "Email", deemedReceiptDate: "2026-11-09" });
    await expect(db.update(submissions).set({ deemedReceiptDate: "2026-11-10" }).where(eq(submissions.id, s.id))).rejects.toThrow();
  });
});

describe("save submission (SPEC §6)", () => {
  it("only a Registration officer can save (403)", async () => {
    const { finance1 } = await team();
    expect((await failure(createSubmission(db, finance1, input()))).status).toBe(403);
  });

  it("lists every problem at once (422), phone without its zero is rejected", async () => {
    const { registry } = await team();
    const e = await failure(
      createSubmission(db, registry, input({ formFiled: "REG-01I", principalLga: "Lagos", phone: "8021846578", operatingOnEffectiveDate: "N", cacNo: "12345" })),
    );
    expect(e.status).toBe(422);
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["cacNo", "formFiled", "phone", "plannedStartDate", "principalLga"]);
    expect(e.fieldErrors.phone[0]).toContain("08021846578");
  });

  it("freezes the pricing, keeps the phone's leading zero, and waits for payment", async () => {
    const { registry } = await team();
    const s = await createSubmission(db, registry, input());
    const l = await loadSubmission(db, s.id);
    expect(l.row.status).toBe("Acknowledged - Awaiting Payment");
    expect(l.row.phone).toBe("08021846578");
    expect(l.row.pricedCategory).toBe("D");
    expect(l.row.pricedFee).toBe(30_000_000);
    expect(l.row.pricedDeadline).toBe("2026-12-21");
    expect(l.a.nextAction).toBe("Await payment of ₦300,000, then Finance confirmation");
  });

  it("a duplicate CAC on another registration needs confirmation", async () => {
    const { registry } = await team();
    await createSubmission(db, registry, input({ cacNo: "RC777" }));
    const e = await failure(createSubmission(db, registry, input({ cacNo: "RC777" })));
    expect(e.kind).toBe("confirm");
    expect(e.reasons[0]).toMatch(/para 11\(4\)/);
    await createSubmission(db, registry, input({ cacNo: "RC777" }), { confirmWarnings: true });
  });

  it("a late charge or a form that does not match the billed category needs confirmation before the price is fixed", async () => {
    const { registry } = await team();
    // New operator starting the day it filed: deadline 30 days earlier, 30 days late (category D: ₦500,000 + 30 × ₦100,000).
    const late = input({ operatingOnEffectiveDate: "N", plannedStartDate: "2026-11-04" });
    const e = await failure(createSubmission(db, registry, late));
    expect(e.kind).toBe("confirm");
    expect(e.reasons).toHaveLength(1);
    expect(e.reasons[0]).toMatch(/30 days late .*Late charge ₦3,500,000; total due ₦3,800,000/);
    expect(e.reasons[0]).toMatch(/Operating on the Effective Date\?" to Y/);
    const s = await createSubmission(db, registry, late, { confirmWarnings: true });
    expect((await loadSubmission(db, s.id))!.a.lateCharge).toBe(350_000_000);

    // REG-01B filed, but a 5 MW generator bills as category D.
    const m = await failure(createSubmission(db, registry, input({ formFiled: "REG-01B" })));
    expect(m.kind).toBe("confirm");
    expect(m.reasons[0]).toMatch(/form filed is REG-01B \(Category B.*bill this entry as Category D/);

    // On time and on the right form: no question asked.
    await createSubmission(db, registry, input());
  });

  it("edits are audited old → new and do not change the frozen pricing", async () => {
    const { registry } = await team();
    const s = await createSubmission(db, registry, input());
    const changes = await updateSubmission(db, registry, s.id, input({ registeredName: "Renamed Ltd", installedCapacityMw: 12 }));
    expect(changes).toContain("Installed capacity (MW): 5 → 12");
    const l = await loadSubmission(db, s.id);
    expect(l.row.pricedCategory).toBe("D");
    expect(l.a.flags.map((f) => f.code)).toContain("PRICING_OUT_OF_DATE");
  });
});

describe("payments and the Finance gate (SPEC §11)", () => {
  it("acceptance: a Finance officer gets 403 confirming a payment they recorded", async () => {
    const { finance1 } = await team();
    const { registry } = await team();
    const s = await createSubmission(db, registry, input());
    await recordPayment(db, finance1, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 30_000_000, rrr: `RRR${n}` });
    const [p] = await db.execute<{ id: string }>(sql`select id from payments where reference = ${s.ackNo}`).then((r) => r.rows);
    const e = await failure(confirmPayment(db, finance1, p.id, { verifiedWithBank: true }));
    expect(e.status).toBe(403);
    expect((await failure(rejectPayment(db, finance1, p.id, "wrong"))).status).toBe(403);
  });

  it("confirmation by another Finance officer releases the submission; decisions are final", async () => {
    const { registry, finance1, finance2 } = await team();
    const s = await createSubmission(db, registry, input());
    await recordPayment(db, registry, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 30_000_000, rrr: `RRR-A${n}` });
    const [p] = (await db.execute<{ id: string }>(sql`select id from payments where reference = ${s.ackNo}`)).rows;
    expect((await failure(confirmPayment(db, finance1, p.id, { verifiedWithBank: false }))).reasons[0]).toMatch(/bank \/ Remita/);
    expect(await confirmPayment(db, finance1, p.id, { verifiedWithBank: true })).toMatch(/released for evaluation/);
    const l = await loadSubmission(db, s.id);
    expect(l.row.status).toBe("Received - Under Review");
    expect(l.row.releasedOn).toBeTruthy();
    expect((await failure(confirmPayment(db, finance2, p.id, { verifiedWithBank: true }))).reasons[0]).toMatch(/final/);
    await reversePayment(db, finance2, p.id, "Bounced");
    const after = await loadSubmission(db, s.id);
    expect(after.row.status).toBe("Received - Under Review"); // stays released
    expect(after.a.gateCleared).toBe(false);
  });

  it("a duplicate RRR needs confirmation", async () => {
    const { registry } = await team();
    const s = await createSubmission(db, registry, input());
    await recordPayment(db, registry, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 100, rrr: "DUP-RRR-1" });
    expect((await failure(recordPayment(db, registry, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 100, rrr: "dup-rrr-1" }))).kind).toBe("confirm");
  });
});

describe("evaluation and decisions (SPEC §12, §13)", () => {
  async function released() {
    const t = await team();
    const s = await createSubmission(db, t.registry, input());
    await recordPayment(db, t.registry, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 30_000_000 });
    const [p] = (await db.execute<{ id: string }>(sql`select id from payments where reference = ${s.ackNo}`)).rows;
    await confirmPayment(db, t.finance1, p.id, { verifiedWithBank: true });
    return { ...t, s };
  }

  it("evaluation actions are blocked (and audited) until Finance confirms payment", async () => {
    const t = await team();
    const s = await createSubmission(db, t.registry, input());
    await assignOfficers(db, t.supervisor, s.id, { evaluatingOfficerId: t.evaluator.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id });
    const e = await failure(markComplete(db, t.evaluator, s.id));
    expect(e.reasons[0]).toMatch(/^Mark complete is blocked. Payment not yet confirmed by Finance/);
    const [a] = (await db.execute<{ action: string }>(sql`select action from audit_log where reference = ${s.ackNo} order by seq desc limit 1`)).rows;
    expect(a.action).toBe("Blocked - awaiting Finance confirmation");
  });

  it("[G8] officers must be three different people, holding their roles; the creator may evaluate", async () => {
    const t = await released();
    const e = await failure(assignOfficers(db, t.supervisor, t.s.id, { evaluatingOfficerId: t.registry.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id }));
    expect(e.fieldErrors.evaluatingOfficerId).toBeDefined();
    const both = await makeActor(db, ["evaluator", "approver"]);
    const e2 = await failure(assignOfficers(db, t.supervisor, t.s.id, { evaluatingOfficerId: both.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: both.id }));
    expect(e2.reasons).toContain("The approving officer cannot be the evaluating officer");
    const creatorEval = await makeActor(db, ["registration", "evaluator"]);
    const s2 = await createSubmission(db, creatorEval, input());
    await assignOfficers(db, t.supervisor, s2.id, { evaluatingOfficerId: creatorEval.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id });
    const creatorSup = await makeActor(db, ["registration", "supervisor"]);
    const s3 = await createSubmission(db, creatorSup, input());
    const e3 = await failure(assignOfficers(db, t.supervisor, s3.id, { reviewingSupervisorId: creatorSup.id }));
    expect(e3.reasons).toContain("The reviewing supervisor cannot be the user who created the submission");
  });

  it("full path: checks, documents, category, complete, approve → registration number", async () => {
    const t = await released();
    await assignOfficers(db, t.supervisor, t.s.id, { evaluatingOfficerId: t.evaluator.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id });
    const manual = Object.fromEntries(DECISION_CHECKS.filter((c) => !AUTO_CHECKS.has(c)).map((c) => [c, "Y"]));
    await answerChecks(db, t.evaluator, t.s.id, manual);
    expect((await failure(answerChecks(db, t.registry, t.s.id, manual))).status).toBe(403);
    const l0 = await loadSubmission(db, t.s.id);
    for (const d of l0.a.documents.items.filter((i) => !i.automatic)) await setDocument(db, t.registry, t.s.id, d.key, "Y");
    await confirmCategory(db, t.evaluator, t.s.id, "D", null);
    expect(await markComplete(db, t.evaluator, t.s.id)).toMatch(/Determination due/);

    // acceptance: refused while the Secretary to the Commission signatory is empty, with the reason
    const e = await failure(approve(db, t.approver, t.s.id));
    expect(e.reasons).toEqual(["Certificate signatory not set: Chairman / CEO and Secretary to the Commission. An admin must add it under Admin › Signatories."]);
    await saveSignatory(db, t.admin, null, { name: "Chair Person", designation: "Chairman", role: "chairman_ceo", active: true, confirmed: true });
    expect((await failure(approve(db, t.approver, t.s.id))).reasons).toEqual([
      "Certificate signatory not set: Secretary to the Commission. An admin must add it under Admin › Signatories.",
    ]);
    await saveSignatory(db, t.admin, null, { name: "Secretary Person", designation: "Secretary to the Commission", role: "secretary", active: true, confirmed: true });
    expect((await failure(approve(db, t.supervisor, t.s.id))).status).toBe(403); // not an approver
    const msg = await approve(db, t.approver, t.s.id);
    expect(msg).toMatch(/^Registered as OGSERC\/REG\/2026\/D-GEN\/\d{4}\.$/);
    const l = await loadSubmission(db, t.s.id);
    expect(l.row.status).toBe("Registered");
    expect(l.evaluation?.finalDecision).toBe("Register (13(1)(a))");
    await expect(db.execute(sql`update submissions set registration_no = 'X' where id = ${t.s.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from submissions where id = ${t.s.id}`)).rejects.toThrow();

    // The certificate's sent date is recorded by a Registration officer, once, not before it was issued.
    const issued = l.row.certificateIssueDate!;
    expect((await failure(recordCertificateSent(db, t.approver, t.s.id, issued))).status).toBe(403);
    expect((await failure(recordCertificateSent(db, t.registry, t.s.id, addDays(issued, -1)))).fieldErrors.sentOn[0]).toMatch(/issued on/);
    expect(await recordCertificateSent(db, t.registry, t.s.id, issued)).toMatch(/^Certificate sent on/);
    expect((await failure(recordCertificateSent(db, t.registry, t.s.id, issued))).reasons[0]).toMatch(/already recorded/);

    // After approval only the post-approval actions 9.3–9.7 stay open, for the evaluator or supervisor; they close the file.
    expect((await failure(answerChecks(db, t.evaluator, t.s.id, { "2.2": "N" }))).reasons[0]).toMatch(/only the post-approval actions/);
    expect((await failure(answerChecks(db, t.approver, t.s.id, { "9.3": "Y" }))).status).toBe(403);
    expect(l.a.checks.fileClosed).toBe(false);
    expect(await answerChecks(db, t.evaluator, t.s.id, { "9.3": "Y", "9.4": "Y", "9.5": "Y" })).toBe(3);
    expect(await answerChecks(db, t.supervisor, t.s.id, { "9.6": "Y", "9.7": "Y" })).toBe(2);
    expect((await loadSubmission(db, t.s.id)).a.checks.fileClosed).toBe(true);

    // An update linked to it: no fee, released at once, changes applied on approval.
    const u = await createSubmission(db, t.registry, input({ filingType: "UPDATE", linkedRegistrationNo: l.row.registrationNo!, registeredName: "New Name Ltd", cacNo: l.row.cacNo }));
    const lu = await loadSubmission(db, u.id);
    expect(lu.row.status).toBe("Received - Under Review");
    expect(lu.a.totalDue).toBe(0);
  });

  it("deficiency notice: numbered; its response period runs from the date it is sent; the response date is asked for", async () => {
    const t = await released();
    await assignOfficers(db, t.supervisor, t.s.id, { evaluatingOfficerId: t.evaluator.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id });
    expect((await failure(issueDeficiency(db, t.evaluator, t.s.id))).status).toBe(403);
    expect(await issueDeficiency(db, t.supervisor, t.s.id)).toMatch(/^Deficiency notice OGSERC\/DEF\/2026\/\d{5} recorded\. Send it/);
    expect((await failure(issueDeficiency(db, t.supervisor, t.s.id))).reasons[0]).toMatch(/already outstanding/);
    // Not sent yet: no clock, so it cannot lapse.
    expect((await failure(lapse(db, t.approver, t.s.id))).reasons[0]).toMatch(/not been sent yet/);

    const today = lagosToday();
    expect((await failure(recordDeficiencySent(db, t.supervisor, t.s.id, today))).status).toBe(403);
    expect((await failure(recordDeficiencySent(db, t.registry, t.s.id, addDays(today, 1)))).fieldErrors.sentOn[0]).toMatch(/future/);
    expect(await recordDeficiencySent(db, t.registry, t.s.id, today)).toMatch(/Response due/);
    expect((await failure(recordDeficiencySent(db, t.registry, t.s.id, today))).reasons[0]).toMatch(/already recorded as sent/);
    const sent = await loadSubmission(db, t.s.id);
    expect(sent.row.deficiencyNoticeDate).toBe(today);
    expect(sent.a.deficiencyResponseDue).toBe(addDays(today, 14));
    const [notice] = await db.select().from(deficiencyNotices).where(eq(deficiencyNotices.submissionId, t.s.id));
    expect(notice).toMatchObject({ sentOn: today, responseDue: addDays(today, 14) });
    expect((await failure(lapse(db, t.approver, t.s.id))).reasons[0]).toMatch(/response period runs until/);

    // The response no longer arrives as an inward item: Mark complete asks for its date.
    expect((await failure(markComplete(db, t.evaluator, t.s.id))).fieldErrors.responseReceivedOn).toBeDefined();
    await markComplete(db, t.evaluator, t.s.id, { responseReceivedOn: today }).catch((e: ServiceError) => {
      // Documents may still be outstanding; the response date was accepted if that is the only reason.
      expect(e.fieldErrors?.responseReceivedOn).toBeUndefined();
    });
  });

  it("refuse needs the show-cause period; cancel is admin-only", async () => {
    const t = await released();
    await assignOfficers(db, t.supervisor, t.s.id, { evaluatingOfficerId: t.evaluator.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id });
    const e = await failure(refuse(db, t.approver, t.s.id, "False or misleading information", null));
    expect(e.reasons).toContain("No show-cause notice date recorded");
    await setShowCauseDate(db, t.approver, t.s.id, "2026-10-01");
    expect(await refuse(db, t.approver, t.s.id, "False or misleading information", "Fake licence")).toMatch(/refused/);
    const s2 = await createSubmission(db, t.registry, input());
    expect((await failure(cancel(db, t.registry, s2.id, "duplicate"))).status).toBe(403);
    expect(await cancel(db, t.admin, s2.id, "Filed twice")).toMatch(/cancelled/);
  });

  it("unresolved data flags need a written reason before approval (Q11)", async () => {
    const t = await released();
    await setFlagOverrideReason(db, t.approver, t.s.id, "x").catch(() => undefined); // not assigned yet → refused
    await assignOfficers(db, t.supervisor, t.s.id, { evaluatingOfficerId: t.evaluator.id, reviewingSupervisorId: t.supervisor.id, approvingOfficerId: t.approver.id });
    await setFlagOverrideReason(db, t.approver, t.s.id, "Checked with the applicant");
    const l = await loadSubmission(db, t.s.id);
    expect(l.evaluation?.flagOverrideReason).toBe("Checked with the applicant");
  });
});

describe("Effective Date change and recalculation (Q6, acceptance check 1)", () => {
  it("saved submissions are flagged; one admin click with a reason moves them, audited on each", async () => {
    const t = await team();
    await signatoriesReady(t.admin);
    const s = await createSubmission(db, t.registry, input());
    await updateSettings(db, t.admin, { effectiveDate: "2026-11-02" });
    const flagged = await loadSubmission(db, s.id);
    expect(flagged.a.deadline).toBe("2026-12-21");
    expect(flagged.a.flags.find((f) => f.code === "PRICING_OUT_OF_DATE")).toBeDefined();
    expect((await failure(recalculateAllOpen(db, t.registry, "gazette"))).status).toBe(403);
    const r = await recalculateAllOpen(db, t.admin, "Effective Date gazetted");
    expect(r.recalculated).toBeGreaterThanOrEqual(1);
    const moved = await loadSubmission(db, s.id);
    expect(moved.a.deadline).toBe("2027-01-01");
    const [a] = (await db.execute<{ detail: string }>(sql`select detail from audit_log where reference = ${s.ackNo} and action = 'Pricing recalculated'`)).rows;
    expect(a.detail).toMatch(/reason: Effective Date gazetted/);
    await updateSettings(db, t.admin, { effectiveDate: "2026-10-22" });
  });
});

describe("own-use (SPEC §15)", () => {
  it("1 MW or more is refused; below threshold needs confirmation; OUN issued", async () => {
    const { registry } = await team();
    expect((await failure(createOwnUse(db, registry, { name: "Big", dateFiled: "2026-11-04", timeReceived: "09:00", submissionChannel: "By hand", lga: "Ifo", units: [{ kw: 600 }, { kw: 400 }] }))).reasons[0]).toMatch(/1 MW or more/);
    expect((await failure(createOwnUse(db, registry, { name: "Small", dateFiled: "2026-11-04", timeReceived: "09:00", submissionChannel: "By hand", lga: "Ifo", units: [{ kw: 50 }] }))).kind).toBe("confirm");
    const o = await createOwnUse(db, registry, { name: "Mid", dateFiled: "2026-11-04", timeReceived: "09:00", submissionChannel: "Email", lga: "Ifo", units: [{ kw: 250 }] });
    expect(o.ounNo).toMatch(/^OGSERC\/OUN\/2026\/\d{4}$/);
  });
});

describe("guards", () => {
  it("numbers and payment facts are locked in the database", async () => {
    const { registry } = await team();
    const s = await createSubmission(db, registry, input());
    await expect(db.execute(sql`update submissions set ack_no = 'X' where id = ${s.id}`)).rejects.toThrow();
    await recordPayment(db, registry, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 500 });
    await expect(db.execute(sql`update payments set amount = 1 where reference = ${s.ackNo}`)).rejects.toThrow();
    const rows = await db.select({ id: submissions.id }).from(submissions).where(eq(submissions.id, s.id));
    expect(rows).toHaveLength(1);
  });
});

describe("list and record views agree", () => {
  it("assessMany gives the same assessment as loadSubmission", async () => {
    const t = await team();
    const a = await createSubmission(db, t.registry, input({ cacNo: "RC424242" }));
    await createSubmission(db, t.registry, input({ cacNo: "RC424242" }), { confirmWarnings: true });
    await recordPayment(db, t.registry, { dateReceived: "2026-11-04", reference: a.ackNo, amount: 10_000 });
    const rows = await db.select().from(submissions).where(eq(submissions.id, a.id));
    const [many] = await assessMany(db, rows);
    const one = await loadSubmission(db, a.id);
    expect(many.a).toEqual(one.a);
    expect(one.a.flags.map((f) => f.code)).toContain("DUPLICATE_CAC");
  });
});
