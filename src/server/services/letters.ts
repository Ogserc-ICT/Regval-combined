/**
 * The four registration documents (Phase 10; SPEC Â§24.1; templates in docs/templates/).
 * Each loader gathers what one document prints, from the current records, as plain data
 * for its PDF component in src/server/pdf/. The deficiency notice prints what was frozen
 * when it was issued.
 *
 * E-signatures (users.signaturePath) are stamped on the first three only, and only once the
 * person has done their step: the acknowledgement letter always (its signer is fixed when it
 * prints), the deficiency notice once sent, EVAL-01 once the final decision is recorded.
 * CERT-01 carries the e-signatures of the Chairman / CEO and the Secretary to the Commission,
 * uploaded on their rows under Admin â€º Signatories, once each is confirmed. The payment receipt
 * carries the Head of Finance's: their own, else that of the staff account linked to them.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { addDays, lagosDate, type LocalDate } from "@/domain/dates";
import { FILING_LABELS, ST, UNLICENSED } from "@/domain/registration/types";
import { POST_APPROVAL_CHECKS } from "@/domain/registration/checks";
import type { DbOrTx } from "../db/connect";
import { deficiencyNotices, ownUseNotifications, payments, signatories, users, type DeficiencyContents } from "../db/schema";
import { notFound, blocked } from "../errors";
import { lagosToday } from "../time";
import { signatureBlobStore, type SignatureStore } from "../blob";
import { getSettings } from "./settings";
import { signatoryImage, signaturesOf } from "./signatures";
import { loadSubmission, type LoadedSubmission } from "./submissions/load";

export type Letterhead = { address: string; email: string };

const letterhead = (l: LoadedSubmission): Letterhead => ({ address: l.settings.letterAddress, email: l.settings.letterEmail });

async function namesOf(db: DbOrTx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

const activityName = (l: LoadedSubmission, code: string | null) => (code ? (l.ref.activities.find((a) => a.code === code)?.name ?? code) : null);
const categoryText = (l: LoadedSubmission, cat: string | null) => {
  if (!cat) return null;
  const d = l.ref.fees.find((f) => f.category === cat)?.description;
  return d ? `${cat} â€” ${d}` : cat;
};

/** What a deficiency notice says, frozen into the notice when it is issued (issueDeficiency). */
export function deficiencyContents(l: LoadedSubmission, issuedByName: string | null): DeficiencyContents {
  const text = new Map(l.ref.checks.map((c) => [c.id, c.text]));
  return {
    documents: l.a.documents.items.filter((i) => i.value !== "Y" && i.value !== "N/A").map((i) => `${i.no}. ${i.document}`),
    checks: l.a.checks.results.filter((r) => r.value === "N").map((r) => `${text.get(r.id) ?? "Evaluation check"} (check ${r.id})`),
    remarks: l.evaluation?.remarks?.trim() || null,
    category: l.a.categoryApplied,
    totalDue: l.a.totalDue,
    paid: l.a.payments.amountPaid,
    balance: Math.max(0, l.a.balance),
    issuedByName,
  };
}

// ---------------------------------------------------------------------------
// Acknowledgement letter (para 10(3))

export type AcknowledgementData = {
  head: Letterhead;
  ackNo: string;
  date: LocalDate;
  filing: "NEW" | "UPDATE" | "ANNUAL";
  filingLabel: string;
  linkedRegistrationNo: string | null;
  to: string;
  address: string | null;
  attention: string | null;
  receivedAt: Date;
  dateSubmitted: LocalDate;
  deemedReceiptDate: LocalDate;
  channel: string;
  activities: string[];
  capacityMw: number | null;
  category: string | null;
  categoryConfirmed: boolean;
  fee: number;
  waiver: number;
  lateCharge: number;
  daysLate: number;
  deadline: LocalDate | null;
  totalDue: number;
  paid: number;
  balance: number;
  newOperator: boolean;
  received: string[];
  pending: string[];
  unlicensed: boolean;
  licenceApplicationDue: LocalDate | null;
  days: { determination: number; deficiency: number; showCause: number };
  signedBy: string;
  signature: Buffer | null;
};

