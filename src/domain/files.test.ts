import { describe, expect, it } from "vitest";
import { inMessageFolder, messageFileProblems, messageFileType, messageUploadPathname, uploadPathname, MESSAGE_FILE_MAX_BYTES } from "./files";

const cid = "0b6f2f8e-1c1a-4b55-9d64-1a2b3c4d5e6f";

describe("message files (12c)", () => {
  it("go under the conversation's folder, with a tidy name", () => {
    const p = messageUploadPathname(cid, "Scan of PAY receipt (1).PDF", "ab12-cd34");
    expect(p).toBe(`messages/${cid}/Scan-of-PAY-receipt-1-ab12cd34.pdf`);
    expect(inMessageFolder(cid, p)).toBe(true);
    expect(inMessageFolder(cid, `messages/${cid}/sub/x.pdf`)).toBe(false);
    expect(inMessageFolder(cid, `messages/${cid}/../other/x.pdf`)).toBe(false);
    expect(inMessageFolder(cid, `submissions/${cid}/x.pdf`)).toBe(false);
    // The submission path is unchanged.
    expect(uploadPathname(cid, "a.pdf", "x1")).toBe(`submissions/${cid}/a-x1.pdf`);
  });

  it("are PDF, JPEG or PNG only (TIFF is for the Documents tab)", () => {
    expect(messageFileType("a.pdf", "")).toBe("application/pdf");
    expect(messageFileType("photo.JPG", "")).toBe("image/jpeg");
    expect(messageFileType("x", "image/png")).toBe("image/png");
    expect(messageFileType("scan.tif", "image/tiff")).toBeNull();
    expect(messageFileType("notes.docx", "application/vnd.openxmlformats")).toBeNull();
  });

  it("gives every reason at once: count, type, size, empty", () => {
    const ok = { name: "a.pdf", type: "application/pdf", size: 10 };
    expect(messageFileProblems([ok])).toEqual([]);
    expect(messageFileProblems(Array(6).fill(ok))).toEqual(["A message can carry at most 5 files (6 chosen)."]);
    expect(
      messageFileProblems([
        { name: "b.docx", type: null, size: 1 },
        { name: "big.png", type: "image/png", size: MESSAGE_FILE_MAX_BYTES + 1 },
        { name: "empty.pdf", type: "application/pdf", size: 0 },
      ]),
    ).toEqual(["b.docx is not a PDF, JPEG or PNG file.", "big.png is 25.0 MB; the limit is 25.0 MB.", "empty.pdf is empty."]);
  });
});
