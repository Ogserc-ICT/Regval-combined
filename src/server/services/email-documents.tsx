/**
 * Emailing the Commission's documents to the operator (Phase 13b, docs/PLAN.md §11m).
 *
 * The acknowledgement letter, a deficiency notice, the CERT-01 certificate and a payment
 * receipt can be emailed from a Register entry by a Registration officer. The PDF is generated
 * at the moment of sending by the same code as the Open and Download buttons, a copy of exactly
 * what was sent is kept in the private Blob store, and the sending officer is always copied
 * (Q31). When Microsoft 365 accepts the email, a deficiency notice or the certificate is
 * recorded as sent that day, through the same steps as "Record sent"; a date already recorded
 * stays as it is. EVAL-01 is internal and is never emailed (Q32).
 */
import { createHash, randomUUID } from "node:crypto";
import { renderToBuffer } from "@react-pdf/renderer";
import { and, asc, eq, inArray } from "drizzle-orm";
import QRCode from "qrcode";
import type { ReactElement } from "react";
import { addDays, lagosDate, longDate, type LocalDate } from "@/domain/dates";
import { checkRecipients, isEmailAddress, MAX_ATTACHMENT_BYTES, splitAddresses } from "@/domain/email";
import {
  checkTemplate,
  DEFAULT_TEMPLATES,
  fillTemplate,
  TEMPLATE_KIND_LABELS,
  unfilled,
  type Template,
  type TemplateKind,
  type TemplateValues,
} from "@/domain/email-templates";
import { formatNaira } from "@/domain/money";
import { FILING_LABELS } from "@/domain/registration/types";
import { auditActor, authorize, type Actor } from "../auth/actor";
import { writeAudit } from "../audit";
import { emailCopyStore, signatureBlobStore, type CopyStore, type SignatureStore } from "../blob";
import type { Db, DbOrTx, Tx } from "../db/connect";
import { deficiencyNotices, emailMessages, emailTemplates, submissions, users, type DocumentEmailKind } from "../db/schema";
import { blocked, notFound, Problems } from "../errors";
import type { Mailer } from "../email/mailer";
import { AcknowledgementLetter } from "../pdf/acknowledgement-letter";
import { Certificate } from "../pdf/certificate";
import { registerFonts } from "../pdf/common";
import { DeficiencyNotice } from "../pdf/deficiency-notice";
import { PaymentReceipt } from "../pdf/payment-receipt";
import { lagosToday } from "../time";
import { resendEmail, sendEmail, type EmailRow, type SendEmailOptions } from "./email";
import { acknowledgementData, certificateData, deficiencyData, receiptData } from "./letters";
import { getSettings } from "./settings";
import { applyCertificateSent, applyDeficiencySent } from "./submissions/workflow";

export type DocRef = { kind: DocumentEmailKind; submissionId: string; documentId?: string | null };

const UUID = /^[0-9a-f-]{36}$/i;
const fileSafe = (v: string) => v.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-|-$/g, "");

// ---------------------------------------------------------------------------
// Templates and standing copies (Admin › Email)

export type DocumentTemplate = Template & { kind: TemplateKind; ccUserIds: string[]; ccAddresses: string[]; custom: boolean; updatedAt: Date | null; updatedByName: string | null };

export async function getTemplates(db: DbOrTx): Promise<Record<TemplateKind, DocumentTemplate>> {
  const rows = await db
    .select({ t: emailTemplates, by: users.name })
    .from(emailTemplates)
    .leftJoin(users, eq(users.id, emailTemplates.updatedBy));
  const out = {} as Record<TemplateKind, DocumentTemplate>;
  for (const kind of Object.keys(DEFAULT_TEMPLATES) as TemplateKind[]) {
    const r = rows.find((x) => x.t.kind === kind);
    out[kind] = r
      ? { kind, subject: r.t.subject, body: r.t.body, ccUserIds: r.t.ccUserIds, ccAddresses: r.t.ccAddresses, custom: true, updatedAt: r.t.updatedAt, updatedByName: r.by }
      : { kind, ...DEFAULT_TEMPLATES[kind], ccUserIds: [], ccAddresses: [], custom: false, updatedAt: null, updatedByName: null };
  }
  return out;
}

export type TemplateInput = { subject: string; body: string; ccUserIds: string[]; ccAddresses: string | string[] };

