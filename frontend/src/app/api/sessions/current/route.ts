import { withTransaction } from "@/server/db";
import { handle, optionalIntQuery } from "@/server/http";
import { getCurrentSession, getDefaultWorkoutId, sessionResponse } from "@/server/services";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handle(async () => {
    const workoutParam = optionalIntQuery(new URL(request.url), "workout_id");
    return withTransaction(async (db) => {
      const workoutId = workoutParam ?? (await getDefaultWorkoutId(db));
      return sessionResponse(await getCurrentSession(db, workoutId));
    });
  });
}
