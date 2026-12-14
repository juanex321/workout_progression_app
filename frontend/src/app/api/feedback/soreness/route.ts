import { withTransaction } from "@/server/db";
import { handle, jsonBody, optionalInt, requireInt, requireString } from "@/server/http";
import { saveSorenessOnly } from "@/server/services";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(async () => {
    const body = await jsonBody(request);
    const sessionId = requireInt(body, "session_id");
    const muscleGroup = requireString(body, "muscle_group");
    const soreness = requireInt(body, "soreness");
    const recoveryDays = optionalInt(body, "recovery_days");
    await withTransaction((db) => saveSorenessOnly(db, sessionId, muscleGroup, soreness, recoveryDays));
    return { status: "ok" };
  });
}
