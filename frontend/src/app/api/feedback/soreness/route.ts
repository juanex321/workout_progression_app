import { withTransaction } from "@/server/db";
import { handle, inRange, jsonBody, optionalInt, requireInt, requireString } from "@/server/http";
import { SORENESS_LABELS } from "@/lib/feedbackLabels";
import { saveSorenessOnly } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const muscleGroup = requireString(body, "muscle_group");
    const soreness = inRange(requireInt(body, "soreness"), ["body", "soreness"], 1, SORENESS_LABELS.length);
    const days = optionalInt(body, "recovery_days");
    const recoveryDays = days === null ? null : inRange(days, ["body", "recovery_days"], 0);
    await withTransaction((db) => saveSorenessOnly(db, sessionId, muscleGroup, soreness, recoveryDays));
    return { status: "ok" };
  });
}
