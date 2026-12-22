// GET /api/workout-data: everything the frontend needs for a session.

import type { Db } from "./db";
import { HttpError } from "./http";
import { ProgressionQueries, type WorkoutExerciseRow } from "./progressionData";
import {
  getCurrentSession,
  getDefaultWorkoutId,
  buildLastSessionMetadata,
  getSessionById,
  getSessionByNumber,
  getSetDraftsByWorkoutExercise,
  type SessionRow,
} from "./services";
import {
  DEFAULT_TARGET_REPS,
  DEFAULT_TARGET_SETS,
  EXERCISE_DEFAULT_REPS,
  EXERCISE_DEFAULT_SETS,
  EXERCISE_MUSCLE_GROUPS,
  MIN_SETS,
  feedbackSummary,
  getSessionExercises,
  isFinisherName,
  recommendFromContext,
} from "@/lib/engine";

const WE_COLUMNS = `we.id, we.workout_id, we.exercise_id, we.order_index, we.target_sets,
  we.target_reps, e.name AS exercise_name, e.muscle_group`;

/** Batch load or create the WorkoutExercise rows needed for one session. */
async function loadWorkoutExercises(
  db: Db,
  workoutId: number,
  exerciseNames: string[],
): Promise<WorkoutExerciseRow[]> {
  const existing = await db.query<{ id: number; name: string; muscle_group: string | null }>(
    `SELECT id, name, muscle_group FROM exercises WHERE lower(name) = ANY($1::text[]) ORDER BY id`,
    [exerciseNames.map((name) => name.toLowerCase())],
  );
  const exerciseByName = new Map(existing.rows.map((ex) => [ex.name.toLowerCase(), ex]));

  for (const name of exerciseNames) {
    if (!exerciseByName.has(name.toLowerCase())) {
      const created = await db.query<{ id: number; name: string; muscle_group: string | null }>(
        "INSERT INTO exercises (name, muscle_group) VALUES ($1, $2) RETURNING id, name, muscle_group",
        [name, EXERCISE_MUSCLE_GROUPS[name] ?? null],
      );
      exerciseByName.set(name.toLowerCase(), created.rows[0]);
    }
  }

  const exerciseIds = exerciseNames.map((name) => exerciseByName.get(name.toLowerCase())!.id);
  const wes = await db.query<WorkoutExerciseRow>(
    `SELECT ${WE_COLUMNS}
       FROM workout_exercises we JOIN exercises e ON e.id = we.exercise_id
      WHERE we.workout_id = $1 AND we.exercise_id = ANY($2::int[])
      ORDER BY we.id`,
    [workoutId, exerciseIds],
  );
  const weByExerciseId = new Map(wes.rows.map((we) => [we.exercise_id, we]));

  const ordered: WorkoutExerciseRow[] = [];
  for (const [index, name] of exerciseNames.entries()) {
    const exercise = exerciseByName.get(name.toLowerCase())!;
    let we = weByExerciseId.get(exercise.id);
    if (!we) {
      const created = await db.query<{ id: number }>(
        `INSERT INTO workout_exercises (workout_id, exercise_id, order_index, target_sets, target_reps)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          workoutId,
          exercise.id,
          index,
          EXERCISE_DEFAULT_SETS[name] ?? DEFAULT_TARGET_SETS,
          EXERCISE_DEFAULT_REPS[name] ?? DEFAULT_TARGET_REPS,
        ],
      );
      we = {
        id: created.rows[0].id,
        workout_id: workoutId,
        exercise_id: exercise.id,
        order_index: index,
        target_sets: EXERCISE_DEFAULT_SETS[name] ?? DEFAULT_TARGET_SETS,
        target_reps: EXERCISE_DEFAULT_REPS[name] ?? DEFAULT_TARGET_REPS,
        exercise_name: exercise.name,
        muscle_group: exercise.muscle_group,
      };
      weByExerciseId.set(exercise.id, we);
    }
    ordered.push(we);
  }
  return ordered;
}

interface LoggedSetRow {
  workout_exercise_id: number;
  set_number: number;
  weight: number | null;
  reps: number | null;
}

interface SessionFeedbackRow {
  muscle_group: string | null;
  soreness: number | null;
  pump: number | null;
  workload: number | null;
  recovery_days: number | null;
}

async function resolveSession(
  db: Db,
  workoutId: number,
  sessionId: number | null,
  sessionNumber: number | null,
): Promise<SessionRow> {
  if (sessionId) {
    const sess = await getSessionById(db, sessionId);
    if (!sess) throw new HttpError(404, `Session ${sessionId} not found`);
    return sess;
  }
  if (sessionNumber) {
    const sess = await getSessionByNumber(db, workoutId, sessionNumber);
    if (!sess) throw new HttpError(404, `Session number ${sessionNumber} not found`);
    return sess;
  }
  return getCurrentSession(db, workoutId);
}

export async function getWorkoutData(db: Db, sessionId: number | null, sessionNumber: number | null) {
  const workoutId = await getDefaultWorkoutId(db);
  const sess = await resolveSession(db, workoutId, sessionId, sessionNumber);

  const exerciseNames = getSessionExercises(sess.rotation_index);
  const workoutExercises = await loadWorkoutExercises(db, workoutId, exerciseNames);
  const weIds = workoutExercises.map((we) => we.id);

  const setRows = await db.query<LoggedSetRow>(
    `SELECT workout_exercise_id, set_number, weight, reps FROM sets
      WHERE session_id = $1 AND workout_exercise_id = ANY($2::int[])
      ORDER BY workout_exercise_id ASC, set_number ASC`,
    [sess.id, weIds],
  );
  const setsByWe = new Map<number, LoggedSetRow[]>();
  for (const row of setRows.rows) {
    setsByWe.set(row.workout_exercise_id, [...(setsByWe.get(row.workout_exercise_id) ?? []), row]);
  }
  const draftsByWe = await getSetDraftsByWorkoutExercise(db, sess.id, weIds);

  const sessionMuscleGroups = [...new Set(exerciseNames.map((n) => EXERCISE_MUSCLE_GROUPS[n] ?? "Other"))];
  const feedbackRows = await db.query<SessionFeedbackRow>(
    `SELECT muscle_group, soreness, pump, workload, recovery_days FROM feedback
      WHERE session_id = $1 AND muscle_group = ANY($2::text[])
      ORDER BY created_at DESC, id DESC`,
    [sess.id, sessionMuscleGroups],
  );
  const feedbackByMuscle = new Map<string, SessionFeedbackRow>();
  for (const row of feedbackRows.rows) {
    if (row.muscle_group && !feedbackByMuscle.has(row.muscle_group)) feedbackByMuscle.set(row.muscle_group, row);
  }

  const queries = new ProgressionQueries(db);
  await queries.prefetch({
    muscleGroups: [...new Set(workoutExercises.map((we) => we.muscle_group).filter((m): m is string => !!m))],
    workoutExerciseIds: weIds,
    workoutId,
    sessionExerciseNames: exerciseNames,
    sessionId: sess.id,
    sessionNumber: sess.session_number,
    daysSince: !sess.completed,
  });
  const muscleGroups: Record<string, {
    exercises: unknown[];
    feedback_summary: string;
    feedback_exists: boolean;
    feedback_values: { soreness: number; pump: number; workload: number } | null;
    soreness_value: number | null;
    recovery_days: number | null;
    days_since_last_trained: number | null;
  }> = {};

  for (const [index, name] of exerciseNames.entries()) {
    const we = workoutExercises[index];
    const muscleGroup = EXERCISE_MUSCLE_GROUPS[name] ?? "Other";

    if (!(muscleGroup in muscleGroups)) {
      const feedback = feedbackByMuscle.get(muscleGroup) ?? null;
      muscleGroups[muscleGroup] = {
        exercises: [],
        feedback_summary: feedbackSummary(await queries.recentFeedback(muscleGroup)),
        feedback_exists: Boolean(feedback && feedback.pump !== null && feedback.workload !== null),
        feedback_values: feedback
          ? { soreness: feedback.soreness || 3, pump: feedback.pump || 3, workload: feedback.workload || 3 }
          : null,
        soreness_value: feedback ? feedback.soreness : null,
        recovery_days: feedback ? feedback.recovery_days : null,
        // Only meaningful for the session being trained now.
        days_since_last_trained: sess.completed ? null : await queries.daysSinceLastTrained(muscleGroup),
      };
    }

    const context = await queries.gatherContext(we, exerciseNames, sess.id);
    const recommendation = recommendFromContext(context);
    if (recommendation.target_sets !== we.target_sets) {
      await db.query("UPDATE workout_exercises SET target_sets = $1 WHERE id = $2", [
        recommendation.target_sets,
        we.id,
      ]);
      we.target_sets = recommendation.target_sets;
    }

    const [lastSessionSummary, weightRecommendation] = buildLastSessionMetadata(
      await queries.previousCompletedSets(we.id, sess.session_number),
    );

    muscleGroups[muscleGroup].exercises.push({
      we_id: we.id,
      name,
      muscle_group: muscleGroup,
      order_idx: index,
      existing_sets: (setsByWe.get(we.id) ?? []).map((s) => ({
        set_number: s.set_number,
        weight: s.weight,
        reps: s.reps,
        logged: true,
      })),
      recommendations: recommendation.rows,
      is_finisher: isFinisherName(we.exercise_name),
      target_sets: recommendation.rows.length,
      min_sets: MIN_SETS,
      max_sets: null,
      target_reps: we.target_reps,
      last_session_summary: lastSessionSummary,
      weight_recommendation: weightRecommendation,
      draft: draftsByWe.get(we.id) ?? null,
    });
  }

  return {
    session_id: sess.id,
    session_number: sess.session_number,
    completed: sess.completed,
    rotation_index: sess.rotation_index,
    muscle_groups: muscleGroups,
  };
}