/** Admin › Email: save one document's template and standing copies (audited). */
export async function saveTemplate(db: Db, actor: Actor | null, kind: TemplateKind, input: TemplateInput): Promise<void> {
  authorize(actor, "email:settings");
  if (!(kind in DEFAULT_TEMPLATES)) throw notFound("Document");
  const subject = input.subject.trim();
  const body = input.body.replace(/\r\n/g, "\n").trim();
  const p = new Problems();
  for (const x of checkTemplate(kind, { subject, body })) p.field(x.field, x.message);
  const addresses = splitAddresses(input.ccAddresses);
  const bad = addresses.filter((a) => !isEmailAddress(a));
  if (bad.length) p.field("ccAddresses", `Not an email address: ${bad.join(", ")}.`);
  const ids = [...new Set(input.ccUserIds.filter((x) => UUID.test(x)))];
  const staff = ids.length ? await db.select({ id: users.id, name: users.name, active: users.active }).from(users).where(inArray(users.id, ids)) : [];
  if (staff.length !== ids.length) p.field("ccUserIds", "A staff account chosen no longer exists.");
  if (ids.length + addresses.length > 8) p.field("ccAddresses", "At most 8 standing copies, so the officer can still add the operator and others.");
  p.throwIfAny();
  await db.transaction(async (tx) => {
    const values = { subject, body, ccUserIds: ids, ccAddresses: addresses, updatedBy: actor.id, updatedAt: new Date() };
    await tx.insert(emailTemplates).values({ kind, ...values }).onConflictDoUpdate({ target: emailTemplates.kind, set: values });
    const names = staff.map((s) => s.name);
    await writeAudit(tx, {
      actor: auditActor(actor),
      action: "Email template changed",
      module: "admin",
      entityType: "email_template",
      entityId: kind,
      detail: `${TEMPLATE_KIND_LABELS[kind]}: standing copies ${[...names, ...addresses].join(", ") || "none"} (and the sending officer); subject "${subject}"`,
      data: { kind, subject, body, ccUserIds: ids, ccAddresses: addresses },
    });
  });
}

/** Admin › Email: back to the default template with no standing copies. */
export async function resetTemplate(db: Db, actor: Actor | null, kind: TemplateKind): Promise<boolean> {
  authorize(actor, "email:settings");
  return db.transaction(async (tx) => {
    const gone = await tx.delete(emailTemplates).where(eq(emailTemplates.kind, kind)).returning({ kind: emailTemplates.kind });
    if (!gone.length) return false;
    await writeAudit(tx, { actor: auditActor(actor), action: "Email template changed", module: "admin", entityType: "email_template", entityId: kind, detail: `${TEMPLATE_KIND_LABELS[kind]}: back to the default, no standing copies` });
    return true;
  });
}

/** The standing copies' addresses: active staff accounts first, then the fixed addresses. */
async function standingCopies(db: DbOrTx, t: DocumentTemplate): Promise<string[]> {
  const staff = t.ccUserIds.length
    ? await db.select({ email: users.email }).from(users).where(and(inArray(users.id, t.ccUserIds), eq(users.active, true))).orderBy(asc(users.name))
    : [];
  return splitAddresses([...staff.map((s) => s.email), ...t.ccAddresses]);
}

// ---------------------------------------------------------------------------
// The document

type Loaded = {
  label: string;
  /** The number on the document (ACK, DEF, REG or PAY). */
  reference: string;
  documentId: string | null;
  filename: string;
  /** Why it cannot be emailed now, if it cannot. */
  notSendable: string | null;
  values: TemplateValues;
  /** What sending does to the document's sent date. */
  sentDate: { sets: boolean; note: string | null };
  /** Where Open shows the same PDF. */
  openHref: string;
  render: () => Promise<Buffer>;
};

type Ctx = { today: LocalDate; origin: string; signatures: SignatureStore; actor: Actor };

