/**
 * One conversation, for its members, or a record's discussion for anyone who may read the record (docs/PLAN.md §11l). `?since={rev}`: what changed since then
 * (new, edited and deleted messages, and its people), polled every 2 s while it is open.
 * `?before={message id}`: the page of older messages. Neither counts as activity for idle sign-out.
 */
import { getCurrentActor } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { ServiceError } from "@/server/errors";
import { conversationChanges, loadConversation } from "@/server/services/messages";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const actor = await getCurrentActor();
  if (!actor) return Response.json({ signedIn: false }, { status: 401, headers: NO_STORE });
  const qs = new URL(req.url).searchParams;
  try {
    const before = Number(qs.get("before"));
    if (qs.has("before") && Number.isSafeInteger(before) && before > 0) {
      return Response.json(await loadConversation(db, actor, id, { before }), { headers: NO_STORE });
    }
    return Response.json(await conversationChanges(db, actor, id, Number(qs.get("since") ?? 0)), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof ServiceError) return Response.json({ reasons: e.reasons }, { status: e.status, headers: NO_STORE });
    throw e;
  }
}
