// Progression constants. Mirrors progression.py; parity is enforced by
// engine.test.ts against fixtures generated from the Python engine.

export const DEFAULT_BASE_WEIGHT = 50.0;
export const INITIAL_EXERCISE_WEIGHTS: Readonly<Record<string, number>> = {
  "Romanian Deadlift": 50.0,
};

export const MIN_SETS = 1;

// Minimum total direct sets per muscle exposure.
export const DEFAULT_VOLUME_MINIMUM = 3;
export const MUSCLE_VOLUME_MINIMUMS: Readonly<Record<string, number>> = {
  Chest: 4,
  Lats: 4,
  Quads: 4,
  Biceps: 4,
  Triceps: 4,
  Hamstrings: 3,
  Glutes: 3,
  Shoulders: 3,
};
export const MAIN_EXERCISE_SET_SHARE = 0.7;

export const MIN_TARGET_REPS = 8;
export const MAX_TARGET_REPS = 15;
export const DEFAULT_TARGET_REPS_FALLBACK = 10;

// Fatigue model: set N aims for target_reps - (N - 1), never below the floor.
export const FATIGUE_REP_DROP_PER_SET = 1;
export const MIN_REPS_FLOOR = 5;

// Secondary movements that receive the smaller share in a 70/30 split.
export const FINISHER_NAMES: ReadonlySet<string> = new Set([
  "Single-arm Chest Fly",
  "Straight-arm Pulldown",
  "Incline DB Curl",
  "Overhead Cable Extension",
]);

// Soreness answers, recorded at the start of a session about the previous exposure.
export const SORENESS_NEVER = 1; // "Never got sore"
export const SORENESS_HEALED_EARLY = 2; // "Healed a while ago" - asks how many days
export const SORENESS_ON_TIME = 3; // "Healed right on time"
export const SORENESS_STILL_SORE = 4; // "I'm still sore"

export const RECOVERY_FAST_DAYS = 1; // <=1 day on two exposures in a row -> +1 set
export const RECOVERY_SLOW_DAYS = 3; // >=3 days, or still sore -> -1 set today

export const WORKLOAD_HIGH = 4; // >=4 indicates too much volume
export const WORKLOAD_MANAGEABLE = 3;

// Thresholds for the human-readable feedback summary only.
export const SORENESS_HIGH = 4;
export const SORENESS_LOW = 2.0;
export const PUMP_LOW = 2.0;
export const PUMP_GOOD = 3.0;
export const WORKLOAD_LOW = 2.2;
