// Session, set, draft and feedback operations.

import { localToday, type Db } from "./db";
import { HttpError } from "./http";
import { ProgressionQueries } from "./progressionData";
import { SORENESS_HEALED_EARLY, deriveRecoveryDays, roundHalfEven } from "@/lib/engine";

export const WEIGHT_RECOMMENDATION_STANDARD =
  "Good candidate for a weight increase — consider adding 2.5 lb next session";
export const WEIGHT_RECOMMENDATION_STRONG =
  "Strong candidate for a weight increase — add 2.5–5 lb next session";

/** Rotation length: LCM of the 3 leg focuses and the 4-session pull-main cycle. */
const TOTAL_WORKOUTS = 12;

export interface SessionRow {
  id: number;
  workout_id: number;
  session_number: number;
  rotation_index: number;
  completed: number;
}

const SESSION_COLUMNS = "id, workout_id, session_number, rotation_index, completed";

export function sessionResponse(sess: SessionRow) {
  return {
    session_id: sess.id,
    session_number: sess.session_number,
    rotation_index: sess.rotation_index,
    completed: sess.completed,
    workout_id: sess.workout_id,
  };
}

/** The single program's first workout (single-program app). */
export async function getDefaultWorkoutId(db: Db): Promise<number> {
  const program = await db.query<{ id: number }>("SELECT id FROM programs ORDER BY id LIMIT 1");
  if (!program.rows.length) throw new HttpError(404, "No program found");
  const workout = await db.query<{ id: number }>(
    "SELECT id FROM workouts WHERE program_id = $1 ORDER BY id LIMIT 1",
    [program.rows[0].id],
  );
  if (!workout.rows.length) throw new HttpError(404, "No workout found");
  return workout.rows[0].id;
}

export async function getSessionById(db: Db, sessionId: number): Promise<SessionRow | null> {
  const { rows } = await db.query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = $1`,
    [sessionId],
  );
  return rows[0] ?? null;
}

/** The most recent incomplete session, or a newly created next one. */
export async function getCurrentSession(db: Db, workoutId: number): Promise<SessionRow> {
  const open = await db.query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM sessions
      WHERE workout_id = $1 AND completed = 0
      ORDER BY session_number DESC LIMIT 1`,
    [workoutId],
  );
  if (open.rows.length) return open.rows[0];

  const last = await db.query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM sessions
      WHERE workout_id = $1 ORDER BY session_number DESC LIMIT 1`,
    [workoutId],
  );
  const previous = last.rows[0];
  const sessionNumber = previous ? previous.session_number + 1 : 1;
  const rotationIndex = previous ? (previous.rotation_index + 1) % TOTAL_WORKOUTS : 0;

  const created = await db.query<SessionRow>(
    `INSERT INTO sessions (workout_id, session_number, rotation_index, completed, date)
     VALUES ($1, $2, $3, 0, $4)
     RETURNING ${SESSION_COLUMNS}`,
    [workoutId, sessionNumber, rotationIndex, localToday()],
  );
  return created.rows[0];
}

export async function getSessionByNumber(
  db: Db,
  workoutId: number,
  sessionNumber: number,
): Promise<SessionRow | null> {
  const { rows } = await db.query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM sessions
      WHERE workout_id = $1 AND session_number = $2
      ORDER BY id LIMIT 1`,
    [workoutId, sessionNumber],
  );
  return rows[0] ?? null;
}

/** Mark a session complete and return the next (created if needed) session. */
export async function completeSession(db: Db, sessionId: number): Promise<SessionRow> {
  const sess = await getSessionById(db, sessionId);
  if (!sess) throw new HttpError(404, `Session ${sessionId} not found`);
  await db.query("UPDATE sessions SET completed = 1 WHERE id = $1", [sessionId]);
  return getCurrentSession(db, sess.workout_id);
}

interface MetadataSet {
  set_number: number;
  weight: number | null;
  reps: number | null;
}

/** get_previous_completed_exercise_sets: sets from the last completed session before this one. */
export async function getPreviousCompletedExerciseSets(
  db: Db,
  workoutExerciseId: number,
  beforeSessionNumber: number,
): Promise<MetadataSet[]> {
  const { rows } = await db.query<MetadataSet>(
    `SELECT st.set_number, st.weight, st.reps
       FROM sets st
      WHERE st.workout_exercise_id = $1
        AND st.session_id = (
          SELECT s.id FROM sessions s
           WHERE s.completed = 1
             AND s.session_number < $2
             AND EXISTS (SELECT 1 FROM sets x
                          WHERE x.session_id = s.id AND x.workout_exercise_id = $1)
           ORDER BY s.session_number DESC
           LIMIT 1)
      ORDER BY st.set_number ASC`,
    [workoutExerciseId, beforeSessionNumber],
  );
  return rows;
}

