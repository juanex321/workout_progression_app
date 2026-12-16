import { withTransaction } from "@/server/db";
import { handle, jsonBody, optionalInt, requireArray, requireInt, requireObject } from "@/server/http";
import { saveSets } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const workoutExerciseId = requireInt(body, "workout_exercise_id");
    const rows = requireArray(body, "rows").map((row, i) => requireObject(row, ["body", "rows", i]));
    const setCount = optionalInt(body, "set_count");
    await withTransaction((db) => saveSets(db, sessionId, workoutExerciseId, rows, setCount));
    return { status: "ok" };
  });
}