async function loadDocument(db: DbOrTx, ref: DocRef, ctx: Ctx): Promise<Loaded> {
  if (!UUID.test(ref.submissionId)) throw notFound("Submission");
  const [row] = await db.select().from(submissions).where(eq(submissions.id, ref.submissionId));
  if (!row || !row.status) throw notFound("Submission");
  const pdf = (el: ReactElement) => async () => {
    registerFonts();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- renderToBuffer wants a <Document> element
    return renderToBuffer(el as any);
  };
  const base = `/api/pdf`;
  switch (ref.kind) {
    case "acknowledgement": {
      const x = await acknowledgementData(db, row.id, { id: ctx.actor.id, name: ctx.actor.name }, ctx.signatures);
      return {
        label: TEMPLATE_KIND_LABELS.acknowledgement,
        reference: x.ackNo,
        documentId: null,
        filename: `Acknowledgement-${fileSafe(x.ackNo)}.pdf`,
        notSendable: null,
        values: { filing: x.filingLabel.toLowerCase() },
        sentDate: { sets: false, note: null },
        openHref: `${base}/acknowledgement/${row.id}`,
        render: pdf(<AcknowledgementLetter x={x} />),
      };
    }
    case "deficiency": {
      if (!ref.documentId || !UUID.test(ref.documentId)) throw notFound("Deficiency notice");
      const x = await deficiencyData(db, row.id, ref.documentId, ctx.signatures, { sendingOn: ctx.today });
      const sets = !x.sentOn && x.outstanding;
      const due = x.sentOn ? x.responseDue : addDays(ctx.today, (await getSettings(db)).deficiencyResponseDays);
      return {
        label: `${TEMPLATE_KIND_LABELS.deficiency} ${x.defNo}`,
        reference: x.defNo,
        documentId: x.noticeId,
        filename: `Deficiency-${fileSafe(x.defNo)}.pdf`,
        notSendable: !x.sentOn && !x.outstanding ? `${x.defNo} is no longer outstanding and was never recorded as sent, so it cannot be emailed now.` : null,
        values: { defNo: x.defNo, responseDue: longDate(due) },
        sentDate: x.sentOn
          ? { sets: false, note: `${x.defNo} is already recorded as sent on ${longDate(x.sentOn)}. That date stays; this email goes as a copy.` }
          : { sets, note: sets ? `Sending records ${x.defNo} as sent today, ${longDate(ctx.today)}: the response is then due ${longDate(due)}. The attached notice carries today's date and the issuing officer's e-signature.` : null },
        openHref: `${base}/deficiency/${row.id}?notice=${x.noticeId}`,
        render: pdf(<DeficiencyNotice x={x} />),
      };
    }
    case "certificate": {
      const x = await certificateData(db, row.id, ctx.signatures);
      const qr = await QRCode.toBuffer(`${ctx.origin}/register/${x.submissionId}`, { margin: 0, width: 240, errorCorrectionLevel: "M" });
      return {
        label: TEMPLATE_KIND_LABELS.certificate,
        reference: x.registrationNo,
        documentId: null,
        filename: `CERT-01-${fileSafe(x.registrationNo)}.pdf`,
        notSendable: x.voidReason
          ? `The registration is ${x.voidReason}: its certificate cannot be emailed.`
          : x.draftReason
            ? `The certificate is still a draft. ${x.draftReason}`
            : null,
        values: {},
        sentDate: row.certificateSentOn
          ? { sets: false, note: `The certificate is already recorded as sent on ${longDate(row.certificateSentOn)}. That date stays; this email goes as a copy.` }
          : { sets: true, note: `Sending records the certificate as sent today, ${longDate(ctx.today)}.` },
        openHref: `${base}/certificate/${row.id}`,
        render: pdf(<Certificate x={x} qr={qr} />),
      };
    }
    case "receipt": {
      if (!ref.documentId || !UUID.test(ref.documentId)) throw notFound("Payment");
      const x = await receiptData(db, ref.documentId, ctx.signatures);
      if (x.ownerType !== "submission" || x.ownerId !== row.id) throw notFound("Payment");
      const qr = await QRCode.toBuffer(`${ctx.origin}${x.ownerPath}`, { margin: 0, width: 240, errorCorrectionLevel: "M" });
      return {
        label: `${TEMPLATE_KIND_LABELS.receipt} ${x.payNo}`,
        reference: x.payNo,
        documentId: ref.documentId,
        filename: `Receipt-${fileSafe(x.payNo)}.pdf`,
        notSendable: x.reversedReason
          ? `${x.payNo} was reversed: its receipt cannot be emailed.`
          : x.draftReason
            ? `The receipt is still a draft. ${x.draftReason}`
            : null,
        values: { payNo: x.payNo, amount: formatNaira(x.amount) },
        sentDate: { sets: false, note: null },
        openHref: `${base}/receipt/${ref.documentId}`,
        render: pdf(<PaymentReceipt x={x} qr={qr} />),
      };
    }
  }
}

