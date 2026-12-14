import { withTransaction } from "@/server/db";
import { handle, intParam } from "@/server/http";
import { completeSession, sessionResponse } from "@/server/services";

export const dynamic = "force-dynamic";

/** POST /api/sessions/{session_id}/complete */
export function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const sessionId = intParam("session_id", (await params).id);
    return withTransaction(async (db) => sessionResponse(await completeSession(db, sessionId)));
  });
}
