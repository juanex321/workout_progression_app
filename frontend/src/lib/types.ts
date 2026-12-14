export interface SetData {
  set_number: number;
  weight: number | null;
  reps: number | null;
  logged: boolean;
}

export interface RecommendedSet {
  set_number: number;
  weight: number;
  reps: number;
  done: boolean;
}

export interface LastSessionSummary {
  last_weight: number;
  avg_reps: number;
  first_set_reps: number;
  set_count: number;
  sets: {
    set_number: number;
    reps: number;
  }[];
}

export interface WeightRecommendation {
  level: "standard" | "strong";
  message: string;
  context_note: string | null;
}

export interface DraftSetRow {
  set_number: number;
  weight: number;
  reps: number;
}

export interface ExerciseData {
  we_id: number;
  name: string;
  muscle_group: string | null;
  order_idx: number;
  existing_sets: SetData[];
  recommendations: RecommendedSet[];
  is_finisher: boolean;
  target_sets: number;
  min_sets: number;
  max_sets: number | null;
  target_reps: number;
  last_session_summary: LastSessionSummary | null;
  weight_recommendation: WeightRecommendation | null;
  draft: DraftSetRow[] | null;
}

export interface MuscleGroupData {
  exercises: ExerciseData[];
  feedback_summary: string;
  feedback_exists: boolean;
  feedback_values: {
    soreness: number;
    pump: number;
    workload: number;
  } | null;
  soreness_value: number | null;
  recovery_days: number | null;
  days_since_last_trained: number | null;
}

export interface SessionResponse {
  session_id: number;
  session_number: number;
  rotation_index: number;
  completed: number;
  workout_id: number;
}

export interface WorkoutDataResponse {
  session_id: number;
  session_number: number;
  completed: number;
  rotation_index: number;
  muscle_groups: Record<string, MuscleGroupData>;
  /** Client only: served from the copy on the phone because the server was unreachable. */
  _offline?: boolean;
}

export interface SaveSetsRequest {
  session_id: number;
  workout_exercise_id: number;
  rows: {
    set_number: number;
    weight: number;
    reps: number;
    done: boolean;
  }[];
}

export interface FeedbackRequest {
  session_id: number;
  muscle_group: string;
  soreness: number;
  pump: number;
  workload: number;
}

export interface SorenessRequest {
  session_id: number;
  muscle_group: string;
  soreness: number;
  recovery_days?: number;
}

export interface SaveDraftRequest {
  session_id: number;
  workout_exercise_id: number;
  rows: DraftSetRow[];
}

export interface WorkoutSummary {
  headline: string;
  highlights: string[];
  watch: string[];
  next_time: string[];
}

export interface SummaryResponse {
  session_id: number;
  model: string;
  summary: WorkoutSummary;
}
