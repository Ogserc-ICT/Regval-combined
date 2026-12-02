/**
 * Staff messaging, 12c (docs/PLAN.md §11l): files sent with messages. Upload
 * permission, the checks when a message is sent (every reason, files removed on
 * failure), who may open a file, and clearing that erases the stored files.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FileStore } from "../../src/server/blob";
import { messageFiles, messages } from "../../src/server/db/schema";
import { ServiceError } from "../../src/server/errors";
import { clearData, deleteSubmission } from "../../src/server/services/data-admin";
import {
  adminLoadConversation,
  authorizeMessageUpload,
  createGroup,
  deleteMessage,
  leaveGroup,
  listConversations,
  loadConversation,
  messagesPulse,
  openDiscussion,
  openMessageFile,
  postInDiscussion,
  sendMessage,
  startDirect,
} from "../../src/server/services/messages";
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

function fakeStore() {
  const files = new Map<string, { size: number; contentType: string }>();
  const removed: string[] = [];
  const store: FileStore = {
    stat: async (p) => files.get(p) ?? null,
    open: async (p) => {
      const f = files.get(p);
      return f ? { stream: new ReadableStream(), ...f } : null;
    },
    remove: async (ps) => {
      for (const p of ps) {
        files.delete(p);
        removed.push(p);
      }
    },
  };
  return { files, removed, store };
}

const PDF = { size: 120_000, contentType: "application/pdf" };
const PNG = { size: 80_000, contentType: "image/png" };

describe("files sent with messages", () => {
  it("upload permission: only people who may post, only into the conversation's folder", async () => {
    const [ada, tunde, bisi] = await Promise.all([makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde"), makeActor(db, ["evaluator"], "Bisi")]);
    const d = await startDirect(db, ada, tunde.id);
    const limits = await authorizeMessageUpload(db, ada, d, `messages/${d}/scan.pdf`);
    expect(limits).toMatchObject({ allowedContentTypes: ["application/pdf", "image/jpeg", "image/png"], maximumSizeInBytes: 25 * 1024 * 1024 });
    expect((await failure(authorizeMessageUpload(db, bisi, d, `messages/${d}/scan.pdf`))).kind).toBe("not_found");
    expect((await failure(authorizeMessageUpload(db, ada, d, `messages/other/scan.pdf`))).kind).toBe("blocked");
    expect((await failure(authorizeMessageUpload(db, ada, d, `submissions/${d}/scan.pdf`))).kind).toBe("blocked");

    // A group someone has left: no more uploads.
    const g = await createGroup(db, ada, { memberIds: [tunde.id, bisi.id] });
    await leaveGroup(db, bisi, g);
    expect((await failure(authorizeMessageUpload(db, bisi, g, `messages/${g}/x.pdf`))).kind).toBe("blocked");
  });

  it("a message can be files alone; each is checked again and recorded in order; the list says so", async () => {
    const [ada, tunde] = await Promise.all([makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde")]);
    const { files, store } = fakeStore();
    const d = await startDirect(db, ada, tunde.id);
    files.set(`messages/${d}/receipt-a1.png`, PNG);
    files.set(`messages/${d}/letter-b2.pdf`, PDF);

    const m = await sendMessage(
      db,
      ada,
      d,
      { body: "", attachments: [{ pathname: `messages/${d}/receipt-a1.png`, fileName: "receipt.png" }, { pathname: `messages/${d}/letter-b2.pdf`, fileName: "letter.pdf" }] },
      store,
    );
    expect(m.body).toBe("");
    expect(m.files.map((f) => [f.name, f.contentType, f.size])).toEqual([
      ["receipt.png", "image/png", 80_000],
      ["letter.pdf", "application/pdf", 120_000],
    ]);
    expect((await loadConversation(db, tunde, d)).messages[0].files).toHaveLength(2);
    expect((await listConversations(db, tunde))[0].last?.body).toBe("Sent a file");
    expect((await messagesPulse(db, tunde.id)).newest?.preview).toBe("Sent a file");

    // Text is still needed when there are no files.
    expect((await failure(sendMessage(db, ada, d, { body: " ", attachments: [] }, store))).fieldErrors.body).toBeDefined();
    // The same file cannot be sent twice.
    files.set(`messages/${d}/receipt-a1.png`, PNG);
    expect(await dbErrorMessage(sendMessage(db, ada, d, { body: "again", attachments: [{ pathname: `messages/${d}/receipt-a1.png`, fileName: "receipt.png" }] }, store))).toMatch(/unique/);
  });

  it("refuses with every reason and removes what was uploaded: wrong type, too big, unfinished, too many, wrong folder", async () => {
    const [ada, tunde] = await Promise.all([makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde")]);
    const { files, removed, store } = fakeStore();
    const d = await startDirect(db, ada, tunde.id);
    files.set(`messages/${d}/a.docx`, { size: 10, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    files.set(`messages/${d}/big.pdf`, { size: 26 * 1024 * 1024, contentType: "application/pdf" });
    const e = await failure(
      sendMessage(
        db,
        ada,
        d,
        {
          body: "see attached",
          attachments: [
            { pathname: `messages/${d}/a.docx`, fileName: "a.docx" },
            { pathname: `messages/${d}/big.pdf`, fileName: "big.pdf" },
            { pathname: `messages/${d}/gone.pdf`, fileName: "gone.pdf" },
          ],
        },
        store,
      ),
    );
    expect(e.reasons).toEqual(["The upload of gone.pdf did not finish. Try again.", "a.docx is not a PDF, JPEG or PNG file.", "big.pdf is 26.0 MB; the limit is 25.0 MB."]);
    expect(removed.sort()).toEqual([`messages/${d}/a.docx`, `messages/${d}/big.pdf`, `messages/${d}/gone.pdf`]);
    expect(await db.select().from(messages)).toEqual([]);

    const six = Array.from({ length: 6 }, (_, i) => ({ pathname: `messages/${d}/f${i}.pdf`, fileName: `f${i}.pdf` }));
    expect((await failure(sendMessage(db, ada, d, { body: "x", attachments: six }, store))).fieldErrors.attachments?.[0]).toMatch(/at most 5 files/);

    files.set(`messages/other/x.pdf`, PDF);
    expect((await failure(sendMessage(db, ada, d, { body: "x", attachments: [{ pathname: "messages/other/x.pdf", fileName: "x.pdf" }] }, store))).kind).toBe("blocked");
    expect(files.has("messages/other/x.pdf")).toBe(true); // not ours to delete
  });

  it("who may open a file: the people in it (not after leaving, not once deleted) and admins", async () => {
    const [ada, tunde, bisi, admin] = await Promise.all([makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde"), makeActor(db, ["evaluator"], "Bisi"), makeActor(db, ["admin"], "Admin")]);
    const { files, store } = fakeStore();
    const g = await createGroup(db, ada, { memberIds: [tunde.id, bisi.id] });
    files.set(`messages/${g}/one.pdf`, PDF);
    const m1 = await sendMessage(db, ada, g, { body: "first", attachments: [{ pathname: `messages/${g}/one.pdf`, fileName: "one.pdf" }] }, store);
    const f1 = m1.files[0].id;
    expect((await openMessageFile(db, tunde, f1, store))?.file.fileName).toBe("one.pdf");

    await leaveGroup(db, bisi, g);
    files.set(`messages/${g}/two.pdf`, PDF);
    const m2 = await sendMessage(db, ada, g, { body: "second", attachments: [{ pathname: `messages/${g}/two.pdf`, fileName: "two.pdf" }] }, store);
    expect(await openMessageFile(db, bisi, f1, store)).not.toBeNull(); // sent while she was in it
    expect(await openMessageFile(db, bisi, m2.files[0].id, store)).toBeNull();

    const outsider = await makeActor(db, ["viewer"], "Vera");
    expect(await openMessageFile(db, outsider, f1, store)).toBeNull();
    expect(await openMessageFile(db, tunde, "not-a-uuid", store)).toBeNull();

    // Deleting hides the files from everyone but admins; the stored file stays.
    await deleteMessage(db, ada, m1.id);
    expect(await openMessageFile(db, tunde, f1, store)).toBeNull();
    expect((await loadConversation(db, tunde, g)).messages.find((m) => m.id === m1.id)?.files).toEqual([]);
    expect(await openMessageFile(db, admin, f1, store)).not.toBeNull();
    expect((await adminLoadConversation(db, admin, g)).messages.find((m) => m.id === m1.id)?.files).toHaveLength(1);
    expect(files.has(`messages/${g}/one.pdf`)).toBe(true);
  });

  it("a record's discussion: files before the first message, opened by anyone who may read the record", async () => {
    const [ada, tunde] = await Promise.all([makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde")]);
    const { files, store } = fakeStore();
    const s = await createSubmission(db, ada, {
      filingType: "NEW",
      formFiled: "REG-01D",
      registeredName: "Files Ltd",
      dateSubmitted: "2026-11-04",
      timeReceived: "10:00",
      submissionChannel: "By hand",
      principalLga: "Sagamu",
      primaryActivity: "GEN",
      installedCapacityMw: 5,
      licenceStatus: "OGSERC licence/permit",
      licences: [{ licenceNo: "F/1", expiryDate: "2030-01-01" }],
      operatingOnEffectiveDate: "Y",
    });
    const cid = await openDiscussion(db, ada, "submission", s.id);
    expect(await openDiscussion(db, tunde, "submission", s.id)).toBe(cid);
    await authorizeMessageUpload(db, tunde, cid, `messages/${cid}/bank.pdf`);
    files.set(`messages/${cid}/bank.pdf`, PDF);
    const { message } = await postInDiscussion(db, tunde, "submission", s.id, { body: "", attachments: [{ pathname: `messages/${cid}/bank.pdf`, fileName: "bank.pdf" }] }, store);
    expect(message.files).toHaveLength(1);
    // Ada never followed, but may read the record, so may open the file.
    expect((await openMessageFile(db, ada, message.files[0].id, store))?.file.fileName).toBe("bank.pdf");
    const stored = await db.select().from(messageFiles).where(eq(messageFiles.conversationId, cid));
    expect(stored).toHaveLength(1);
  });
});

describe("clearing erases the stored files", () => {
  it("Messages in Admin › Data management, and deleting a record with its discussion", async () => {
    const [admin, ada, tunde] = await Promise.all([makeActor(db, ["admin"], "Admin"), makeActor(db, ["registration"], "Ada"), makeActor(db, ["finance"], "Tunde")]);
    const { files, removed, store } = fakeStore();
    const s = await createSubmission(db, ada, {
      filingType: "NEW",
      formFiled: "REG-01D",
      registeredName: "Gone Ltd",
      dateSubmitted: "2026-11-04",
      timeReceived: "10:00",
      submissionChannel: "By hand",
      principalLga: "Sagamu",
      primaryActivity: "GEN",
      installedCapacityMw: 5,
      licenceStatus: "OGSERC licence/permit",
      licences: [{ licenceNo: "G/1", expiryDate: "2030-01-01" }],
      operatingOnEffectiveDate: "Y",
    });
    const cid = await openDiscussion(db, ada, "submission", s.id);
    files.set(`messages/${cid}/on-record.pdf`, PDF);
    await postInDiscussion(db, ada, "submission", s.id, { body: "x", attachments: [{ pathname: `messages/${cid}/on-record.pdf`, fileName: "on-record.pdf" }] }, store);
    await deleteSubmission(db, admin, s.id, s.ackNo, store);
    expect(removed).toEqual([`messages/${cid}/on-record.pdf`]);
    expect(await db.select().from(messageFiles)).toEqual([]);

    const d = await startDirect(db, ada, tunde.id);
    files.set(`messages/${d}/chat.png`, PNG);
    await sendMessage(db, ada, d, { body: "", attachments: [{ pathname: `messages/${d}/chat.png`, fileName: "chat.png" }] }, store);
    await clearData(db, admin, ["messages"], "correct horse battery", store);
    expect(removed).toContain(`messages/${d}/chat.png`);
    expect(await db.select().from(messageFiles)).toEqual([]);
  });
});
