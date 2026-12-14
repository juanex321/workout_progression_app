import { withTransaction } from "@/server/db";
import { handle, jsonBody, requireArray, requireInt, requireNumber, requireObject } from "@/server/http";
import { saveSetDraft } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const workoutExerciseId = requireInt(body, "workout_exercise_id");
    const rows = requireArray(body, "rows").map((raw, i) => {
      const row = requireObject(raw, ["body", "rows", i]);
      return {
        set_number: requireInt(row, "set_number"),
        weight: requireNumber(row.weight, ["body", "rows", i, "weight"]),
        reps: requireInt(row, "reps"),
      };
    });
    await withTransaction((db) => saveSetDraft(db, sessionId, workoutExerciseId, rows));
    return { status: "ok" };
  });
}
