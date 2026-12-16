import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import type { WorkoutDataResponse } from "@/lib/types";
import { applyWrite, applyWrites, type Write } from "./applyWrite";
import { Outbox, type KeyValueStore } from "./outbox";
import { WorkoutSnapshot, loadWorkout } from "./snapshot";

class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

function workout(overrides: Partial<WorkoutDataResponse> = {}): WorkoutDataResponse {
  const exercise = (we_id: number, name: string) => ({
    we_id,
    name,
    muscle_group: null,
    order_idx: we_id,
    existing_sets: [],
    recommendations: [
      { set_number: 1, weight: 50, reps: 10, done: false },
      { set_number: 2, weight: 50, reps: 9, done: false },
    ],
    is_finisher: false,
    target_sets: 2,
    min_sets: 1,
    max_sets: null,
    target_reps: 10,
    last_session_summary: null,
    weight_recommendation: null,
    draft: null,
  });
  const group = (exercises: ReturnType<typeof exercise>[]) => ({
    exercises,
    feedback_summary: "No recent feedback",
    feedback_exists: false,
    feedback_values: null,
    soreness_value: null,
    recovery_days: null,
    days_since_last_trained: 3,
  });
  return {
    session_id: 7,
    session_number: 5,
    completed: 0,
    rotation_index: 1,
    muscle_groups: {
      Quads: group([exercise(11, "Squat")]),
      Chest: group([exercise(21, "Bench"), exercise(22, "Fly")]),
    },
    ...overrides,
  };
}

const logSets = (weId: number, rows: [number, number, number][], sessionId = 7): Write => ({
  kind: "sets",
  body: {
    session_id: sessionId,
    workout_exercise_id: weId,
    rows: rows.map(([set_number, weight, reps]) => ({ set_number, weight, reps, done: true })),
  },
});

const soreness = (muscle: string, value: number, sessionId = 7): Write => ({
  kind: "soreness",
  body: { session_id: sessionId, muscle_group: muscle, soreness: value },
});

const draft = (weId: number, reps: number): Write => ({
  kind: "draft",
  body: { session_id: 7, workout_exercise_id: weId, rows: [{ set_number: 2, weight: 50, reps }] },
});

describe("applyWrite", () => {
  it("upserts logged sets by set number and keeps them sorted", () => {
    let data = applyWrite(workout(), logSets(21, [[2, 52.5, 8]]));
    data = applyWrite(data, logSets(21, [[1, 52.5, 10], [2, 55, 7]]));
    expect(data.muscle_groups.Chest.exercises[0].existing_sets).toEqual([
      { set_number: 1, weight: 52.5, reps: 10, logged: true },
      { set_number: 2, weight: 55, reps: 7, logged: true },
    ]);
    // Other exercises untouched.
    expect(data.muscle_groups.Chest.exercises[1].existing_sets).toEqual([]);
  });

  it("removes sets above set_count, like the server", () => {
    const logged = applyWrite(workout(), logSets(21, [[1, 50, 10], [2, 50, 9], [3, 50, 8]]));
    const trimmed = applyWrite(logged, {
      kind: "sets",
      body: { session_id: 7, workout_exercise_id: 21, rows: [], set_count: 2 },
    });
    const sets = (data: WorkoutDataResponse) =>
      Object.values(data.muscle_groups)
        .flatMap((group) => group.exercises)
        .find((exercise) => exercise.we_id === 21)!
        .existing_sets.map((set) => set.set_number);
    expect(sets(trimmed)).toEqual([1, 2]);
  });

  it("skips rows not marked done, like the server", () => {
    const write: Write = {
      kind: "sets",
      body: {
        session_id: 7,
        workout_exercise_id: 11,
        rows: [{ set_number: 1, weight: 40, reps: 8, done: false }],
      },
    };
    expect(applyWrite(workout(), write).muscle_groups.Quads.exercises[0].existing_sets).toEqual([]);
  });

  it("records soreness and feedback without reordering muscle groups", () => {
    let data = applyWrite(workout(), soreness("Chest", 2));
    data = applyWrite(data, {
      kind: "feedback",
      body: { session_id: 7, muscle_group: "Quads", soreness: 1, pump: 4, workload: 3 },
    });
    expect(Object.keys(data.muscle_groups)).toEqual(["Quads", "Chest"]);
    expect(data.muscle_groups.Chest.soreness_value).toBe(2);
    expect(data.muscle_groups.Quads.feedback_exists).toBe(true);
    expect(data.muscle_groups.Quads.feedback_values).toEqual({ soreness: 1, pump: 4, workload: 3 });
  });

  it("stores and clears drafts", () => {
    let data = applyWrite(workout(), draft(22, 9));
    expect(data.muscle_groups.Chest.exercises[1].draft).toEqual([{ set_number: 2, weight: 50, reps: 9 }]);
    data = applyWrite(data, { kind: "draft", body: { session_id: 7, workout_exercise_id: 22, rows: [] } });
    expect(data.muscle_groups.Chest.exercises[1].draft).toBeNull();
  });

  it("ignores writes for another session", () => {
    const data = workout();
    expect(applyWrite(data, logSets(11, [[1, 40, 8]], 99))).toBe(data);
  });
});

