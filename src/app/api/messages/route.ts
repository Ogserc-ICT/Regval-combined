/** The signed-in person's conversations, for the Messages list (docs/PLAN.md §11l). */
import { getCurrentActor } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { ServiceError } from "@/server/errors";
import { listConversations } from "@/server/services/messages";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const actor = await getCurrentActor();
  if (!actor) return Response.json({ signedIn: false }, { status: 401, headers: NO_STORE });
  try {
    return Response.json({ items: await listConversations(db, actor) }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof ServiceError) return Response.json({ reasons: e.reasons }, { status: e.status, headers: NO_STORE });
    throw e;
  }
}
