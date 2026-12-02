import { describe, expect, it } from "vitest";
import { matchPeople, mentionAtCaret, mentionsIn, referenceCandidates, segments } from "./message-text";

describe("referenceCandidates", () => {
  it("finds every OGSERC number shape, once each, upper-cased", () => {
    const text = `Please check OGSERC/ACK/2026/00012 and ogserc/pay/2026/00003.
OUN: OGSERC/OUN/2026/0004, DEF OGSERC/DEF/2026/00001; cert OGSERC/REG/2026/D-GEN/0001 (own-use OGSERC/REG/2026/I-CPT/0002).
Again OGSERC/ACK/2026/00012.`;
    expect(referenceCandidates(text)).toEqual([
      "OGSERC/ACK/2026/00012",
      "OGSERC/PAY/2026/00003",
      "OGSERC/OUN/2026/0004",
      "OGSERC/DEF/2026/00001",
      "OGSERC/REG/2026/D-GEN/0001",
      "OGSERC/REG/2026/I-CPT/0002",
    ]);
  });

  it("follows a changed ACK prefix", () => {
    expect(referenceCandidates("See OGSERC/REGEVAL/ACK/2027/00001.")).toEqual(["OGSERC/REGEVAL/ACK/2027/00001"]);
  });

  it("ignores dates, fractions, paths and numbers glued to more text", () => {
    expect(referenceCandidates("Due 12/05/2026, ratio 3/4, /register/2026/00001, OGSERC/ACK/2026/000123, xOGSERC/ACK/2026/00001/9")).toEqual([]);
  });
});

describe("segments", () => {
  const links = { "OGSERC/ACK/2026/00012": "/register/abc", "OGSERC/PAY/2026/00003": "/register/abc?tab=payments" };
  const people = [
    { id: "u1", name: "Ada Bello" },
    { id: "u2", name: "Ada" },
  ];

  it("links only numbers that resolved, and keeps the text as typed", () => {
    expect(segments("See ogserc/ack/2026/00012, not OGSERC/ACK/2026/00099.", links)).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "ogserc/ack/2026/00012", href: "/register/abc" },
      { kind: "text", text: ", not OGSERC/ACK/2026/00099." },
    ]);
  });

  it("marks mentions, the longest name first, and leaves emails alone", () => {
    expect(segments("@Ada Bello and @Ada: mail ada@Ada.ng", {}, people)).toEqual([
      { kind: "mention", text: "@Ada Bello", userId: "u1" },
      { kind: "text", text: " and " },
      { kind: "mention", text: "@Ada", userId: "u2" },
      { kind: "text", text: ": mail ada@Ada.ng" },
    ]);
  });

  it("returns the whole text when nothing matches", () => {
    expect(segments("Hello")).toEqual([{ kind: "text", text: "Hello" }]);
    expect(segments("")).toEqual([]);
  });

  it("mixes links and mentions in order", () => {
    expect(segments("@Ada Bello OGSERC/PAY/2026/00003 ok", links, people).map((s) => s.kind)).toEqual(["mention", "text", "link", "text"]);
  });
});

describe("mentionsIn", () => {
  const people = [
    { id: "u1", name: "Ada Bello" },
    { id: "u2", name: "Tunde Ade" },
    { id: "u3", name: "Bisi" },
  ];
  it("finds whole names after @, in any case", () => {
    expect(mentionsIn("cc @ada bello and @Tunde Ade.", people)).toEqual(["u1", "u2"]);
  });
  it("needs the @ and a whole name", () => {
    expect(mentionsIn("Ada Bello, @Tunde, @Bisiola, bisi@Bisi", people)).toEqual([]);
  });
});

describe("mentionAtCaret", () => {
  it("finds the name being typed", () => {
    expect(mentionAtCaret("Hello @Ad", 9)).toEqual({ start: 6, query: "Ad" });
    expect(mentionAtCaret("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAtCaret("cc @Ada Be", 10)).toEqual({ start: 3, query: "Ada Be" });
  });
  it("is nothing in an email, after a new line or a space straight after @", () => {
    expect(mentionAtCaret("mail ada@ex", 11)).toBeNull();
    expect(mentionAtCaret("@Ada\nok", 7)).toBeNull();
    expect(mentionAtCaret("@ Ada", 5)).toBeNull();
    expect(mentionAtCaret("no at", 5)).toBeNull();
  });
});

describe("matchPeople", () => {
  const people = [
    { id: "1", name: "Ada Bello" },
    { id: "2", name: "Tunde Adeyemi" },
    { id: "3", name: "Bisi Okafor" },
  ];
  it("matches the start of any word", () => {
    expect(matchPeople(people, "ad").map((p) => p.id)).toEqual(["1", "2"]);
    expect(matchPeople(people, "oka").map((p) => p.id)).toEqual(["3"]);
    expect(matchPeople(people, "").length).toBe(3);
    expect(matchPeople(people, "zz")).toEqual([]);
  });
});
