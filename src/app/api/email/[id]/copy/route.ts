/**
 * The exact PDF that went with an email (Phase 13b), from the private Blob store:
 * /api/email/{email id}/copy. Staff who may print the document may open the copy sent.
 */
import { eq } from "drizzle-orm";
import { can } from "@/server/auth/actor";
import { emailCopyStore } from "@/server/blob";
import { db } from "@/server/db/client";
import { emailMessages } from "@/server/db/schema";
import { pdfActor, pdfResponse } from "@/server/pdf/respond";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found.", { status: 404 });
  const actor = await pdfActor("registers:read");
  if (actor instanceof Response) return actor;
  const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, id));
  if (!row?.attachmentPath) return new Response("Not found.", { status: 404 });
  if (!can(actor, row.kind === "receipt" ? "payment:receipt" : "reports:print")) return new Response("You do not have permission to open this.", { status: 403 });
  const bytes = await emailCopyStore.read(row.attachmentPath);
  if (!bytes) return new Response("The copy kept for this email cannot be read.", { status: 404 });
  return pdfResponse(bytes, row.attachmentName ?? "document.pdf", false);
}
