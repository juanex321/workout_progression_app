// Database queries behind a recommendation: gathers the history the pure
// engine in src/lib/engine needs. Results are cached per request.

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

type Rows<K, T> = Promise<Map<K, T>>;

function groupBy<K, R>(rows: R[], key: (row: R) => K): Map<K, R[]> {
  const out = new Map<K, R[]>();
  for (const row of rows) out.set(key(row), [...(out.get(key(row)) ?? []), row]);
  return out;
}

function feedbackRow(row: FeedbackRow): FeedbackRow {
  const { id, session_id, soreness, recovery_days, pump, workload } = row;
  return { id, session_id, soreness, recovery_days, pump, workload };
}

/**
 * Per-request query cache, the equivalent of progression._session_cache. Each
 * lookup is a batched query keyed by muscle group or workout exercise, so
 * prefetch() can load a whole workout in a few round-trips; single lookups run
 * the same SQL for one key.
 */
export class ProgressionQueries {
  private cache = new Map<string, Promise<unknown>>();

  constructor(private readonly db: Db) {}

  private many<K extends string | number, T>(
    prefix: string,
    keys: K[],
    fallback: T,
    load: (keys: K[]) => Rows<K, T>,
  ): Promise<unknown> {
    const missing = [...new Set(keys)].filter((k) => !this.cache.has(`${prefix}:${k}`));
    if (!missing.length) return Promise.resolve();
    const loaded = load(missing);
    for (const k of missing) {
      const value = loaded.then((m) => (m.has(k) ? (m.get(k) as T) : fallback));
      value.catch(() => undefined); // awaited by the caller; avoid unhandled rejections
      this.cache.set(`${prefix}:${k}`, value);
    }
    return loaded;
  }

  private one<K extends string | number, T>(
    prefix: string,
    key: K,
    fallback: T,
    load: (keys: K[]) => Rows<K, T>,
  ): Promise<T> {
    this.many(prefix, [key], fallback, load);
    return this.cache.get(`${prefix}:${key}`) as Promise<T>;
  }

  /** Load everything one workout's recommendations need in a few queries. */
  async prefetch(opts: {
    muscleGroups: string[];
    workoutExerciseIds: number[];
    workoutId: number;
    sessionExerciseNames: string[];
    sessionId: number;
    sessionNumber: number;
    daysSince: boolean;
  }): Promise<void> {
    const mg = opts.muscleGroups;
    const ids = opts.workoutExerciseIds;
    const today = localToday();
    await Promise.all([
      this.many("muscle_total", mg, null, (k) => this.loadMuscleTotals(k)),
      this.many("recent_feedback", mg, [], (k) => this.loadRecentFeedback(k)),
      this.many(`session_soreness:${opts.sessionId}`, mg, null, (k) => this.loadSessionSoreness(k, opts.sessionId)),
      opts.daysSince ? this.many(`days_since:${today}`, mg, null, (k) => this.loadDaysSince(k, today)) : null,
      this.many(`secondary:${opts.workoutId}:${opts.sessionExerciseNames.join("|")}`, mg, 0, (k) =>
        this.loadSecondaryCounts(k, opts.workoutId, opts.sessionExerciseNames)),
      this.many("last_sets", ids, null, (k) => this.loadLastSessionSets(k)),
      this.many(`prev_sets:${opts.sessionNumber}`, ids, [], (k) => this.loadPreviousSets(k, opts.sessionNumber)),
    ]);
  }

  /** get_last_n_muscle_group_set_counts(n=1)[0]: total sets in the muscle's last completed exposure. */
  lastMuscleTotal(muscleGroup: string): Promise<number | null> {
    return this.one("muscle_total", muscleGroup, null, (k) => this.loadMuscleTotals(k));
  }

  private async loadMuscleTotals(muscleGroups: string[]): Rows<string, number> {
    const { rows } = await this.db.query<{ muscle_group: string; n: number }>(
      `SELECT DISTINCT ON (e.muscle_group) e.muscle_group, count(st.id) AS n
         FROM sessions s
         JOIN sets st ON s.id = st.session_id
         JOIN workout_exercises we ON st.workout_exercise_id = we.id
         JOIN exercises e ON we.exercise_id = e.id
        WHERE e.muscle_group = ANY($1::text[]) AND s.completed = 1
        GROUP BY e.muscle_group, s.id, s.session_number
        ORDER BY e.muscle_group, s.session_number DESC`,
      [muscleGroups],
    );
    return new Map(rows.map((r) => [r.muscle_group, Number(r.n)]));
  }

  /** get_recent_muscle_group_feedback(limit=3): completed feedback with pump and workload, newest first. */
  recentFeedback(muscleGroup: string): Promise<FeedbackRow[]> {
    return this.one("recent_feedback", muscleGroup, [], (k) => this.loadRecentFeedback(k));
  }

  private async loadRecentFeedback(muscleGroups: string[]): Rows<string, FeedbackRow[]> {
    const { rows } = await this.db.query<FeedbackRow & { muscle_group: string }>(
      `SELECT * FROM (
         SELECT f.muscle_group, ${FEEDBACK_COLUMNS},
                row_number() OVER (PARTITION BY f.muscle_group ORDER BY f.created_at DESC, f.id DESC) AS rn
           FROM feedback f
           JOIN sessions s ON f.session_id = s.id
          WHERE f.muscle_group = ANY($1::text[])
            AND s.completed = 1
            AND f.pump IS NOT NULL
            AND f.workload IS NOT NULL) t
        WHERE rn <= 3
        ORDER BY muscle_group, rn`,
      [muscleGroups],
    );
    const grouped = groupBy(rows, (r) => r.muscle_group);
    return new Map([...grouped].map(([k, v]) => [k, v.map(feedbackRow)]));
  }