// ---------------------------------------------------------------------------
// The send dialog

export type PreparedEmail = {
  kind: DocumentEmailKind;
  label: string;
  reference: string;
  ackNo: string;
  registeredName: string;
  complianceOfficer: string | null;
  to: string;
  /** Standing copies for this document. */
  cc: string[];
  /** The sending officer, always copied (Q31). */
  sender: string;
  subject: string;
  body: string;
  /** Placeholders the template could not fill (the officer should finish them). */
  unfilled: string[];
  filename: string;
  openHref: string;
  notSendable: string | null;
  sentDateNote: string | null;
  storage: boolean;
};

const baseValues = (row: typeof submissions.$inferSelect, settings: Awaited<ReturnType<typeof getSettings>>, actor: Actor): TemplateValues => ({
  registeredName: row.registeredName,
  complianceOfficer: row.complianceOfficer?.trim() || "Sir/Madam",
  ackNo: row.ackNo,
  filing: FILING_LABELS[row.filingType as keyof typeof FILING_LABELS]?.toLowerCase(),
  registrationNo: row.registrationNo ?? row.linkedRegistrationNo,
  officerName: actor.name,
  commissionAddress: settings.letterAddress,
  commissionEmail: settings.letterEmail,
});

/** What the send dialog starts with: recipients, the filled-in template, and whether it can go. */
export async function prepareDocumentEmail(
  db: DbOrTx,
  actor: Actor | null,
  ref: DocRef,
  opts: { origin: string; signatures?: SignatureStore; copies?: CopyStore },
): Promise<PreparedEmail> {
  authorize(actor, "email:send");
  const today = lagosToday();
  const doc = await loadDocument(db, ref, { today, origin: opts.origin, signatures: opts.signatures ?? signatureBlobStore, actor });
  const [row] = await db.select().from(submissions).where(eq(submissions.id, ref.submissionId));
  const [settings, templates] = await Promise.all([getSettings(db), getTemplates(db)]);
  const t = templates[ref.kind];
  const values = { ...baseValues(row, settings, actor), ...doc.values };
  const subject = fillTemplate(t.subject, values);
  const body = fillTemplate(t.body, values);
  const to = row.email?.trim().toLowerCase() ?? "";
  const sender = actor.email.toLowerCase();
  return {
    kind: ref.kind,
    label: doc.label,
    reference: doc.reference,
    ackNo: row.ackNo,
    registeredName: row.registeredName,
    complianceOfficer: row.complianceOfficer,
    to,
    cc: (await standingCopies(db, t)).filter((a) => a !== to && a !== sender),
    sender,
    subject,
    body,
    unfilled: unfilled(`${subject}\n${body}`),
    filename: doc.filename,
    openHref: doc.openHref,
    notSendable: doc.notSendable,
    sentDateNote: doc.sentDate.note,
    storage: (opts.copies ?? emailCopyStore).enabled(),
  };
}

// ---------------------------------------------------------------------------
// Sending

export type EmailDocumentInput = { to: string; cc: string; subject: string; body: string };

export type EmailDocumentOptions = { origin: string; mailer?: Mailer; signatures?: SignatureStore; copies?: CopyStore };

/** The sent date an accepted email records, in the transaction that marks it sent. */
function onSentFor(actor: Actor, kind: DocumentEmailKind, submissionId: string, documentId: string | null, sentOn: LocalDate): SendEmailOptions["onSent"] {
  if (kind === "deficiency" && documentId) {
    return async (tx: Tx) => {
      const [n] = await tx.select({ defNo: deficiencyNotices.defNo, sentOn: deficiencyNotices.sentOn }).from(deficiencyNotices).where(eq(deficiencyNotices.id, documentId));
      if (!n || n.sentOn) return { sentDateSet: null, note: n?.sentOn ? `Sent date stays ${longDate(n.sentOn)}` : undefined };
      const msg = await applyDeficiencySent(tx, actor, submissionId, sentOn, { noticeId: documentId, how: " (emailed)" });
      return { sentDateSet: sentOn, note: msg };
    };
  }
  if (kind === "certificate") {
    return async (tx: Tx) => {
      const [s] = await tx.select({ sentOn: submissions.certificateSentOn }).from(submissions).where(eq(submissions.id, submissionId));
      if (s?.sentOn) return { sentDateSet: null, note: `Sent date stays ${longDate(s.sentOn)}` };
      const msg = await applyCertificateSent(tx, actor, submissionId, sentOn, { how: " (emailed)" });
      return { sentDateSet: sentOn, note: msg };
    };
  }
  return undefined;
}

