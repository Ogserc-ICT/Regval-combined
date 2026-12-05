/**
 * Staff messaging, 12b (docs/PLAN.md §11l): discussions on Register entries and
 * own-use notifications, follow and unfollow, @mentions that notify, reference
 * numbers that become links, and a discussion deleted with its record.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { conversationMembers, conversations, messages, notifications } from "../../src/server/db/schema";
import { deleteOwnUse, deleteSubmission } from "../../src/server/services/data-admin";
import {
  adminListConversations,
  adminLoadConversation,
  conversationChanges,
  createGroup,
  discussionSummary,
  editMessage,
  followDiscussion,
  listConversations,
  loadConversation,
  loadDiscussion,
  messagesPulse,
  postInDiscussion,
  resolveReferences,
  sendMessage,
  startDirect,
} from "../../src/server/services/messages";
import { createOwnUse } from "../../src/server/services/ownuse";
import { recordPayment } from "../../src/server/services/payments";
import { createSubmission } from "../../src/server/services/submissions/save";
import { makeActor, resetTables, testDb } from "./helpers";

const db = testDb(10);
afterAll(() => db.$client.end());
beforeEach(() => resetTables(db));

const auditSeq = async () => Number((await db.execute<{ seq: string }>(sql`select seq from audit_chain_head where id = 1`)).rows[0].seq);
const auditCount = async (action: string) =>
  Number((await db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where action = ${action}`)).rows[0].n);
const mentionsOf = (userId: string) => db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, "message:mention")));

let n = 0;
const filing = () => ({
  filingType: "NEW",
  formFiled: "REG-01D",
  registeredName: `Talk Test ${++n} Ltd`,
  dateSubmitted: "2026-11-04",
  timeReceived: "10:00",
  submissionChannel: "By hand",
  principalLga: "Sagamu",
  primaryActivity: "GEN",
  installedCapacityMw: 5,
  licenceStatus: "OGSERC licence/permit",
  licences: [{ licenceNo: `TT/${n}`, expiryDate: "2030-01-01" }],
  operatingOnEffectiveDate: "Y",
});
const ownUse = () => ({ name: `Factory ${++n}`, dateFiled: "2026-11-04", timeReceived: "11:00", submissionChannel: "By hand", lga: "Ifo", units: [{ kw: 300 }] });

async function people() {
  const [ada, tunde, bisi, viewer, admin] = await Promise.all([
    makeActor(db, ["registration"], "Ada Bello"),
    makeActor(db, ["finance"], "Tunde Ade"),
    makeActor(db, ["evaluator"], "Bisi Okafor"),
    makeActor(db, ["viewer"], "Vera Viewer"),
    makeActor(db, ["admin"], "Admin Person"),
  ]);
  return { ada, tunde, bisi, viewer, admin };
}

describe("discussions on records", () => {
  it("anyone who may read the record reads and posts; the first post starts it; posting follows it; no audit row", async () => {
    const { ada, tunde, bisi, viewer } = await people();
    const s = await createSubmission(db, ada, filing());

    const empty = await loadDiscussion(db, bisi, "submission", s.id);
    expect(empty.page).toBeNull();
    expect(empty.subject).toMatchObject({ type: "submission", reference: s.ackNo, href: `/register/${s.id}?tab=discussion` });
    expect(await discussionSummary(db, bisi, "submission", s.id)).toEqual({ count: 0, last: null, following: false, followers: 0 });

    const before = await auditSeq();
    const { conversationId: cid } = await postInDiscussion(db, tunde, "submission", s.id, { body: "Payment for this one came in today." });
    expect(await auditSeq()).toBe(before);

    // Nobody added Bisi or the viewer, yet both read it and may post.
    const page = (await loadDiscussion(db, bisi, "submission", s.id)).page!;
    expect(page.conversation).toMatchObject({ kind: "submission", displayTitle: `${s.ackNo} · Talk Test ${n} Ltd`, readOnly: false, href: `/register/${s.id}?tab=discussion` });
    expect(page.conversation.me).toMatchObject({ member: false });
    expect(page.messages.map((m) => m.body)).toEqual(["Payment for this one came in today."]);
    expect((await loadConversation(db, viewer, cid)).messages).toHaveLength(1);
    expect((await conversationChanges(db, viewer, cid, 0)).messages).toHaveLength(1);
    await sendMessage(db, viewer, cid, { body: "Noted." });

    // One discussion per record, whoever starts it.
    const again = await postInDiscussion(db, bisi, "submission", s.id, { body: "Checks start tomorrow." });
    expect(again.conversationId).toBe(cid);
    expect(await db.select().from(conversations).where(eq(conversations.kind, "submission"))).toHaveLength(1);

    // Posters follow: they see the others' messages as unread, not their own.
    expect((await messagesPulse(db, tunde.id)).unread).toBe(2);
    expect((await messagesPulse(db, bisi.id)).unread).toBe(0);
    expect((await messagesPulse(db, ada.id)).unread).toBe(0);

    const summary = await discussionSummary(db, tunde, "submission", s.id);
    expect(summary).toMatchObject({ count: 3, following: true, followers: 3, last: { senderName: "Bisi Okafor", body: "Checks start tomorrow." } });

    // The followed discussion is in the Messages list and leads to the record.
    const [item] = await listConversations(db, tunde);
    expect(item).toMatchObject({ id: cid, kind: "submission", href: `/register/${s.id}?tab=discussion`, unread: 2 });
    expect(await listConversations(db, ada)).toEqual([]);
  });

  it("follow and unfollow: unread counts and alerts only for followers; reading stays open", async () => {
    const { ada, tunde, bisi } = await people();
    const o = await createOwnUse(db, ada, ownUse());
    await postInDiscussion(db, tunde, "own_use", o.id, { body: "First" });

    await followDiscussion(db, ada, "own_use", o.id, true);
    expect((await messagesPulse(db, ada.id)).unread).toBe(0); // following starts from now
    await postInDiscussion(db, bisi, "own_use", o.id, { body: "Units checked" });
    const pulse = await messagesPulse(db, ada.id);
    expect(pulse.unread).toBe(1);
    expect(pulse.newest).toMatchObject({ title: `Bisi Okafor on ${o.ounNo}`, preview: "Units checked", href: `/own-use/${o.id}?tab=discussion#discussion` });

    await followDiscussion(db, ada, "own_use", o.id, false);
    expect((await messagesPulse(db, ada.id)).unread).toBe(0);
    expect(await listConversations(db, ada)).toEqual([]);
    const page = (await loadDiscussion(db, ada, "own_use", o.id)).page!;
    expect(page.messages).toHaveLength(2);
    expect(page.conversation.me).toMatchObject({ member: true, left: true });

    // Following again picks up from now, not from when she stopped.
    await postInDiscussion(db, bisi, "own_use", o.id, { body: "While Ada was away" });
    await followDiscussion(db, ada, "own_use", o.id, true);
    expect((await messagesPulse(db, ada.id)).unread).toBe(0);

    // Following a record nobody has written about starts an empty discussion.
    const s = await createSubmission(db, ada, filing());
    await followDiscussion(db, tunde, "submission", s.id, true);
    expect(await discussionSummary(db, tunde, "submission", s.id)).toMatchObject({ count: 0, following: true, followers: 1 });
  });

  it("refuses records that do not exist and empty first messages", async () => {
    const { ada } = await people();
    await expect(loadDiscussion(db, ada, "submission", "00000000-0000-4000-8000-000000000000")).rejects.toThrow(/not found/);
    await expect(loadDiscussion(db, ada, "submission", "nope")).rejects.toThrow(/not found/);
    const s = await createSubmission(db, ada, filing());
    await expect(postInDiscussion(db, ada, "submission", s.id, { body: "  " })).rejects.toThrow();
    expect(await db.select().from(conversations)).toEqual([]);
  });

  it("admins read discussions without an audit row (everyone who can read the record can)", async () => {
    const { ada, admin } = await people();
    const s = await createSubmission(db, ada, filing());
    const { conversationId } = await postInDiscussion(db, ada, "submission", s.id, { body: "Hello" });
    // The audit log is shared by every test file (never cleared), so count only what this read adds.
    const before = await auditCount("Conversation read by admin");
    await adminLoadConversation(db, admin, conversationId);
    expect(await auditCount("Conversation read by admin")).toBe(before);
    const rows = await adminListConversations(db, admin, {});
    expect(rows.find((r) => r.id === conversationId)).toMatchObject({ kind: "submission", displayTitle: `${s.ackNo} · Talk Test ${n} Ltd`, people: ["Ada Bello"] });
  });
});

describe("@mentions", () => {
  it("in a discussion: notify through the bell and follow, with the message unread", async () => {
    const { ada, tunde, bisi } = await people();
    const s = await createSubmission(db, ada, filing());
    const { message } = await postInDiscussion(db, ada, "submission", s.id, { body: "@bisi okafor can you start the checks? cc @Ada Bello" });
    expect(message.mentions).toEqual([expect.objectContaining({ name: "Bisi Okafor" })]);

    const [note] = await mentionsOf(bisi.id);
    expect(note).toMatchObject({ title: `Ada Bello mentioned you in the discussion on ${s.ackNo}`, body: "@bisi okafor can you start the checks? cc @Ada Bello", reference: s.ackNo, href: `/register/${s.id}?tab=discussion` });
    expect(await mentionsOf(ada.id)).toEqual([]); // never yourself
    expect(await mentionsOf(tunde.id)).toEqual([]);
    expect((await messagesPulse(db, bisi.id)).unread).toBe(1);
    expect(await discussionSummary(db, bisi, "submission", s.id)).toMatchObject({ following: true, followers: 2 });
  });

  it("an edit notifies only the people newly mentioned", async () => {
    const { ada, tunde, bisi } = await people();
    const s = await createSubmission(db, ada, filing());
    const { message } = await postInDiscussion(db, ada, "submission", s.id, { body: "@Tunde Ade please confirm" });
    const edited = await editMessage(db, ada, message.id, "@Tunde Ade please confirm, and @Bisi Okafor check");
    expect(edited.mentions.map((m) => m.name).sort()).toEqual(["Bisi Okafor", "Tunde Ade"]);
    expect(await mentionsOf(tunde.id)).toHaveLength(1);
    expect(await mentionsOf(bisi.id)).toHaveLength(1);
  });

  it("in groups and direct chats: only people in the conversation, and nobody is added", async () => {
    const { ada, tunde, bisi } = await people();
    const g = await createGroup(db, ada, { title: "Finance desk", memberIds: [tunde.id] });
    await sendMessage(db, ada, g, { body: "@Tunde Ade and @Bisi Okafor: see this" });
    expect(await mentionsOf(tunde.id)).toEqual([expect.objectContaining({ title: "Ada Bello mentioned you in “Finance desk”", href: `/messages/${g}` })]);
    expect(await mentionsOf(bisi.id)).toEqual([]);
    expect(await db.select().from(conversationMembers).where(and(eq(conversationMembers.conversationId, g), eq(conversationMembers.userId, bisi.id)))).toEqual([]);

    const d = await startDirect(db, bisi, tunde.id);
    await sendMessage(db, bisi, d, { body: "@Tunde Ade ping" });
    expect((await mentionsOf(tunde.id)).map((x) => x.title)).toContain("Bisi Okafor mentioned you in a message");
  });
});

describe("reference numbers become links", () => {
  it("only numbers that exist, whatever their case, each to its record", async () => {
    const { ada, tunde } = await people();
    const s = await createSubmission(db, ada, filing());
    const o = await createOwnUse(db, ada, ownUse());
    const pay = await recordPayment(db, ada, { dateReceived: "2026-11-04", reference: s.ackNo, amount: 1000 });
    const opay = await recordPayment(db, ada, { dateReceived: "2026-11-04", reference: o.ounNo, amount: 500 });

    const links = await resolveReferences(db, [s.ackNo.toLowerCase(), pay, o.ounNo, o.ackNo, opay, "OGSERC/DEF/2026/09999"]);
    expect(links).toEqual({
      [s.ackNo]: `/register/${s.id}`,
      [pay]: `/register/${s.id}?tab=payments`,
      [o.ounNo]: `/own-use/${o.id}`,
      [o.ackNo]: `/own-use/${o.id}`,
      [opay]: `/own-use/${o.id}`,
    });

    const d = await startDirect(db, ada, tunde.id);
    const m = await sendMessage(db, ada, d, { body: `Is ${pay} for ${s.ackNo.toLowerCase()}? Not OGSERC/PAY/2026/09999.` });
    expect(m.links).toEqual({ [pay]: `/register/${s.id}?tab=payments`, [s.ackNo]: `/register/${s.id}` });
    const page = await loadConversation(db, tunde, d);
    expect(page.messages[0].links).toEqual(m.links);
  });
});

describe("a discussion goes with its record", () => {
  it("deleting a Register entry or own-use notification deletes its discussion and the mentions pointing at it", async () => {
    const { ada, tunde, bisi, admin } = await people();
    const s = await createSubmission(db, ada, filing());
    const o = await createOwnUse(db, ada, ownUse());
    const keep = await startDirect(db, ada, tunde.id);
    await sendMessage(db, ada, keep, { body: "Unrelated" });
    const sd = await postInDiscussion(db, ada, "submission", s.id, { body: "@Bisi Okafor look" });
    const { message } = await postInDiscussion(db, ada, "own_use", o.id, { body: "On the factory" });
    await editMessage(db, ada, message.id, "On the factory, edited");
    expect(await mentionsOf(bisi.id)).toHaveLength(1);

    await deleteSubmission(db, admin, s.id, s.ackNo);
    expect(await db.select().from(conversations).where(eq(conversations.id, sd.conversationId))).toEqual([]);
    expect(await mentionsOf(bisi.id)).toEqual([]);

    await deleteOwnUse(db, admin, o.id, o.ackNo);
    const left = await db.select().from(conversations);
    expect(left.map((c) => c.id)).toEqual([keep]);
    expect((await db.select().from(messages)).map((m) => m.body)).toEqual(["Unrelated"]);
  });
});
