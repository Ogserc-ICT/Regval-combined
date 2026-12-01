/**
 * Staff messaging, 12a (docs/PLAN.md §11l): who may read and post, the edit
 * window, deletion that keeps the text, unread counts, one direct chat per
 * pair, groups, admin reading (audited once a day), and no audit row per message.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { messageEdits, messages, users } from "../../src/server/db/schema";
import {
  addGroupMembers,
  adminListConversations,
  adminLoadConversation,
  cleanBody,
  conversationChanges,
  createGroup,
  deleteMessage,
  editMessage,
  leaveGroup,
  listConversations,
  loadConversation,
  markConversationRead,
  messagesPulse,
  removeGroupMember,
  renameGroup,
  sendMessage,
  setConversationMuted,
  staffDirectory,
  startDirect,
} from "../../src/server/services/messages";
import { dbErrorMessage, makeActor, resetTables, testDb } from "./helpers";

const db = testDb(10);
afterAll(() => db.$client.end());
beforeEach(() => resetTables(db));

const auditSeq = async () => Number((await db.execute<{ seq: string }>(sql`select seq from audit_chain_head where id = 1`)).rows[0].seq);
const auditCount = async (action: string) =>
  Number((await db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where action = ${action}`)).rows[0].n);
const reasons = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const err = e as { reasons?: string[]; fieldErrors?: Record<string, string[]> };
    return [...(err.reasons ?? []), ...Object.values(err.fieldErrors ?? {}).flat()].join(" | ");
  }
  throw new Error("expected a refusal");
};

describe("text", () => {
  it("trims, unifies line endings, refuses empty and too long", () => {
    expect(cleanBody("  hello  \r\nthere \n\n")).toBe("  hello\nthere");
    expect(() => cleanBody("   \n ")).toThrow();
    expect(() => cleanBody("x".repeat(4001))).toThrow();
    expect(cleanBody("x".repeat(4000))).toHaveLength(4000);
  });
});

describe("direct chats", () => {
  it("one per pair, either way round; only its two people read it; no audit row per message", async () => {
    const [ada, tunde, bisi] = await Promise.all([makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde"), makeActor(db, ["evaluator"], "Bisi")]);
    const id = await startDirect(db, ada, tunde.id);
    expect(await startDirect(db, tunde, ada.id)).toBe(id);
    expect(await reasons(startDirect(db, ada, ada.id))).toMatch(/other than yourself/);

    const before = await auditSeq();
    const m1 = await sendMessage(db, ada, id, { body: "Is PAY/2026/0004 confirmed?" });
    await sendMessage(db, ada, id, { body: "Second one" });
    expect(await auditSeq()).toBe(before);

    expect(await reasons(loadConversation(db, bisi, id))).toMatch(/not found/);
    expect(await reasons(sendMessage(db, bisi, id, { body: "hi" }))).toMatch(/not found/);
    expect(await reasons(conversationChanges(db, bisi, id, 0))).toMatch(/not found/);

    const page = await loadConversation(db, tunde, id);
    expect(page.conversation.displayTitle).toBe("Ada");
    expect(page.messages.map((m) => m.body)).toEqual(["Is PAY/2026/0004 confirmed?", "Second one"]);

    // Unread for Tunde, not for Ada (her own).
    expect((await messagesPulse(db, tunde.id)).unread).toBe(2);
    expect((await messagesPulse(db, ada.id)).unread).toBe(0);
    const pulse = await messagesPulse(db, tunde.id);
    expect(pulse.newest).toMatchObject({ conversationId: id, senderName: "Ada", title: "Ada", preview: "Second one" });

    await markConversationRead(db, tunde, id, m1.id);
    expect((await messagesPulse(db, tunde.id)).unread).toBe(1);
    await markConversationRead(db, tunde, id, 1);
    expect((await messagesPulse(db, tunde.id)).unread).toBe(1); // never moves back
    await markConversationRead(db, tunde, id, Number.MAX_SAFE_INTEGER);
    expect((await messagesPulse(db, tunde.id)).unread).toBe(0);

    const [summary] = await listConversations(db, ada);
    expect(summary).toMatchObject({ id, displayTitle: "Tunde", unread: 0, last: { body: "Second one", mine: true } });
  });

  it("muting stops the alert but the message still counts as unread", async () => {
    const [a, b] = await Promise.all([makeActor(db, ["registration"]), makeActor(db, ["finance"])]);
    const id = await startDirect(db, a, b.id);
    await setConversationMuted(db, b, id, true);
    await sendMessage(db, a, id, { body: "hello" });
    expect(await messagesPulse(db, b.id)).toEqual({ unread: 1, newest: null });
  });

  it("an inactive person cannot be messaged", async () => {
    const [a, b] = await Promise.all([makeActor(db, ["registration"]), makeActor(db, ["finance"], "Gone")]);
    const id = await startDirect(db, a, b.id);
    await db.update(users).set({ active: false }).where(eq(users.id, b.id));
    expect(await reasons(sendMessage(db, a, id, { body: "hi" }))).toMatch(/Gone's account is not active/);
    expect(await reasons(startDirect(db, a, b.id))).toMatch(/not active/);
    expect((await staffDirectory(db, a)).map((s) => s.id)).not.toContain(b.id);
    expect((await loadConversation(db, a, id)).conversation.readOnly).toBe(true);
  });
});

describe("edit and delete", () => {
  it("only the sender edits, within 10 minutes, keeping the earlier text; changes reach the poll", async () => {
    const [a, b] = await Promise.all([makeActor(db, ["registration"]), makeActor(db, ["finance"])]);
    const id = await startDirect(db, a, b.id);
    const m = await sendMessage(db, a, id, { body: "Meet at 10" });
    const { rev } = await conversationChanges(db, b, id, 0);

    expect(await reasons(editMessage(db, b, m.id, "hacked"))).toMatch(/Only the person who sent/);
    const late = new Date(Date.parse(m.createdAt) + 11 * 60_000);
    expect(await reasons(editMessage(db, a, m.id, "Meet at 11", late))).toMatch(/within 10 minutes/);

    const edited = await editMessage(db, a, m.id, "Meet at 11");
    expect(edited).toMatchObject({ body: "Meet at 11" });
    expect(edited.editedAt).not.toBeNull();
    expect((await db.select().from(messageEdits)).map((e) => e.previousBody)).toEqual(["Meet at 10"]);

    const changes = await conversationChanges(db, b, id, rev);
    expect(changes.messages.map((x) => x.body)).toEqual(["Meet at 11"]);
    expect((await conversationChanges(db, b, id, changes.rev)).messages).toEqual([]);
  });

  it("deleting hides the message for everyone, keeps its text, and cannot be undone", async () => {
    const [a, b, admin] = await Promise.all([makeActor(db, ["registration"]), makeActor(db, ["finance"]), makeActor(db, ["admin"])]);
    const id = await startDirect(db, a, b.id);
    const m1 = await sendMessage(db, a, id, { body: "wrong file" });
    const m2 = await sendMessage(db, b, id, { body: "rude" });

    expect(await reasons(deleteMessage(db, b, m1.id))).toMatch(/Only the person who sent a message, or an admin/);
    await deleteMessage(db, a, m1.id);
    expect(await reasons(deleteMessage(db, a, m1.id))).toMatch(/already deleted/);
    expect(await reasons(deleteMessage(db, admin, m2.id))).toMatch(/reason/);
    const seq = await auditSeq();
    await deleteMessage(db, admin, m2.id, "Not appropriate");
    expect(await auditSeq()).toBe(seq + 1);

    const seen = (await loadConversation(db, b, id)).messages;
    expect(seen.map((x) => [x.body, x.deleted])).toEqual([
      [null, true],
      [null, true],
    ]);
    expect(seen[1].deletedReason).toBeUndefined();
    const stored = await db.select({ body: messages.body }).from(messages).where(eq(messages.conversationId, id));
    expect(stored.map((x) => x.body).sort()).toEqual(["rude", "wrong file"]);

    expect(await dbErrorMessage(db.update(messages).set({ deletedAt: null }).where(eq(messages.id, m1.id)))).toMatch(/locked/);
    expect(await dbErrorMessage(db.delete(messages).where(eq(messages.id, m1.id)))).toMatch(/cannot be deleted/);

    // The admin sees what was deleted, and why.
    const adminView = (await adminLoadConversation(db, admin, id)).messages;
    expect(adminView.map((x) => x.deletedBody)).toEqual(["wrong file", "rude"]);
    expect(adminView[1].deletedReason).toBe("Not appropriate");
  });

  it("replies stay inside their conversation", async () => {
    const [a, b, c] = await Promise.all([makeActor(db, ["registration"]), makeActor(db, ["finance"]), makeActor(db, ["viewer"])]);
    const ab = await startDirect(db, a, b.id);
    const ac = await startDirect(db, a, c.id);
    const m = await sendMessage(db, a, ab, { body: "Question" });
    const r = await sendMessage(db, b, ab, { body: "Answer", replyToId: m.id });
    expect(r.replyTo).toMatchObject({ id: m.id, body: "Question" });
    expect(await reasons(sendMessage(db, a, ac, { body: "x", replyToId: m.id }))).toMatch(/not in this conversation/);
  });
});

describe("groups", () => {
  it("2 to 30 people; the creator or an admin manages it; someone who leaves keeps the history up to then", async () => {
    const [ada, tunde, bisi, kemi, admin] = await Promise.all([
      makeActor(db, ["registration"], "Ada"),
      makeActor(db, ["finance"], "Tunde"),
      makeActor(db, ["evaluator"], "Bisi"),
      makeActor(db, ["supervisor"], "Kemi"),
      makeActor(db, ["admin"], "Admin"),
    ]);
    expect(await reasons(createGroup(db, ada, { memberIds: [] }))).toMatch(/at least one other/);
    const id = await createGroup(db, ada, { title: "Finance gate", memberIds: [tunde.id, bisi.id] });

    const page = await loadConversation(db, tunde, id);
    expect(page.conversation).toMatchObject({ displayTitle: "Finance gate", canManage: false });
    expect(page.messages[0]).toMatchObject({ kind: "system", body: "Ada started the group “Finance gate” with Tunde and Bisi." });
    expect((await loadConversation(db, ada, id)).conversation.canManage).toBe(true);

    expect(await reasons(renameGroup(db, tunde, id, "Mine"))).toMatch(/Only the person who started the group/);
    await renameGroup(db, ada, id, "Finance");
    await sendMessage(db, tunde, id, { body: "before Bisi leaves" });
    await leaveGroup(db, bisi, id);
    await sendMessage(db, tunde, id, { body: "after Bisi left" });

    const bisiView = await loadConversation(db, bisi, id);
    expect(bisiView.conversation.readOnly).toBe(true);
    expect(bisiView.messages.map((m) => m.body)).toContain("before Bisi leaves");
    expect(bisiView.messages.map((m) => m.body)).not.toContain("after Bisi left");
    expect(await reasons(sendMessage(db, bisi, id, { body: "still here?" }))).toMatch(/no longer in this group/);
    expect((await messagesPulse(db, bisi.id)).unread).toBe(0);

    // Re-added: back in.
    await addGroupMembers(db, ada, id, [bisi.id, kemi.id]);
    expect((await loadConversation(db, bisi, id)).conversation.readOnly).toBe(false);
    expect(await reasons(addGroupMembers(db, ada, id, [kemi.id]))).toMatch(/not already in the group/);

    // An admin outside the group may change it; that is audited.
    const seq = await auditSeq();
    await removeGroupMember(db, admin, id, kemi.id);
    expect(await auditSeq()).toBe(seq + 1);
    expect(await auditCount("Group changed by admin")).toBeGreaterThan(0);
    // The creator's own changes are not.
    const seq2 = await auditSeq();
    await removeGroupMember(db, ada, id, tunde.id);
    expect(await auditSeq()).toBe(seq2);
  });

  it("refuses more than 30 people", async () => {
    const a = await makeActor(db, ["registration"]);
    const others = await Promise.all(Array.from({ length: 30 }, () => makeActor(db, ["viewer"])));
    expect(await reasons(createGroup(db, a, { memberIds: others.map((o) => o.id) }))).toMatch(/at most 30/);
  });
});

describe("Admin › Messages", () => {
  it("only admins; reading a conversation they are not in is audited once a day; filters work", async () => {
    const [a, b, admin, viewer] = await Promise.all([
      makeActor(db, ["registration"], "Ada"),
      makeActor(db, ["finance"], "Tunde"),
      makeActor(db, ["admin"]),
      makeActor(db, ["viewer"]),
    ]);
    const id = await startDirect(db, a, b.id);
    await sendMessage(db, a, id, { body: "The CAC number is RC123456" });
    const g = await createGroup(db, b, { memberIds: [admin.id] });
    await sendMessage(db, b, g, { body: "Nothing here" });

    expect(await reasons(adminListConversations(db, viewer))).toMatch(/Only Admin/);
    expect(await reasons(adminLoadConversation(db, viewer, id))).toMatch(/Only Admin/);

    expect((await adminListConversations(db, admin)).length).toBe(2);
    expect((await adminListConversations(db, admin, { q: "rc123" })).map((r) => r.id)).toEqual([id]);
    expect((await adminListConversations(db, admin, { person: a.id })).map((r) => r.id)).toEqual([id]);
    expect((await adminListConversations(db, admin, { from: "2000-01-01", to: "2000-01-02" })).length).toBe(0);
    expect((await adminListConversations(db, admin, { q: "50%_" })).length).toBe(0);

    const before = await auditCount("Conversation read by admin");
    await adminLoadConversation(db, admin, id);
    await adminLoadConversation(db, admin, id);
    expect(await auditCount("Conversation read by admin")).toBe(before + 1);
    // A conversation the admin is in is not audited.
    await adminLoadConversation(db, admin, g);
    expect(await auditCount("Conversation read by admin")).toBe(before + 1);

    // The admin cannot post into a conversation they are not in.
    expect(await reasons(sendMessage(db, admin, id, { body: "hello" }))).toMatch(/not found/);
  });
});