describe("Outbox", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(send: (write: Write) => Promise<unknown>, online = { value: true }) {
    const storage = new MemoryStore();
    const outbox = new Outbox({ storage, send, isOnline: () => online.value });
    return { storage, outbox, online };
  }

  it("sends writes in order and empties the queue", async () => {
    const sent: Write[] = [];
    const { outbox } = setup(async (write) => {
      sent.push(write);
    });
    outbox.enqueue(logSets(11, [[1, 40, 8]]));
    outbox.enqueue(logSets(11, [[1, 40, 8], [2, 40, 7]]));
    await outbox.flush();
    expect(sent.map((write) => write.body)).toEqual([
      logSets(11, [[1, 40, 8]]).body,
      logSets(11, [[1, 40, 8], [2, 40, 7]]).body,
    ]);
    expect(outbox.getState().pending).toBe(0);
  });

  it("keeps writes on the phone while offline and sends them when the signal returns", async () => {
    const sent: Write[] = [];
    const online = { value: false };
    const { outbox, storage } = setup(async (write) => {
      sent.push(write);
    }, online);

    outbox.enqueue(logSets(11, [[1, 40, 8]]));
    outbox.enqueue(soreness("Quads", 3));
    await outbox.flush();
    expect(sent).toEqual([]);
    expect(outbox.getState()).toMatchObject({ pending: 2, offline: true });

    // The queue survives the app being closed: a new outbox on the same storage.
    online.value = true;
    const reopened = new Outbox({ storage, send: async (write) => void sent.push(write), isOnline: () => true });
    expect(reopened.getState().pending).toBe(2);
    expect(await reopened.flush()).toBe(true);
    expect(sent.map((write) => write.kind)).toEqual(["sets", "soreness"]);
  });

  it("stops at a network failure without losing or reordering anything, then retries", async () => {
    let failing = true;
    const sent: number[] = [];
    const { outbox } = setup(async (write) => {
      if (failing) throw new TypeError("Failed to fetch");
      sent.push((write.body as { workout_exercise_id: number }).workout_exercise_id);
    });
    outbox.enqueue(logSets(11, [[1, 40, 8]]));
    outbox.enqueue(logSets(21, [[1, 50, 10]]));
    expect(await outbox.flush()).toBe(false);
    expect(outbox.getState()).toMatchObject({ pending: 2, offline: true });

    failing = false;
    await vi.advanceTimersByTimeAsync(3_000); // first backoff
    expect(sent).toEqual([11, 21]);
    expect(outbox.getState()).toMatchObject({ pending: 0, offline: false });
  });

  it("retries server errors but drops writes the server refuses", async () => {
    const outcomes: unknown[] = [new ApiError(503, "busy"), new ApiError(422, "bad"), undefined];
    const sent: string[] = [];
    const { outbox } = setup(async (write) => {
      const outcome = outcomes.shift();
      if (outcome) throw outcome;
      sent.push(write.kind);
    });
    outbox.enqueue(logSets(11, [[1, 40, 8]]));
    outbox.enqueue(soreness("Chest", 2));
    expect(await outbox.flush()).toBe(false); // 503: kept
    expect(outbox.getState().pending).toBe(2);
    expect(await outbox.flush()).toBe(true); // 422 dropped, soreness sent
    expect(sent).toEqual(["soreness"]);
    expect(outbox.getState()).toMatchObject({ pending: 0, rejected: 1 });
  });

  it("keeps only the newest draft, soreness and feedback, but every set log", async () => {
    const { outbox } = setup(async () => {}, { value: false });
    outbox.enqueue(draft(22, 9));
    outbox.enqueue(soreness("Chest", 1));
    outbox.enqueue(logSets(22, [[1, 50, 10]]));
    outbox.enqueue(draft(22, 8));
    outbox.enqueue(soreness("Chest", 3));
    outbox.enqueue(logSets(22, [[1, 50, 10], [2, 50, 8]]));
    const pending = outbox.pending(7);
    expect(pending.map((write) => write.kind)).toEqual(["sets", "draft", "soreness", "sets"]);
    expect(pending[1]).toEqual(draft(22, 8));
    expect(pending[2]).toEqual(soreness("Chest", 3));
  });

  it("reports synced writes and shares one run between concurrent flushes", async () => {
    let calls = 0;
    const { outbox } = setup(async () => {
      calls += 1;
    }, { value: false });
    const synced: string[] = [];
    outbox.onSynced((entries) => synced.push(...entries.map((entry) => entry.write.kind)));
    outbox.enqueue(soreness("Quads", 2));
    outbox.enqueue(logSets(11, [[1, 40, 8]]));
    await outbox.flush();

    // Back online: two flushes at once send each write once.
    (outbox as unknown as { isOnline: () => boolean }).isOnline = () => true;
    await Promise.all([outbox.flush(), outbox.flush()]);
    expect(calls).toBe(2);
    expect(synced).toEqual(["soreness", "sets"]);
  });
});

