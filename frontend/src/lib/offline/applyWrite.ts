// Applies a write (queued or already synced) to a workout-data response, the
// way the server would show it on the next load. Lets the app show its own
// writes before the server has them, and keep the copy saved on the phone up
// to date after they sync.

import type {
  FeedbackRequest,
  SaveDraftRequest,
  SaveSetsRequest,
  SetData,
  SorenessRequest,
  WorkoutDataResponse,
} from "@/lib/types";

export type WriteKind = "sets" | "draft" | "soreness" | "feedback";

export type Write =
  | { kind: "sets"; body: SaveSetsRequest }
  | { kind: "draft"; body: SaveDraftRequest }
  | { kind: "soreness"; body: SorenessRequest }
  | { kind: "feedback"; body: FeedbackRequest };

function mapExercises(
  data: WorkoutDataResponse,
  weId: number,
  fn: (exercise: WorkoutDataResponse["muscle_groups"][string]["exercises"][number]) =>
    WorkoutDataResponse["muscle_groups"][string]["exercises"][number],
): WorkoutDataResponse {
  let changed = false;
  const muscleGroups: WorkoutDataResponse["muscle_groups"] = {};
  for (const [name, group] of Object.entries(data.muscle_groups)) {
    if (!group.exercises.some((exercise) => exercise.we_id === weId)) {
      muscleGroups[name] = group;
      continue;
    }
    changed = true;
    muscleGroups[name] = {
      ...group,
      exercises: group.exercises.map((exercise) => (exercise.we_id === weId ? fn(exercise) : exercise)),
    };
  }
  return changed ? { ...data, muscle_groups: muscleGroups } : data;
}

function mapMuscleGroup(
  data: WorkoutDataResponse,
  muscleGroup: string,
  fn: (group: WorkoutDataResponse["muscle_groups"][string]) => WorkoutDataResponse["muscle_groups"][string],
): WorkoutDataResponse {
  const group = data.muscle_groups[muscleGroup];
  if (!group) return data;
  // Rebuild in the same key order: muscle groups render in response order.
  const muscleGroups: WorkoutDataResponse["muscle_groups"] = {};
  for (const [name, value] of Object.entries(data.muscle_groups)) {
    muscleGroups[name] = name === muscleGroup ? fn(value) : value;
  }
  return { ...data, muscle_groups: muscleGroups };
}

export function applyWrite(data: WorkoutDataResponse, write: Write): WorkoutDataResponse {
  if (write.body.session_id !== data.session_id) return data;

  switch (write.kind) {
    case "sets": {
      // Mirrors saveSets: upsert by set number, skipping rows not marked done,
      // then drop sets above set_count.
      const rows = write.body.rows.filter((row) => row.done !== false);
      const setCount = write.body.set_count;
      if (!rows.length && setCount == null) return data;
      return mapExercises(data, write.body.workout_exercise_id, (exercise) => {
        const bySet = new Map<number, SetData>(
          exercise.existing_sets.map((set) => [set.set_number, set]),
        );
        for (const row of rows) {
          bySet.set(row.set_number, {
            set_number: row.set_number,
            weight: row.weight,
            reps: row.reps,
            logged: true,
          });
        }
        return {
          ...exercise,
          existing_sets: [...bySet.values()]
            .filter((set) => setCount == null || set.set_number <= setCount)
            .sort((a, b) => a.set_number - b.set_number),
        };
      });
    }
    case "draft": {
      const rows = write.body.rows;
      return mapExercises(data, write.body.workout_exercise_id, (exercise) => ({
        ...exercise,
        draft: rows.length ? rows.map((row) => ({ ...row })) : null,
      }));
    }
    case "soreness": {
      const { soreness, recovery_days } = write.body;
      return mapMuscleGroup(data, write.body.muscle_group, (group) => ({
        ...group,
        soreness_value: soreness,
        recovery_days: recovery_days ?? group.recovery_days,
      }));
    }
    case "feedback": {
      const { soreness, pump, workload } = write.body;
      return mapMuscleGroup(data, write.body.muscle_group, (group) => ({
        ...group,
        feedback_exists: true,
        feedback_values: { soreness, pump, workload },
        soreness_value: soreness,
      }));
    }
  }
}

export function applyWrites(data: WorkoutDataResponse, writes: Write[]): WorkoutDataResponse {
  return writes.reduce(applyWrite, data);
}
