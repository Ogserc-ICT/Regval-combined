/**
 * Opens a file sent with a message (docs/PLAN.md §11l, 12c): /api/message-files/{file id},
 * ?download=1 saves it instead. Only someone who may read the conversation (and saw the
 * message) or an admin may open it; it is streamed from the private Blob store and never
 * given a public URL.
 */
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/auth/actor";
import { db } from "@/server/db/client";
import { openMessageFile } from "@/server/services/messages";

export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const actor = await getCurrentActor();
  if (!actor) return new Response("Sign in to continue.", { status: 401 });
  if (!can(actor, "messages:use")) return new Response("You do not have permission to open this file.", { status: 403 });
  const found = await openMessageFile(db, actor, id);
  if (!found) return new Response("File not found. It may have been deleted.", { status: 404 });
  const download = new URL(req.url).searchParams.get("download") === "1";
  const name = found.file.fileName.replace(/["\\\r\n]/g, "_");
  const ascii = name.replace(/[^\x20-\x7e]/g, "_");
  return new Response(found.stream, {
    headers: {
      "Content-Type": found.file.contentType,
      "Content-Length": String(found.size),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
