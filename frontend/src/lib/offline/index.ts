import type { QueryClient } from "@tanstack/react-query";
import type { WorkoutDataResponse } from "@/lib/types";
import { applyWrite, type Write } from "./applyWrite";
import { getOutbox } from "./outbox";
import { WorkoutSnapshot, loadWorkout } from "./snapshot";

export { getOutbox } from "./outbox";
export type { OutboxState } from "./outbox";

let snapshot: WorkoutSnapshot | null = null;

export function getSnapshot(): WorkoutSnapshot {
  if (!snapshot) {
    snapshot = new WorkoutSnapshot(typeof window !== "undefined" ? window.localStorage : null);
  }
  return snapshot;
}

export function workoutQueryKey(sessionId: number | null) {
  return ["workout-data-v2", sessionId] as const;
}

/** Load a workout from the server, or from the phone when there is no signal. */
export function loadWorkoutOffline(
  fetcher: () => Promise<WorkoutDataResponse>,
  sessionId: number | null,
): Promise<WorkoutDataResponse> {
  return loadWorkout(fetcher, sessionId, getSnapshot(), (id) => getOutbox().pending(id));
}

/**
 * Save a write: queue it for the server and show it on screen right away.
 * Returns immediately; the outbox sends it when there is a signal.
 */
export function queueWrite(queryClient: QueryClient, write: Write): void {
  getOutbox().enqueue(write);
  queryClient.setQueryData<WorkoutDataResponse>(
    workoutQueryKey(write.body.session_id),
    (data) => (data ? applyWrite(data, write) : data),
  );
}

/**
 * After writes reach the server: fold them into the saved copy, and reload
 * the workout when soreness or feedback changed, since the server adjusts
 * the recommendations from them.
 */
export function startOfflineSync(queryClient: QueryClient): () => void {
  return getOutbox().onSynced((entries) => {
    const writes = entries.map((entry) => entry.write);
    getSnapshot().applySynced(writes);
    const sessions = new Set(
      writes
        .filter((write) => write.kind === "soreness" || write.kind === "feedback")
        .map((write) => write.body.session_id),
    );
    for (const sessionId of sessions) {
      void queryClient.invalidateQueries({ queryKey: workoutQueryKey(sessionId) });
    }
  });
}
