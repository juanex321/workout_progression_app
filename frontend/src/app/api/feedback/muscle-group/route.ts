import { withTransaction } from "@/server/db";
import { handle, jsonBody, requireInt, requireString } from "@/server/http";
import { saveMuscleGroupFeedback } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const muscleGroup = requireString(body, "muscle_group");
    const soreness = requireInt(body, "soreness");
    const pump = requireInt(body, "pump");
    const workload = requireInt(body, "workload");
    await withTransaction((db) =>
      saveMuscleGroupFeedback(db, sessionId, muscleGroup, soreness, pump, workload),
    );
    return { status: "ok" };
  });
}