export interface LastSessionSummary {
  last_weight: number;
  avg_reps: number;
  first_set_reps: number;
  set_count: number;
  sets: { set_number: number; reps: number }[];
}

export interface WeightRecommendation {
  level: "standard" | "strong";
  message: string;
  context_note: string | null;
}

/** build_last_session_metadata: compact summary + weight-increase hint from one session. */
export function buildLastSessionMetadata(
  lastSets: MetadataSet[],
): [LastSessionSummary | null, WeightRecommendation | null] {
  if (!lastSets.length) return [null, null];

  const ordered = [...lastSets].sort((a, b) => a.set_number - b.set_number);
  const weighted = ordered.find((row) => row.weight !== null);
  const lastWeight = weighted ? Number(weighted.weight) : null;
  const reps = ordered.filter((row) => row.reps !== null).map((row) => Math.trunc(row.reps as number));
  if (lastWeight === null || !reps.length) return [null, null];

  const summary: LastSessionSummary = {
    last_weight: lastWeight,
    avg_reps: roundHalfEven(reps.reduce((sum, r) => sum + r, 0) / reps.length),
    first_set_reps: reps[0],
    set_count: ordered.length,
    sets: ordered
      .filter((row) => row.reps !== null)
      .map((row) => ({ set_number: Math.trunc(row.set_number), reps: Math.trunc(row.reps as number) })),
  };

  // Weight progression is earned by top-set performance; back-off sets only
  // decide whether this is a standard or strong recommendation.
  const firstSetReps = Math.trunc(ordered[0].reps || 0);
  const setsAt15 = reps.filter((r) => r >= 15).length;
  const requiredSets = Math.max(1, Math.trunc(reps.length * 0.8));
  let recommendation: WeightRecommendation | null = null;
  if (firstSetReps >= 15 && setsAt15 >= requiredSets) {
    recommendation = { level: "strong", message: WEIGHT_RECOMMENDATION_STRONG, context_note: null };
  } else if (firstSetReps >= 15) {
    recommendation = { level: "standard", message: WEIGHT_RECOMMENDATION_STANDARD, context_note: null };
  }
  return [summary, recommendation];
}

export async function getExerciseLastSessionMetadata(
  db: Db,
  workoutExerciseId: number,
  beforeSessionNumber: number,
) {
  return buildLastSessionMetadata(
    await getPreviousCompletedExerciseSets(db, workoutExerciseId, beforeSessionNumber),
  );
}

export type SaveSetRow = Record<string, unknown>;

/**
 * Upsert logged sets by set number (skipping rows explicitly marked not
 * done/logged), then delete sets above setCount when given (the user lowered
 * the set count). Safe to retry.
 */
export async function saveSets(
  db: Db,
  sessionId: number,
  workoutExerciseId: number,
  rows: SaveSetRow[],
  setCount: number | null = null,
): Promise<void> {
  for (const row of rows) {
    if (("done" in row && !row.done) || ("logged" in row && !row.logged)) continue;
    const setNumber = Math.trunc(Number(row.set_number));
    const weight = Number(row.weight);
    const reps = Math.trunc(Number(row.reps));
    const existing = await db.query<{ id: number }>(
      `SELECT id FROM sets
        WHERE session_id = $1 AND workout_exercise_id = $2 AND set_number = $3
        ORDER BY id LIMIT 1`,
      [sessionId, workoutExerciseId, setNumber],
    );
    if (existing.rows.length) {
      await db.query("UPDATE sets SET weight = $1, reps = $2 WHERE id = $3", [
        weight,
        reps,
        existing.rows[0].id,
      ]);
    } else {
      await db.query(
        `INSERT INTO sets (session_id, workout_exercise_id, set_number, weight, reps, logged_at)
         VALUES ($1, $2, $3, $4, $5, now())`,
        [sessionId, workoutExerciseId, setNumber, weight, reps],
      );
    }
  }
  if (setCount !== null) {
    await db.query(
      "DELETE FROM sets WHERE session_id = $1 AND workout_exercise_id = $2 AND set_number > $3",
      [sessionId, workoutExerciseId, setCount],
    );
  }
}