export async function acknowledgementData(db: DbOrTx, id: string, printedBy: { id: string; name: string }, store: SignatureStore = signatureBlobStore): Promise<AcknowledgementData> {
  const l = await loadSubmission(db, id);
  const { row, a } = l;
  if (!row.status) throw blocked("Save the submission before printing its acknowledgement letter.");
  const names = await namesOf(db, [l.evaluation?.evaluatingOfficerId]);
  // Q28b default: the assigned evaluating officer, else the officer printing it.
  const signerId = l.evaluation?.evaluatingOfficerId && names.has(l.evaluation.evaluatingOfficerId) ? l.evaluation.evaluatingOfficerId : printedBy.id;
  const sigs = await signaturesOf(db, [signerId], store);
  const docs = a.documents.items;
  return {
    head: letterhead(l),
    ackNo: row.ackNo,
    date: lagosToday(),
    filing: row.filingType as AcknowledgementData["filing"],
    filingLabel: FILING_LABELS[row.filingType as keyof typeof FILING_LABELS],
    linkedRegistrationNo: row.linkedRegistrationNo,
    to: row.registeredName,
    address: row.registeredAddress,
    attention: row.complianceOfficer,
    receivedAt: row.receivedAt,
    dateSubmitted: row.dateSubmitted,
    deemedReceiptDate: row.deemedReceiptDate,
    channel: row.submissionChannel,
    activities: [row.primaryActivity, ...l.otherActivities].map((c) => activityName(l, c)).filter((x): x is string => !!x),
    capacityMw: row.installedCapacityMw,
    category: categoryText(l, a.categoryApplied),
    categoryConfirmed: !!row.confirmedCategory,
    fee: a.registrationFee,
    waiver: row.approvedWaiver,
    lateCharge: a.lateCharge,
    daysLate: a.daysLate,
    deadline: a.deadline,
    totalDue: a.totalDue,
    paid: a.payments.amountPaid,
    balance: Math.max(0, a.balance),
    newOperator: row.operatingOnEffectiveDate === "N",
    received: docs.filter((i) => i.value === "Y").map((i) => `${i.no}. ${i.document}`),
    pending: docs.filter((i) => i.value !== "Y" && i.value !== "N/A").map((i) => `${i.no}. ${i.document}`),
    unlicensed: row.licenceStatus === UNLICENSED,
    licenceApplicationDue: a.licenceApplicationDue,
    days: { determination: l.settings.determinationDays, deficiency: l.settings.deficiencyResponseDays, showCause: l.settings.showCauseDays },
    signedBy: names.get(signerId) ?? printedBy.name,
    signature: sigs.get(signerId) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Deficiency notice (para 13(1)(b))

export type DeficiencyData = {
  head: Letterhead;
  defNo: string;
  ackNo: string;
  /** The date sent; until it is sent the notice is a draft dated today. */
  date: LocalDate;
  responseDue: LocalDate;
  draft: boolean;
  to: string;
  address: string | null;
  attention: string | null;
  submissionDate: LocalDate;
  contents: DeficiencyContents;
  /** The issuing officer's e-signature, once the notice is sent. */
  signature: Buffer | null;
};

/**
 * The latest notice on the submission, or the one asked for. `sendingOn` prints a notice not yet
 * sent as it goes out by email that day (dated, signed, not a draft); its sent date is recorded
 * once Microsoft 365 accepts the email.
 */
export async function deficiencyData(
  db: DbOrTx,
  id: string,
  noticeId?: string | null,
  store: SignatureStore = signatureBlobStore,
  opts: { sendingOn?: LocalDate } = {},
): Promise<DeficiencyData & { noticeId: string; sentOn: LocalDate | null; outstanding: boolean }> {
  const l = await loadSubmission(db, id);
  const where = noticeId ? and(eq(deficiencyNotices.submissionId, id), eq(deficiencyNotices.id, noticeId)) : eq(deficiencyNotices.submissionId, id);
  const [notice] = await db.select().from(deficiencyNotices).where(where).orderBy(desc(deficiencyNotices.issuedAt)).limit(1);
  if (!notice) throw notFound("Deficiency notice");
  // Notices issued before Phase 10 froze nothing: rebuild them from the current records.
  let contents = notice.contents;
  if (!contents) {
    const names = await namesOf(db, [notice.issuedBy]);
    contents = deficiencyContents(l, names.get(notice.issuedBy ?? "") ?? null);
  }
  const today = lagosToday();
  const sent = notice.sentOn ?? opts.sendingOn ?? null;
  const sig = sent && notice.issuedBy ? ((await signaturesOf(db, [notice.issuedBy], store)).get(notice.issuedBy) ?? null) : null;
  const [latest] = await db.select({ id: deficiencyNotices.id }).from(deficiencyNotices).where(eq(deficiencyNotices.submissionId, id)).orderBy(desc(deficiencyNotices.issuedAt)).limit(1);
  return {
    noticeId: notice.id,
    sentOn: notice.sentOn,
    outstanding: latest?.id === notice.id && l.row.status === ST.DEFICIENCY,
    head: letterhead(l),
    defNo: notice.defNo,
    ackNo: l.row.ackNo,
    date: sent ?? today,
    responseDue: notice.responseDue ?? addDays(sent ?? today, l.settings.deficiencyResponseDays),
    draft: !sent,
    to: l.row.registeredName,
    address: l.row.registeredAddress,
    attention: l.row.complianceOfficer,
    submissionDate: l.row.deemedReceiptDate,
    contents,
    signature: sig,
  };
}

// ---------------------------------------------------------------------------
// EVAL-01 (internal)

export type EvalCheckLine = { id: string; text: string; value: string; automatic: boolean; applicable: boolean };
export type EvaluationData = {
  head: Letterhead;
  ackNo: string;
  registrant: string;
  filingLabel: string;
  categoryActivity: string;
  evaluator: string | null;
  supervisor: string | null;
  approver: string | null;
  /** E-signatures, once the final decision is recorded (dated the approval date). */
  signatures: { evaluator: Buffer | null; supervisor: Buffer | null; approver: Buffer | null };
  startedOn: LocalDate | null;
  stages: { title: string; checks: EvalCheckLine[] }[];
  postApproval: EvalCheckLine[];
  counts: { satisfied: number; failed: number; notApplicable: number; pending: number };
  recommendedOutcome: string;
  finalDecision: string | null;
  approvalDate: LocalDate | null;
  reasons: string | null;
  remarks: string | null;
  flags: string[];
  flagOverrideReason: string | null;
  registrationNo: string | null;
  printedOn: LocalDate;
};

export async function evaluationData(db: DbOrTx, id: string, store: SignatureStore = signatureBlobStore): Promise<EvaluationData> {
  const l = await loadSubmission(db, id);
  const { row, a } = l;
  const ev = l.evaluation;
  const names = await namesOf(db, [ev?.evaluatingOfficerId, ev?.reviewingSupervisorId, ev?.approvingOfficerId]);
  const name = (uid: string | null | undefined) => (uid ? (names.get(uid) ?? null) : null);
  const decided = !!(ev?.finalDecision && ev.approvalDate);
  const sigs = decided ? await signaturesOf(db, [ev?.evaluatingOfficerId, ev?.reviewingSupervisorId, ev?.approvingOfficerId], store) : new Map<string, Buffer>();
  const sig = (uid: string | null | undefined) => (uid ? (sigs.get(uid) ?? null) : null);
  const post = new Set<string>(POST_APPROVAL_CHECKS);
  const line = (c: (typeof l.ref.checks)[number]): EvalCheckLine => {
    const r = a.checks.results.find((x) => x.id === c.id);
    return { id: c.id, text: c.text, value: r?.value ?? "", automatic: !!r?.automatic, applicable: r?.applicable ?? true };
  };
  const ordered = [...l.ref.checks].sort((x, y) => x.sort - y.sort);
  const stages: EvaluationData["stages"] = [];
  for (const c of ordered.filter((c) => !post.has(c.id))) {
    const last = stages.at(-1);
    if (last?.title === c.stage) last.checks.push(line(c));
    else stages.push({ title: c.stage, checks: [line(c)] });
  }
  const act = activityName(l, row.primaryActivity);
  return {
    head: letterhead(l),
    ackNo: row.ackNo,
    registrant: row.registeredName,
    filingLabel: FILING_LABELS[row.filingType as keyof typeof FILING_LABELS],
    categoryActivity: [a.categoryApplied, act].filter(Boolean).join(" â€” ") || "Not determined",
    evaluator: name(ev?.evaluatingOfficerId),
    supervisor: name(ev?.reviewingSupervisorId),
    approver: name(ev?.approvingOfficerId),
    signatures: { evaluator: sig(ev?.evaluatingOfficerId), supervisor: sig(ev?.reviewingSupervisorId), approver: sig(ev?.approvingOfficerId) },
    startedOn: ev?.startedOn ?? null,
    stages,
    postApproval: ordered.filter((c) => post.has(c.id)).map(line),
    counts: { satisfied: a.checks.satisfied, failed: a.checks.failed, notApplicable: a.checks.notApplicable, pending: a.checks.pending },
    recommendedOutcome: a.recommendedOutcome,
    finalDecision: ev?.finalDecision ?? null,
    approvalDate: ev?.approvalDate ?? null,
    reasons: ev?.reasons ?? null,
    remarks: ev?.remarks ?? null,
    flags: a.flags.map((f) => f.text),
    flagOverrideReason: ev?.flagOverrideReason ?? null,
    registrationNo: row.registrationNo ?? a.registrationNoInUse,
    printedOn: lagosToday(),
  };
}

// ---------------------------------------------------------------------------
// CERT-01 certificate (para 13(5))

export type Signer = {
  name: string;
  designation: string;
  confirmed: boolean;
  /** Stamped on the line; only for a confirmed signatory with an e-signature. */
  signature?: Buffer | null;
};
export type CertificateData = {
  serial: string;
  registrationNo: string;
  registrant: string;
  cacNo: string | null;
  address: string | null;
  category: string;
  primaryActivity: string;
  otherActivities: string[];
  serviceArea: string;
  licence: string;
  issueDate: LocalDate;
  chairman: Signer | null;
  /** Second signatory on CERT-01: the Secretary to the Commission (decided 19 Nov 2026). */
  secretary: Signer | null;
  /** Why the certificate prints as a draft, if it does (Q28e). */
  draftReason: string | null;
  /** Set when the registration is no longer in force. */
  voidReason: string | null;
  needsReissue: boolean;
  submissionId: string;
};

async function signatoryRow(db: DbOrTx, role: "chairman_ceo" | "secretary" | "head_of_finance") {
  const rows = await db
    .select()
    .from(signatories)
    .where(and(eq(signatories.role, role), eq(signatories.active, true)))
    .orderBy(desc(signatories.confirmed), asc(signatories.name));
  return rows[0] ?? null;
}

async function signer(db: DbOrTx, role: "chairman_ceo" | "secretary", store: SignatureStore): Promise<Signer | null> {
  const s = await signatoryRow(db, role);
  if (!s) return null;
  const signature = s.confirmed ? await signatoryImage(db, s, store) : null;
  return { name: s.name, designation: s.designation, confirmed: s.confirmed, signature };
}

export async function certificateData(db: DbOrTx, id: string, store: SignatureStore = signatureBlobStore): Promise<CertificateData> {
  const l = await loadSubmission(db, id);
  const { row, a } = l;
  if (row.filingType !== "NEW" || !row.registrationNo || !row.certificateIssueDate) {
    throw blocked("A certificate exists only once a new registration is approved and has its registration number.");
  }
  const [chairman, secretary] = await Promise.all([signer(db, "chairman_ceo", store), signer(db, "secretary", store)]);
  const missing = [
    !chairman ? "no Chairman / CEO" : !chairman.confirmed ? `${chairman.name} (Chairman / CEO) not confirmed` : null,
    !secretary ? "no Secretary to the Commission" : !secretary.confirmed ? `${secretary.name} (Secretary to the Commission) not confirmed` : null,
  ].filter(Boolean);
  const area = [row.principalLga, row.otherLgas, row.townsEstates].map((x) => x?.trim()).filter(Boolean).join("; ");
  const licNos = l.licences.map((x) => x.licenceNo?.trim()).filter(Boolean);
  const licence = row.licenceStatus
    ? `${row.licenceStatus}${licNos.length ? `, No. ${licNos.join("; ")}` : ""}`
    : licNos.join("; ") || "None stated";
  return {
    serial: row.certificateSerial ? String(row.certificateSerial).padStart(4, "0") : "â€”",
    registrationNo: row.registrationNo,
    registrant: row.registeredName,
    cacNo: row.cacNo,
    address: row.registeredAddress,
    category: categoryText(l, a.categoryApplied) ?? "â€”",
    primaryActivity: activityName(l, row.primaryActivity) ?? "â€”",
    otherActivities: l.otherActivities.map((c) => activityName(l, c)).filter((x): x is string => !!x),
    serviceArea: area || "â€”",
    licence,
    issueDate: row.certificateIssueDate,
    chairman,
    secretary,
    draftReason: missing.length ? `Signatories: ${missing.join("; ")}. Confirm them under Admin â€º Signatories.` : null,
    voidReason: row.status && row.status !== "Registered" ? row.status : null,
    needsReissue: row.certificateNeedsReissue,
    submissionId: row.id,
  };
}

// ---------------------------------------------------------------------------
// Payment receipt (Finance; in the CERT-01 style)

export type ReceiptData = {
  head: Letterhead;
  /** The PAY number: the receipt is numbered by the payment it acknowledges. */
  payNo: string;
  amount: number;
  purpose: string;
  channel: string | null;
  rrr: string | null;
  dateReceived: LocalDate;
  /** The Lagos date Finance confirmed it, after the bank / Remita check. */
  confirmedOn: LocalDate;
  confirmedBy: string | null;
  payer: string;
  payerAddress: string | null;
  cacNo: string | null;
  /** The ACK (registration filing) or OUN (own-use notification) the payment was made against. */
  reference: string;
  referenceLabel: string;
  registrationNo: string | null;
  /** Registration filings only: the account as at the print date. */
  position: { totalDue: number; paid: number; balance: number } | null;
  headOfFinance: Signer | null;
  /** Stamped only when the Head of Finance is confirmed and has an e-signature (their own or the linked account's). */
  signature: Buffer | null;
  draftReason: string | null;
  reversedReason: string | null;
  printedOn: LocalDate;
  ownerType: "submission" | "own_use";
  ownerId: string;
  /** Where the QR code points (the record in this app). */
  ownerPath: string;
};

export async function receiptData(db: DbOrTx, paymentId: string, store: SignatureStore = signatureBlobStore): Promise<ReceiptData> {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p) throw notFound("Payment");
  if (p.financeStatus !== "Confirmed" || !p.decidedAt) {
    throw blocked(p.financeStatus === "Rejected" ? "A rejected payment has no receipt." : "A receipt prints only once Finance has confirmed the payment.");
  }
  const settings = await getSettings(db);
  let owner: Pick<ReceiptData, "payer" | "payerAddress" | "cacNo" | "registrationNo" | "referenceLabel" | "position" | "ownerPath">;
  if (p.ownerType === "submission") {
    const l = await loadSubmission(db, p.ownerId);
    owner = {
      payer: l.row.registeredName,
      payerAddress: l.row.registeredAddress,
      cacNo: l.row.cacNo,
      registrationNo: l.row.registrationNo ?? l.row.linkedRegistrationNo ?? null,
      referenceLabel: "Acknowledgement No.",
      position: { totalDue: l.a.totalDue, paid: l.a.payments.amountPaid, balance: Math.max(0, l.a.balance) },
      ownerPath: `/register/${l.row.id}?tab=payments`,
    };
  } else {
    const [o] = await db.select().from(ownUseNotifications).where(eq(ownUseNotifications.id, p.ownerId));
    if (!o) throw notFound("Own-use notification");
    owner = {
      payer: o.name,
      payerAddress: o.siteAddress,
      cacNo: o.cacNo,
      registrationNo: o.registrationNo,
      referenceLabel: "Own-use notification No.",
      position: null,
      ownerPath: `/own-use/${o.id}`,
    };
  }
  const hof = await signatoryRow(db, "head_of_finance");
  const draftReason = !hof
    ? "No Head of Finance under Admin â€º Signatories."
    : !hof.confirmed
      ? `${hof.name} (Head of Finance) is not confirmed under Admin â€º Signatories.`
      : null;
  const signature = hof?.confirmed ? await signatoryImage(db, hof, store) : null;
  return {
    head: { address: settings.letterAddress, email: settings.letterEmail },
    payNo: p.payNo,
    amount: p.amount,
    purpose: p.purpose?.trim() || "Registration fee",
    channel: p.channel,
    rrr: p.rrr,
    dateReceived: p.dateReceived,
    confirmedOn: lagosDate(p.decidedAt),
    confirmedBy: p.decidedByName,
    reference: p.reference,
    ownerType: p.ownerType,
    ownerId: p.ownerId,
    ...owner,
    headOfFinance: hof ? { name: hof.name, designation: hof.designation, confirmed: hof.confirmed } : null,
    signature,
    draftReason,
    reversedReason: p.reversed ? (p.reversalReason ?? "Reversed") : null,
    printedOn: lagosToday(),
  };
}