/** Email one document to the operator. Throws "blocked" with the reason when it does not go. */
export async function emailDocument(db: Db, actor: Actor | null, ref: DocRef, input: EmailDocumentInput, opts: EmailDocumentOptions): Promise<EmailRow> {
  authorize(actor, "email:send");
  const copies = opts.copies ?? emailCopyStore;
  if (!copies.enabled()) throw blocked("File storage is not set up (connect a private Blob store in Vercel): the app keeps a copy of every document it emails.");
  const today = lagosToday();
  const doc = await loadDocument(db, ref, { today, origin: opts.origin, signatures: opts.signatures ?? signatureBlobStore, actor });
  if (doc.notSendable) throw blocked(doc.notSendable);
  const left = unfilled(`${input.subject}\n${input.body}`);
  if (left.length) throw blocked(`Fill in or remove ${left.join(", ")} before sending.`);

  // Q31: the sending officer is always copied, so the mailbox shows who sent it.
  const to = splitAddresses(input.to);
  const cc = splitAddresses([input.cc, actor.email]).filter((a) => !to.includes(a));

  const bytes = await doc.render();
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw blocked(`The PDF is too large to email (${Math.round(bytes.byteLength / 1024)} KB).`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = `emails/${ref.submissionId}/${randomUUID()}/${doc.filename}`;
  const attachment = { name: doc.filename, contentType: "application/pdf", bytes };

  // Check the recipients before keeping a copy, so a typo leaves nothing behind.
  const r = checkRecipients(to, cc);
  if (r.problems.length) {
    const p = new Problems();
    for (const x of r.problems) p.field(x.field, x.message);
    p.throwIfAny();
  }
  await copies.save(path, bytes, attachment.contentType);

  return sendEmail(
    db,
    actor,
    { kind: ref.kind, submissionId: ref.submissionId, documentId: doc.documentId, reference: doc.reference, to, cc, subject: input.subject, body: input.body, attachment },
    {
      permission: "email:send",
      mailer: opts.mailer,
      attachmentCopy: { path, sha256 },
      onSent: doc.sentDate.sets ? onSentFor(actor, ref.kind, ref.submissionId, doc.documentId, today) : undefined,
    },
  );
}

/** Try a failed (or cut-off) document email again, with the copy kept when it was first sent. */
export async function retryDocumentEmail(db: Db, actor: Actor | null, emailId: string, opts: { mailer?: Mailer; copies?: CopyStore } = {}): Promise<EmailRow> {
  authorize(actor, "email:send");
  if (!UUID.test(emailId)) throw notFound("Email");
  const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, emailId));
  if (!row || row.kind === "test" || !row.submissionId) throw notFound("Email");
  let attachment = null;
  if (row.attachmentPath) {
    const bytes = await (opts.copies ?? emailCopyStore).read(row.attachmentPath);
    if (!bytes) throw blocked("The copy of the document kept for this email cannot be read. Send the document again from its card.");
    if (row.attachmentSha256 && createHash("sha256").update(bytes).digest("hex") !== row.attachmentSha256) {
      throw blocked("The copy of the document kept for this email has changed. Send the document again from its card.");
    }
    attachment = { name: row.attachmentName ?? "document.pdf", contentType: row.attachmentType ?? "application/pdf", bytes };
  }
  const printedOn = lagosDate(row.createdAt);
  const today = lagosToday();
  if (row.kind === "deficiency" && row.documentId) {
    const [n] = await db.select({ defNo: deficiencyNotices.defNo, sentOn: deficiencyNotices.sentOn }).from(deficiencyNotices).where(eq(deficiencyNotices.id, row.documentId));
    if (n && !n.sentOn && printedOn !== today) {
      throw blocked(`This copy of ${n.defNo} is dated ${longDate(printedOn)}. Email the notice again from its card, so it carries today's date and the response period runs from today.`);
    }
  }
  const sentOn = row.kind === "deficiency" ? printedOn : today;
  return resendEmail(db, actor, row.id, attachment, {
    permission: "email:send",
    mailer: opts.mailer,
    onSent: onSentFor(actor, row.kind as DocumentEmailKind, row.submissionId, row.documentId, sentOn),
  });
}
