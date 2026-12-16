// Database queries behind a recommendation: the TypeScript port of the query
// helpers in progression.py and of gather_progression_context. Each query
// mirrors its Python counterpart; results are cached per request, as the
// Python code caches them per SQLAlchemy session.

import { appTimeZone, daysBetween, localToday, type Db } from "./db";
import { isFinisherName } from "@/lib/engine";
import type { FeedbackInput, LoggedSetInput, ProgressionContext } from "@/lib/engine";

export interface WorkoutExerciseRow {
  id: number;
  workout_id: number;
  exercise_id: number;
  order_index: number;
  target_sets: number;
  target_reps: number;
  exercise_name: string;
  muscle_group: string | null;
}

interface FeedbackRow extends FeedbackInput {
  id: number;
  session_id: number;
}

const FEEDBACK_COLUMNS = "f.id, f.session_id, f.soreness, f.recovery_days, f.pump, f.workload";

function toFeedbackInput(row: FeedbackRow | null): FeedbackInput | null {
  if (!row) return null;
  return {
    soreness: row.soreness,
    recovery_days: row.recovery_days,
    pump: row.pump,
    workload: row.workload,
  };
}

/** Per-request query cache, the equivalent of progression._session_cache. */
export class ProgressionQueries {
  private cache = new Map<string, Promise<unknown>>();

  constructor(private readonly db: Db) {}

