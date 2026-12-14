import { withTransaction } from "@/server/db";
import { HttpError, handle, intParam, optionalIntQuery } from "@/server/http";
import { getDefaultWorkoutId, getSessionByNumber, sessionResponse } from "@/server/services";

export const dynamic = "force-dynamic";

/** GET /api/sessions/{session_number} */
export function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const sessionNumber = intParam("session_number", (await params).id);
    const workoutParam = optionalIntQuery(new URL(request.url), "workout_id");
    return withTransaction(async (db) => {
      const workoutId = workoutParam ?? (await getDefaultWorkoutId(db));
      const sess = await getSessionByNumber(db, workoutId, sessionNumber);
      if (!sess) throw new HttpError(404, `Session ${sessionNumber} not found`);
      return sessionResponse(sess);
    });
  });
}