export interface DraftRow {
  set_number: number;
  weight: number;
  reps: number;
}

/** Store unlogged set values for an exercise; an empty list deletes the draft. */
export async function saveSetDraft(
  db: Db,
  sessionId: number,
  workoutExerciseId: number,
  rows: DraftRow[],
): Promise<void> {
  const existing = await db.query<{ id: number }>(
    `SELECT id FROM set_drafts WHERE session_id = $1 AND workout_exercise_id = $2 ORDER BY id LIMIT 1`,
    [sessionId, workoutExerciseId],
  );
  if (!rows.length) {
    if (existing.rows.length) {
      await db.query("DELETE FROM set_drafts WHERE id = $1", [existing.rows[0].id]);
    }
    return;
  }
  const payload = JSON.stringify(rows.map(({ set_number, weight, reps }) => ({ set_number, weight, reps })));
  if (existing.rows.length) {
    await db.query("UPDATE set_drafts SET payload = $1, updated_at = now() WHERE id = $2", [
      payload,
      existing.rows[0].id,
    ]);
  } else {
    await db.query(
      `INSERT INTO set_drafts (session_id, workout_exercise_id, payload, updated_at)
       VALUES ($1, $2, $3, now())`,
      [sessionId, workoutExerciseId, payload],
    );
  }
}

/** Batch-load draft rows for one session, keyed by workout_exercise_id. */
export async function getSetDraftsByWorkoutExercise(
  db: Db,
  sessionId: number,
  workoutExerciseIds: number[],
): Promise<Map<number, DraftRow[]>> {
  const result = new Map<number, DraftRow[]>();
  if (!workoutExerciseIds.length) return result;
  const { rows } = await db.query<{ workout_exercise_id: number; payload: string }>(
    `SELECT workout_exercise_id, payload FROM set_drafts
      WHERE session_id = $1 AND workout_exercise_id = ANY($2::int[])
      ORDER BY id`,
    [sessionId, workoutExerciseIds],
  );
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.payload) as DraftRow[];
      result.set(
        row.workout_exercise_id,
        parsed.map((d) => ({ set_number: Math.trunc(d.set_number), weight: Number(d.weight), reps: Math.trunc(d.reps) })),
      );
    } catch {
      continue;
    }
  }
  return result;
}

/** Save soreness (and the recovery days it implies), leaving pump/workload untouched. */
export async function saveSorenessOnly(
  db: Db,
  sessionId: number,
  muscleGroup: string,
  soreness: number,
  reportedRecoveryDays: number | null,
): Promise<void> {
  const days = await new ProgressionQueries(db).daysSinceLastTrained(muscleGroup);
  const recoveryDays = deriveRecoveryDays(soreness, days, reportedRecoveryDays);
  await db.query(
    `INSERT INTO feedback (session_id, muscle_group, soreness, recovery_days, created_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT ON CONSTRAINT uq_feedback_session_muscle
     DO UPDATE SET soreness = EXCLUDED.soreness, recovery_days = EXCLUDED.recovery_days`,
    [sessionId, muscleGroup, soreness, recoveryDays],
  );
}

/** Save full feedback for a muscle group (atomic upsert). */
export async function saveMuscleGroupFeedback(
  db: Db,
  sessionId: number,
  muscleGroup: string,
  soreness: number,
  pump: number,
  workload: number,
): Promise<void> {
  const days = await new ProgressionQueries(db).daysSinceLastTrained(muscleGroup);
  const recoveryDays = deriveRecoveryDays(soreness, days);
  // Keep the days reported with "Healed a while ago" unless the answer changed.
  await db.query(
    `INSERT INTO feedback (session_id, muscle_group, soreness, pump, workload, recovery_days, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT ON CONSTRAINT uq_feedback_session_muscle
     DO UPDATE SET soreness = EXCLUDED.soreness, pump = EXCLUDED.pump,
                   workload = EXCLUDED.workload,
                   recovery_days = CASE WHEN feedback.soreness = $7 AND EXCLUDED.soreness = $7
                                        THEN feedback.recovery_days ELSE EXCLUDED.recovery_days END`,
    [sessionId, muscleGroup, soreness, pump, workload, recoveryDays, SORENESS_HEALED_EARLY],
  );
}
