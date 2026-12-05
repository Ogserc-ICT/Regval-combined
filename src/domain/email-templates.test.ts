import { describe, expect, it } from "vitest";
import { checkTemplate, DEFAULT_TEMPLATES, fillTemplate, KIND_PLACEHOLDERS, unfilled, type TemplateKind } from "./email-templates";

describe("fillTemplate", () => {
  it("fills known placeholders and leaves empty or unknown ones visible", () => {
    expect(fillTemplate("Dear {complianceOfficer}, re {ackNo} {payNo} {nope}", { complianceOfficer: " A. Officer ", ackNo: "OGSERC/ACK/2026/00001", payNo: "" })).toBe(
      "Dear A. Officer, re OGSERC/ACK/2026/00001 {payNo} {nope}",
    );
  });

  it("lists what is left unfilled, once each", () => {
    expect(unfilled("{a} and {b} and {a}")).toEqual(["{a}", "{b}"]);
    expect(unfilled("nothing left")).toEqual([]);
  });
});

describe("the default templates", () => {
  it("use only their own document's placeholders, and fill completely", () => {
    for (const kind of Object.keys(DEFAULT_TEMPLATES) as TemplateKind[]) {
      expect(checkTemplate(kind, DEFAULT_TEMPLATES[kind])).toEqual([]);
      const values = Object.fromEntries(KIND_PLACEHOLDERS[kind].map((p) => [p, "x"]));
      const t = DEFAULT_TEMPLATES[kind];
      expect(unfilled(fillTemplate(`${t.subject}\n${t.body}`, values))).toEqual([]);
    }
  });
});

describe("checkTemplate", () => {
  it("refuses an empty, multi-line or over-long subject and another document's placeholders", () => {
    expect(checkTemplate("acknowledgement", { subject: " ", body: "" }).map((p) => p.field)).toEqual(["subject", "body"]);
    expect(checkTemplate("acknowledgement", { subject: "a\nb", body: "ok" })[0].message).toMatch(/one line/);
    expect(checkTemplate("acknowledgement", { subject: "x".repeat(251), body: "ok" })[0].message).toMatch(/Too long/);
    const p = checkTemplate("acknowledgement", { subject: "Receipt {payNo}", body: "Due {responseDue} {responseDue}" });
    expect(p.map((x) => x.message)).toEqual([
      "Not a placeholder for the acknowledgement letter: {payNo}.",
      "Not a placeholder for the acknowledgement letter: {responseDue}.",
    ]);
  });
});