  /** get_session_soreness_feedback: this session's soreness answer for the muscle. */
  sessionSoreness(muscleGroup: string, sessionId: number): Promise<FeedbackRow | null> {
    return this.one(`session_soreness:${sessionId}`, muscleGroup, null, (k) => this.loadSessionSoreness(k, sessionId));
  }

  private async loadSessionSoreness(muscleGroups: string[], sessionId: number): Rows<string, FeedbackRow> {
    const { rows } = await this.db.query<FeedbackRow & { muscle_group: string }>(
      `SELECT DISTINCT ON (f.muscle_group) f.muscle_group, ${FEEDBACK_COLUMNS}
         FROM feedback f
        WHERE f.session_id = $1 AND f.muscle_group = ANY($2::text[]) AND f.soreness IS NOT NULL
        ORDER BY f.muscle_group, f.id`,
      [sessionId, muscleGroups],
    );
    return new Map(rows.map((r) => [r.muscle_group, feedbackRow(r)]));
  }

  /** get_days_since_last_trained: days from the muscle's last completed set to today, in APP_TIMEZONE. */
  daysSinceLastTrained(muscleGroup: string | null, today: string = localToday()): Promise<number | null> {
    if (!muscleGroup) return Promise.resolve(null);
    return this.one(`days_since:${today}`, muscleGroup, null, (k) => this.loadDaysSince(k, today));
  }

  private async loadDaysSince(muscleGroups: string[], today: string): Rows<string, number> {
    // logged_at holds the database's now(), which is UTC.
    const { rows } = await this.db.query<{ muscle_group: string; last_day: string | null }>(
      `SELECT e.muscle_group, (max(st.logged_at) AT TIME ZONE 'UTC' AT TIME ZONE $2)::date::text AS last_day
         FROM sets st
         JOIN sessions s ON st.session_id = s.id
         JOIN workout_exercises we ON st.workout_exercise_id = we.id
         JOIN exercises e ON we.exercise_id = e.id
        WHERE e.muscle_group = ANY($1::text[]) AND s.completed = 1
        GROUP BY e.muscle_group`,
      [muscleGroups, appTimeZone()],
    );
    return new Map(
      rows.filter((r) => r.last_day !== null)
        .map((r) => [r.muscle_group, Math.max(0, daysBetween(r.last_day as string, today))]),
    );
  }

  /** get_last_session_sets: this exercise's sets from its most recent completed session. */
  lastSessionSets(workoutExerciseId: number): Promise<LoggedSetInput[] | null> {
    return this.one("last_sets", workoutExerciseId, null, (k) => this.loadLastSessionSets(k));
  }

  private loadLastSessionSets(ids: number[]): Rows<number, LoggedSetInput[]> {
    return this.loadCompletedSets(ids, null);
  }

  /** Sets from this exercise's most recent completed session numbered below beforeSessionNumber. */
  previousCompletedSets(workoutExerciseId: number, beforeSessionNumber: number): Promise<LoggedSetInput[]> {
    return this.one(`prev_sets:${beforeSessionNumber}`, workoutExerciseId, [], (k) =>
      this.loadPreviousSets(k, beforeSessionNumber));
  }

  private loadPreviousSets(ids: number[], beforeSessionNumber: number): Rows<number, LoggedSetInput[]> {
    return this.loadCompletedSets(ids, beforeSessionNumber);
  }

  private async loadCompletedSets(ids: number[], before: number | null): Rows<number, LoggedSetInput[]> {
    const { rows } = await this.db.query<LoggedSetInput & { workout_exercise_id: number }>(
      `SELECT x.id AS workout_exercise_id, st.set_number, st.weight, st.reps
         FROM unnest($1::int[]) AS x(id)
         CROSS JOIN LATERAL (
           SELECT s.id FROM sessions s
            WHERE s.completed = 1
              AND ($2::int IS NULL OR s.session_number < $2::int)
              AND EXISTS (SELECT 1 FROM sets y WHERE y.session_id = s.id AND y.workout_exercise_id = x.id)
            ORDER BY s.session_number DESC
            LIMIT 1) last
         JOIN sets st ON st.session_id = last.id AND st.workout_exercise_id = x.id
        ORDER BY x.id, st.set_number ASC`,
      [ids, before],
    );
    const grouped = groupBy(rows, (r) => r.workout_exercise_id);
    return new Map([...grouped].map(([k, v]) => [k, v.map(({ set_number, weight, reps }) => ({ set_number, weight, reps }))]));
  }

  /** _muscle_secondary_count: designated finishers for this muscle in this session's exercises. */
  secondaryCount(
    we: WorkoutExerciseRow,
    muscleGroup: string,
    sessionExerciseNames: string[],
  ): Promise<number> {
    if (!we.workout_id) return Promise.resolve(0);
    return this.one(`secondary:${we.workout_id}:${sessionExerciseNames.join("|")}`, muscleGroup, 0, (k) =>
      this.loadSecondaryCounts(k, we.workout_id, sessionExerciseNames));
  }

  private async loadSecondaryCounts(muscleGroups: string[], workoutId: number, names: string[]): Rows<string, number> {
    const { rows } = await this.db.query<{ muscle_group: string; name: string | null }>(
      `SELECT e.muscle_group, e.name
         FROM exercises e
         JOIN workout_exercises we ON we.exercise_id = e.id
        WHERE we.workout_id = $1 AND e.muscle_group = ANY($2::text[]) AND e.name = ANY($3::text[])`,
      [workoutId, muscleGroups, names],
    );
    const counts = new Map<string, number>();
    for (const r of rows) {
      if (isFinisherName(r.name)) counts.set(r.muscle_group, (counts.get(r.muscle_group) ?? 0) + 1);
    }
    return counts;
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
