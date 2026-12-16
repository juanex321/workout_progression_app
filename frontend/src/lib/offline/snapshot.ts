// The copy of the current workout saved on the phone, so the app can open and
// keep logging with no signal. It is the last server response with every
// write that has since reached the server applied on top; writes still in the
// outbox are applied when it is read.

import { ApiError, isTransientError } from "@/lib/api";
import type { WorkoutDataResponse } from "@/lib/types";
import { applyWrite, applyWrites, type Write } from "./applyWrite";
import type { KeyValueStore } from "./outbox";

const SNAPSHOT_KEY = "workout_snapshot_v1";

export class WorkoutSnapshot {
  constructor(private readonly storage: KeyValueStore | null) {}

  read(): WorkoutDataResponse | null {
    try {
      const raw = this.storage?.getItem(SNAPSHOT_KEY);
      return raw ? (JSON.parse(raw) as WorkoutDataResponse) : null;
    } catch {
      return null;
    }
  }

  /** Keep only the session still in progress; finished ones need no offline copy. */
  save(data: WorkoutDataResponse): void {
    if (data.completed !== 0) return;
    try {
      const { _offline: _ignored, ...plain } = data;
      this.storage?.setItem(SNAPSHOT_KEY, JSON.stringify(plain));
    } catch {
      // Storage full or unavailable.
    }
  }

  /** The session was finished: its saved copy must not reopen as the current one. */
  clear(sessionId: number): void {
    if (this.read()?.session_id !== sessionId) return;
    try {
      this.storage?.removeItem(SNAPSHOT_KEY);
    } catch {
      // Storage unavailable.
    }
  }

  /** A write reached the server: fold it into the saved copy. */
  applySynced(writes: Write[]): void {
    const current = this.read();
    if (!current) return;
    const next = writes.reduce(applyWrite, current);
    if (next !== current) this.save(next);
  }
}

/**
 * Load a workout: from the server when it answers, otherwise (no signal,
 * timeout, server down) from the copy on the phone. Either way the writes
 * still waiting in the outbox are applied on top.
 *
 * `sessionId` null means "the current session".
 */
export async function loadWorkout(
  fetcher: () => Promise<WorkoutDataResponse>,
  sessionId: number | null,
  snapshot: WorkoutSnapshot,
  pending: (sessionId: number) => Write[],
): Promise<WorkoutDataResponse> {
  let data: WorkoutDataResponse;
  try {
    data = await fetcher();
    snapshot.save(data);
  } catch (error) {
    const saved = snapshot.read();
    const usable =
      saved &&
      isTransientError(error) &&
      (sessionId === null ? saved.completed === 0 : saved.session_id === sessionId);
    if (!usable) throw error instanceof Error ? error : new ApiError(0, String(error));
    data = { ...saved, _offline: true };
  }
  return applyWrites(data, pending(data.session_id));
}
