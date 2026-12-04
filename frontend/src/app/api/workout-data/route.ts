import { withTransaction } from "@/server/db";
import { handle, optionalIntQuery } from "@/server/http";
import { getWorkoutData } from "@/server/workoutData";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handle(async () => {
    const url = new URL(request.url);
    const sessionId = optionalIntQuery(url, "session_id");
    const sessionNumber = optionalIntQuery(url, "session_number");
    return withTransaction((db) => getWorkoutData(db, sessionId, sessionNumber));
  });
}
