import { withTransaction } from "@/server/db";
import { handle, inRange, jsonBody, optionalInt, requireArray, requireInt, requireObject, requireSetRow } from "@/server/http";
import { saveSets } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const workoutExerciseId = requireInt(body, "workout_exercise_id");
    const rows = requireArray(body, "rows").map((raw, i) => {
      const row = requireObject(raw, ["body", "rows", i]);
      return { ...row, ...requireSetRow(row, ["body", "rows", i]) };
    });
    const count = optionalInt(body, "set_count");
    const setCount = count === null ? null : inRange(count, ["body", "set_count"], 1);
    await withTransaction((db) => saveSets(db, sessionId, workoutExerciseId, rows, setCount));
    return { status: "ok" };
  });
}
