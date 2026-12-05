/**
 * Subject and message templates for the documents emailed to operators (Phase 13b,
 * docs/PLAN.md §11m). An admin edits them under Admin › Email; until then these defaults
 * apply. Placeholders are written {name}; the send dialog fills them in and the officer can
 * still edit the result before sending. Pure: no I/O.
 */
import { BODY_MAX, SUBJECT_MAX } from "./email";

export type TemplateKind = "acknowledgement" | "deficiency" | "certificate" | "receipt";

export const TEMPLATE_KIND_LABELS: Record<TemplateKind, string> = {
  acknowledgement: "Acknowledgement letter",
  deficiency: "Deficiency notice",
  certificate: "CERT-01 certificate",
  receipt: "Payment receipt",
};

export const PLACEHOLDERS = {
  registeredName: "The operator's registered name",
  complianceOfficer: "The compliance officer's name (\"Sir/Madam\" when none is recorded)",
  ackNo: "The acknowledgement number",
  filing: "The filing: new registration, update or annual confirmation",
  defNo: "The deficiency notice number",
  responseDue: "The date the response to the deficiency notice is due",
  registrationNo: "The registration number",
  payNo: "The payment (receipt) number",
  amount: "The amount paid, in naira",
  officerName: "The name of the officer sending the email",
  commissionAddress: "The Commission's address on letters",
  commissionEmail: "The Commission's email on letters",
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;

/** Which placeholders mean something for each document. */
export const KIND_PLACEHOLDERS: Record<TemplateKind, readonly Placeholder[]> = {
  acknowledgement: ["registeredName", "complianceOfficer", "ackNo", "filing", "officerName", "commissionAddress", "commissionEmail"],
  deficiency: ["registeredName", "complianceOfficer", "ackNo", "defNo", "responseDue", "officerName", "commissionAddress", "commissionEmail"],
  certificate: ["registeredName", "complianceOfficer", "ackNo", "registrationNo", "officerName", "commissionAddress", "commissionEmail"],
  receipt: ["registeredName", "complianceOfficer", "ackNo", "payNo", "amount", "officerName", "commissionAddress", "commissionEmail"],
};

export type Template = { subject: string; body: string };

const SIGN_OFF = ["Yours faithfully,", "", "{officerName}", "For: Ogun State Electricity Regulatory Commission", "{commissionAddress}", "{commissionEmail}"].join("\n");

export const DEFAULT_TEMPLATES: Record<TemplateKind, Template> = {
  acknowledgement: {
    subject: "Acknowledgement of your filing {ackNo}: {registeredName}",
    body: [
      "Dear {complianceOfficer},",
      "",
      "The Commission acknowledges receipt of the {filing} filed by {registeredName}. Its acknowledgement letter is attached, with the fees due and any documents still outstanding.",
      "",
      "Please quote {ackNo} in all correspondence about this filing.",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  deficiency: {
    subject: "Deficiency notice {defNo}: {registeredName} ({ackNo})",
    body: [
      "Dear {complianceOfficer},",
      "",
      "Please find attached the Commission's deficiency notice {defNo} on the filing {ackNo} by {registeredName}. It lists what is outstanding.",
      "",
      "Your response is due by {responseDue}. Please quote {ackNo} in your response.",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  certificate: {
    subject: "Certificate of Registration {registrationNo}: {registeredName}",
    body: [
      "Dear {complianceOfficer},",
      "",
      "The Commission is pleased to send the attached Certificate of Registration of {registeredName}, registration number {registrationNo}.",
      "",
      "Please quote {registrationNo} in all future correspondence with the Commission.",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  receipt: {
    subject: "Payment receipt {payNo}: {registeredName} ({ackNo})",
    body: [
      "Dear {complianceOfficer},",
      "",
      "The Commission confirms receipt of your payment of {amount} against {ackNo}. The official receipt {payNo} is attached.",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
};

const TOKEN = /\{([A-Za-z]+)\}/g;

export type TemplateValues = Partial<Record<Placeholder, string | null | undefined>>;

/** Fill in the placeholders; an unknown or empty one is left visible so the officer notices it. */
export function fillTemplate(text: string, values: TemplateValues): string {
  return text.replace(TOKEN, (whole, name: string) => {
    const v = values[name as Placeholder];
    return v && v.trim() ? v.trim() : whole;
  });
}

/** Placeholders left unfilled in a text (the dialog warns about them). */
export function unfilled(text: string): string[] {
  return [...new Set([...text.matchAll(TOKEN)].map((m) => m[0]))];
}

export type TemplateProblem = { field: "subject" | "body"; message: string };

/** Checks an admin's template: present, within the email limits, and only placeholders that document has. */
export function checkTemplate(kind: TemplateKind, t: Template): TemplateProblem[] {
  const out: TemplateProblem[] = [];
  const allowed = KIND_PLACEHOLDERS[kind] as readonly string[];
  for (const field of ["subject", "body"] as const) {
    const v = t[field].trim();
    const max = field === "subject" ? SUBJECT_MAX : BODY_MAX;
    if (!v) out.push({ field, message: field === "subject" ? "Enter a subject." : "Enter a message." });
    else if (v.length > max) out.push({ field, message: `Too long (at most ${max.toLocaleString("en-NG")} characters).` });
    if (field === "subject" && /[\r\n]/.test(v)) out.push({ field, message: "The subject must be one line." });
    const unknown = [...new Set([...v.matchAll(TOKEN)].map((m) => m[1]).filter((n) => !allowed.includes(n)))];
    if (unknown.length) {
      out.push({ field, message: `Not a placeholder for the ${TEMPLATE_KIND_LABELS[kind].toLowerCase()}: ${unknown.map((n) => `{${n}}`).join(", ")}.` });
    }
  }
  return out;
}