describe("loadWorkout", () => {
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));

  it("serves the server's answer with pending writes on top, and saves it", async () => {
    const snapshot = new WorkoutSnapshot(new MemoryStore());
    const data = await loadWorkout(async () => workout(), null, snapshot, () => [soreness("Chest", 2)]);
    expect(data._offline).toBeUndefined();
    expect(data.muscle_groups.Chest.soreness_value).toBe(2);
    // The saved copy is the server's answer; pending writes are applied on read.
    expect(snapshot.read()?.muscle_groups.Chest.soreness_value).toBeNull();
  });

  it("falls back to the saved copy with no signal, including synced and pending writes", async () => {
    const snapshot = new WorkoutSnapshot(new MemoryStore());
    await loadWorkout(async () => workout(), null, snapshot, () => []);
    snapshot.applySynced([logSets(11, [[1, 40, 8]])]); // reached the server after loading

    const data = await loadWorkout(offline, null, snapshot, () => [logSets(11, [[2, 40, 7]])]);
    expect(data._offline).toBe(true);
    expect(data.muscle_groups.Quads.exercises[0].existing_sets.map((set) => set.set_number)).toEqual([1, 2]);

    const byId = await loadWorkout(offline, 7, snapshot, () => []);
    expect(byId.session_id).toBe(7);
  });

  it("does not use the saved copy for another session, a finished one, or a real server answer", async () => {
    const snapshot = new WorkoutSnapshot(new MemoryStore());
    await loadWorkout(async () => workout(), null, snapshot, () => []);

    await expect(loadWorkout(offline, 8, snapshot, () => [])).rejects.toThrow();
    await expect(
      loadWorkout(() => Promise.reject(new ApiError(404, "Session not found")), null, snapshot, () => []),
    ).rejects.toThrow("404");

    // Finished sessions are never saved, so the copy stays the in-progress one.
    await loadWorkout(async () => workout({ session_id: 6, completed: 1 }), 6, snapshot, () => []);
    expect(snapshot.read()?.session_id).toBe(7);
  });

  it("does not reopen a finished session as the current one with no signal", async () => {
    const snapshot = new WorkoutSnapshot(new MemoryStore());
    await loadWorkout(async () => workout(), null, snapshot, () => []);

    snapshot.clear(8); // another session: keep the copy
    expect(snapshot.read()?.session_id).toBe(7);

    snapshot.clear(7);
    expect(snapshot.read()).toBeNull();
    await expect(loadWorkout(offline, null, snapshot, () => [])).rejects.toThrow();
  });

  it("applyWrites folds writes in order", () => {
    const data = applyWrites(workout(), [logSets(11, [[1, 40, 8]]), logSets(11, [[1, 45, 6]])]);
    expect(data.muscle_groups.Quads.exercises[0].existing_sets).toEqual([
      { set_number: 1, weight: 45, reps: 6, logged: true },
    ]);
  });
});
