// Data contract shared with progression.py (gather_progression_context /
// recommend_from_context). Keys are snake_case to match the database columns
// and the Python-generated parity fixtures.

export interface FeedbackInput {
  soreness: number | null;
  recovery_days: number | null;
  pump: number | null;
  workload: number | null;
}

export interface LoggedSetInput {
  set_number: number;
  weight: number | null;
  reps: number | null;
}

export interface ProgressionContext {
  exercise_name: string;
  muscle_group: string | null;
  /** WorkoutExercise.target_sets as stored before this recommendation. */
  stored_target_sets: number | null;
  /** WorkoutExercise.target_reps as stored. */
  stored_target_reps: number | null;
  /** Total direct sets for this muscle in its last completed exposure; null if never trained. */
  last_muscle_total: number | null;
  /** Designated secondary (finisher) exercises for this muscle in this session. */
  secondary_count: number;
  /** This session's soreness answer for the muscle, if any. */
  today_feedback: FeedbackInput | null;
  /** Recent completed feedback (pump and workload set), most recent first, excluding this session. */
  recent_feedback: FeedbackInput[];
  /** Sets from this exercise's last completed session, ordered by set_number; null if none. */
  last_session_sets: LoggedSetInput[] | null;
}

export interface PlanRow {
  set_number: number;
  weight: number;
  reps: number;
  done: boolean;
}

export interface Recommendation {
  target_sets: number;
  rows: PlanRow[];
}
