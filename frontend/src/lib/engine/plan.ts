// Session exercise rotation and defaults. TypeScript port of plan.py.

export const HAMSTRING_PUSH_EXERCISE = "Romanian Deadlift";
export const HAMSTRING_PULL_EXERCISE = "Leg Curl";

export const LEG_ROTATION = ["Quads", "Hamstrings", "Glutes"] as const;
export const QUAD_EXERCISE = "Leg Extension";
export const GLUTE_EXERCISE = "Hip Thrust";

export const PULL_MAIN_ROTATION = ["Lat Pulldown", "Cable Row"] as const;
export const PULL_SECONDARY = "Cable Curl";

// Shoulder exercises alternate each session for lateral-head variety.
export const SHOULDER_ROTATION = ["Dumbbell Lateral Raise", "Dumbbell Upright Row"] as const;

export const DEFAULT_TARGET_SETS = 4;
export const DEFAULT_TARGET_REPS = 10;

/** Starting set overrides (finishers start at one set). */
export const EXERCISE_DEFAULT_SETS: Readonly<Record<string, number>> = {
  "Single-arm Chest Fly": 1,
  "Straight-arm Pulldown": 1,
  "Incline DB Curl": 1,
  "Overhead Cable Extension": 1,
};

/** Rep target overrides; everything else starts at DEFAULT_TARGET_REPS. */
export const EXERCISE_DEFAULT_REPS: Readonly<Record<string, number>> = {
  "Dumbbell Lateral Raise": 12,
  "Dumbbell Upright Row": 12,
  "Cable Curl": 12,
  "Incline DB Curl": 12,
};

export const EXERCISE_MUSCLE_GROUPS: Readonly<Record<string, string>> = {
  "Leg Extension": "Quads",
  "Leg Curl": "Hamstrings",
  "Romanian Deadlift": "Hamstrings",
  "Hip Thrust": "Glutes",
  "Incline DB Bench Press": "Chest",
  "Single-arm Chest Fly": "Chest",
  "Lat Pulldown": "Lats",
  "Cable Row": "Lats",
  "Straight-arm Pulldown": "Lats",
  "Cable Tricep Pushdown": "Triceps",
  "Overhead Cable Extension": "Triceps",
  "Cable Curl": "Biceps",
  "Incline DB Curl": "Biceps",
  "Dumbbell Lateral Raise": "Shoulders",
  "Dumbbell Upright Row": "Shoulders",
};

/** Python-style modulo (non-negative for a positive divisor). */
function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** Build one workout from independent lower-, upper- and shoulder rotations. */
export function getSessionExercisesForFocus(
  legIndex: number,
  isPushDay: boolean,
  shoulderIndex: number,
): string[] {
  const legFocus = LEG_ROTATION[mod(legIndex, LEG_ROTATION.length)];
  let legExercise: string;
  if (legFocus === "Quads") legExercise = QUAD_EXERCISE;
  else if (legFocus === "Hamstrings") {
    legExercise = isPushDay ? HAMSTRING_PUSH_EXERCISE : HAMSTRING_PULL_EXERCISE;
  } else legExercise = GLUTE_EXERCISE;

  const upperBlock = isPushDay
    ? ["Incline DB Bench Press", "Single-arm Chest Fly", "Cable Tricep Pushdown", "Overhead Cable Extension"]
    : [
        PULL_MAIN_ROTATION[mod(Math.floor(shoulderIndex / 2), PULL_MAIN_ROTATION.length)],
        "Straight-arm Pulldown",
        PULL_SECONDARY,
        "Incline DB Curl",
      ];

  const shoulderExercise = SHOULDER_ROTATION[mod(shoulderIndex, SHOULDER_ROTATION.length)];
  return [legExercise, ...upperBlock, shoulderExercise];
}

/** Ordered exercise names for a 0-based training session index. */
export function getSessionExercises(sessionIndex: number): string[] {
  return getSessionExercisesForFocus(
    mod(sessionIndex, LEG_ROTATION.length),
    mod(sessionIndex, 2) === 0,
    sessionIndex,
  );
}
