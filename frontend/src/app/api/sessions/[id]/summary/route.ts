import { withTransaction } from "@/server/db";
import { handle, intParam } from "@/server/http";
import { buildSessionFacts, generateSummary, SUMMARY_MODEL } from "@/server/summary";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/sessions/{session_id}/summary: an AI recap of a finished session. */
export function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const sessionId = intParam("session_id", (await params).id);
    // Release the database connection before the slow model call.
    const facts = await withTransaction((db) => buildSessionFacts(db, sessionId));
    const summary = await generateSummary(facts);
    return { session_id: sessionId, model: SUMMARY_MODEL, summary };
  });
}