  private memo<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.cache.has(key)) this.cache.set(key, load());
    return this.cache.get(key) as Promise<T>;
  }

  /** get_last_n_muscle_group_set_counts(n=1)[0]: total sets in the muscle's last completed exposure. */
  lastMuscleTotal(muscleGroup: string): Promise<number | null> {
    return this.memo(`muscle_total:${muscleGroup}`, async () => {
      const { rows } = await this.db.query<{ n: number }>(
        `SELECT s.id, count(st.id) AS n, s.session_number
           FROM sessions s
           JOIN sets st ON s.id = st.session_id
           JOIN workout_exercises we ON st.workout_exercise_id = we.id
           JOIN exercises e ON we.exercise_id = e.id
          WHERE e.muscle_group = $1 AND s.completed = 1
          GROUP BY s.id, s.session_number
          ORDER BY s.session_number DESC
          LIMIT 1`,
        [muscleGroup],
      );
      return rows.length ? Number(rows[0].n) : null;
    });
  }

  /** get_recent_muscle_group_feedback(limit=3): completed feedback with pump and workload, newest first. */
  recentFeedback(muscleGroup: string): Promise<FeedbackRow[]> {
    return this.memo(`recent_feedback:${muscleGroup}`, async () => {
      const { rows } = await this.db.query<FeedbackRow>(
        `SELECT ${FEEDBACK_COLUMNS}
           FROM feedback f
           JOIN sessions s ON f.session_id = s.id
          WHERE f.muscle_group = $1
            AND s.completed = 1
            AND f.pump IS NOT NULL
            AND f.workload IS NOT NULL
          ORDER BY f.created_at DESC, f.id DESC
          LIMIT 3`,
        [muscleGroup],
      );
      return rows;
    });
  }

  /** get_session_soreness_feedback: this session's soreness answer for the muscle. */
  sessionSoreness(muscleGroup: string, sessionId: number): Promise<FeedbackRow | null> {
    return this.memo(`session_soreness:${muscleGroup}:${sessionId}`, async () => {
      const { rows } = await this.db.query<FeedbackRow>(
        `SELECT ${FEEDBACK_COLUMNS}
           FROM feedback f
          WHERE f.session_id = $1 AND f.muscle_group = $2 AND f.soreness IS NOT NULL
          ORDER BY f.id
          LIMIT 1`,
        [sessionId, muscleGroup],
      );
      return rows[0] ?? null;
    });
  }

  /** get_days_since_last_trained: days from the muscle's last completed set to today, in APP_TIMEZONE. */
  daysSinceLastTrained(muscleGroup: string | null, today: string = localToday()): Promise<number | null> {
    if (!muscleGroup) return Promise.resolve(null);
    return this.memo(`days_since:${muscleGroup}:${today}`, async () => {
      // logged_at holds the database's now(), which is UTC.
      const { rows } = await this.db.query<{ last_day: string | null }>(
        `SELECT (max(st.logged_at) AT TIME ZONE 'UTC' AT TIME ZONE $2)::date::text AS last_day
           FROM sets st
           JOIN sessions s ON st.session_id = s.id
           JOIN workout_exercises we ON st.workout_exercise_id = we.id
           JOIN exercises e ON we.exercise_id = e.id
          WHERE e.muscle_group = $1 AND s.completed = 1`,
        [muscleGroup, appTimeZone()],
      );
      const lastDay = rows[0]?.last_day ?? null;
      return lastDay === null ? null : Math.max(0, daysBetween(lastDay, today));
    });
  }

  /** get_last_session_sets: this exercise's sets from its most recent completed session. */
  lastSessionSets(workoutExerciseId: number): Promise<LoggedSetInput[] | null> {
    return this.memo(`last_sets:${workoutExerciseId}`, async () => {
      const { rows } = await this.db.query<LoggedSetInput>(
        `SELECT st.set_number, st.weight, st.reps
           FROM sets st
           JOIN sessions s ON st.session_id = s.id
          WHERE st.workout_exercise_id = $1
            AND st.session_id IN (
              SELECT s2.id FROM sessions s2
               WHERE s2.completed = 1
                 AND EXISTS (SELECT 1 FROM sets x
                              WHERE x.session_id = s2.id AND x.workout_exercise_id = $1)
               ORDER BY s2.session_number DESC
               LIMIT 1)
          ORDER BY s.session_number DESC, st.set_number ASC`,
        [workoutExerciseId],
      );
      return rows.length ? rows : null;
    });
  }

  /** _muscle_secondary_count: designated finishers for this muscle in this session's exercises. */
  async secondaryCount(
    we: WorkoutExerciseRow,
    muscleGroup: string,
    sessionExerciseNames: string[],
  ): Promise<number> {
    if (!we.workout_id) return 0;
    const { rows } = await this.db.query<{ name: string | null }>(
      `SELECT e.name
         FROM exercises e
         JOIN workout_exercises we ON we.exercise_id = e.id
        WHERE we.workout_id = $1 AND e.muscle_group = $2 AND e.name = ANY($3::text[])`,
      [we.workout_id, muscleGroup, sessionExerciseNames],
    );
    return rows.filter((row) => isFinisherName(row.name)).length;
  }

  /** gather_progression_context: every database fact one recommendation needs. */
  async gatherContext(
    we: WorkoutExerciseRow,
    sessionExerciseNames: string[],
    sessionId: number | null,
  ): Promise<ProgressionContext> {
    const muscleGroup = we.muscle_group || null;
    const lastTotal = muscleGroup ? await this.lastMuscleTotal(muscleGroup) : null;

    let today: FeedbackRow | null = null;
    let recent: FeedbackRow[] = [];
    let secondaryCount = 0;
    if (muscleGroup && lastTotal !== null) {
      today = sessionId ? await this.sessionSoreness(muscleGroup, sessionId) : null;
      recent = (await this.recentFeedback(muscleGroup)).filter(
        (fb) => sessionId === null || fb.session_id !== sessionId,
      );
      secondaryCount = await this.secondaryCount(we, muscleGroup, sessionExerciseNames);
    }

    return {
      exercise_name: we.exercise_name ?? "",
      muscle_group: muscleGroup,
      stored_target_sets: we.target_sets,
      stored_target_reps: we.target_reps,
      last_muscle_total: lastTotal,
      secondary_count: secondaryCount,
      today_feedback: toFeedbackInput(today),
      recent_feedback: recent.map((fb) => toFeedbackInput(fb) as FeedbackInput),
      last_session_sets: await this.lastSessionSets(we.id),
    };
  }
}
