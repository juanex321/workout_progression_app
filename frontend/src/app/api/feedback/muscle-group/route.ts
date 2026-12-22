import { withTransaction } from "@/server/db";
import { handle, inRange, jsonBody, requireInt, requireString } from "@/server/http";
import { PUMP_LABELS, SORENESS_LABELS, WORKLOAD_LABELS } from "@/lib/feedbackLabels";
import { saveMuscleGroupFeedback } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const muscleGroup = requireString(body, "muscle_group");
    const scale = (field: string, labels: string[]) =>
      inRange(requireInt(body, field), ["body", field], 1, labels.length);
    const soreness = scale("soreness", SORENESS_LABELS);
    const pump = scale("pump", PUMP_LABELS);
    const workload = scale("workload", WORKLOAD_LABELS);
    await withTransaction((db) =>
      saveMuscleGroupFeedback(db, sessionId, muscleGroup, soreness, pump, workload),
    );
    return { status: "ok" };
  });
}
