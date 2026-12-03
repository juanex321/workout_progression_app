// Pure progression engine: a TypeScript port of the pure core of progression.py.
// Every set is trained to failure; sets move at most +/-1 per session from
// feedback, reps aim for last first-set reps + 1, and weight is carried forward.

import {
  DEFAULT_BASE_WEIGHT,
  DEFAULT_TARGET_REPS_FALLBACK,
  DEFAULT_VOLUME_MINIMUM,
  FATIGUE_REP_DROP_PER_SET,
  FINISHER_NAMES,
  INITIAL_EXERCISE_WEIGHTS,
  MAIN_EXERCISE_SET_SHARE,
  MAX_TARGET_REPS,
  MIN_REPS_FLOOR,
  MIN_SETS,
  MIN_TARGET_REPS,
  MUSCLE_VOLUME_MINIMUMS,
  PUMP_GOOD,
  PUMP_LOW,
  RECOVERY_FAST_DAYS,
  RECOVERY_SLOW_DAYS,
  SORENESS_HEALED_EARLY,
  SORENESS_HIGH,
  SORENESS_LOW,
  SORENESS_NEVER,
  SORENESS_ON_TIME,
  SORENESS_STILL_SORE,
  WORKLOAD_HIGH,
  WORKLOAD_LOW,
  WORKLOAD_MANAGEABLE,
} from "./constants";
import { round1, roundHalfEven } from "./pyRound";
import type {
  FeedbackInput,
  LoggedSetInput,
  PlanRow,
  ProgressionContext,
  Recommendation,
} from "./types";

type FeedbackScores = Pick<FeedbackInput, "soreness" | "pump" | "workload">;
type RecoveryFeedback = Pick<FeedbackInput, "soreness" | "recovery_days">;
type AdjustmentFeedback = Pick<FeedbackInput, "soreness" | "recovery_days" | "workload">;

/** Python's `value or fallback` for nullable numbers (0 and null fall back). */
function or(value: number | null | undefined, fallback: number): number {
  return value ? value : fallback;
}

export function isFinisherName(name: string | null | undefined): boolean {
  return FINISHER_NAMES.has((name ?? "").trim());
}

export function getMuscleVolumeMinimum(muscleGroup: string | null): number {
  if (!muscleGroup) return DEFAULT_VOLUME_MINIMUM;
  return MUSCLE_VOLUME_MINIMUMS[muscleGroup] ?? DEFAULT_VOLUME_MINIMUM;
}

/**
 * Turn a soreness answer into days-until-recovered. Only "Healed a while ago"
 * takes reported days; it is clamped to fit inside the gap since last trained.
 */
export function deriveRecoveryDays(
  soreness: number | null,
  daysSinceLastTrained: number | null,
  reportedDays: number | null = null,
): number | null {
  if (soreness === SORENESS_NEVER) return 0;
  if (soreness === SORENESS_HEALED_EARLY) {
    if (daysSinceLastTrained === null) return reportedDays;
    const latest = Math.max(1, daysSinceLastTrained - 1);
    if (reportedDays === null) return latest === 1 ? 1 : null;
    return Math.max(1, Math.min(Math.trunc(reportedDays), latest));
  }
  if (soreness === SORENESS_ON_TIME || soreness === SORENESS_STILL_SORE) {
    // Sore for (at least) the whole gap.
    return daysSinceLastTrained;
  }
  return null;
}

function feedbackRecoveryDays(fb: RecoveryFeedback): number | null {
  if (fb.recovery_days !== null) return fb.recovery_days;
  // Rows saved before recovery_days existed: only "never sore" is unambiguous.
  return fb.soreness === SORENESS_NEVER ? 0 : null;
}

function recoveredFast(fb: RecoveryFeedback | null | undefined): boolean {
  if (!fb || fb.soreness === SORENESS_STILL_SORE) return false;
  const days = feedbackRecoveryDays(fb);
  return days !== null && days <= RECOVERY_FAST_DAYS;
}

function recoveredSlow(fb: RecoveryFeedback | null | undefined): boolean {
  if (!fb) return false;
  if (fb.soreness === SORENESS_STILL_SORE) return true;
  const days = feedbackRecoveryDays(fb);
  return days !== null && days >= RECOVERY_SLOW_DAYS;
}

/**
 * Set adjustment direction for a muscle's session:
 *   -1 if still sore today or recovery took RECOVERY_SLOW_DAYS or more
 *   -1 if workload was high on the last two exposures (or on average)
 *   +1 if recovery was fast today and on the previous exposure, with manageable workload
 *    0 otherwise
 */
export function feedbackAdjustment(
  today: AdjustmentFeedback | null,
  recent: readonly AdjustmentFeedback[],
): -1 | 0 | 1 {
  const recentTwo = recent.slice(0, 2);

  if (recoveredSlow(today)) return -1;

  // Repeated workload 4+ means the current dose is already costly enough.
  if (recentTwo.length >= 2 && recentTwo.every((f) => or(f.workload, 0) >= WORKLOAD_HIGH)) {
    return -1;
  }
  if (recent.length > 0) {
    const average = recent.reduce((sum, f) => sum + or(f.workload, 0), 0) / recent.length;
    if (average >= WORKLOAD_HIGH) return -1;
  }

  // Two fast recoveries in a row with manageable workload -> room to grow.
  if (
    recoveredFast(today) &&
    recentTwo.length > 0 &&
    recoveredFast(recentTwo[0]) &&
    recentTwo.every((f) => or(f.workload, 0) <= WORKLOAD_MANAGEABLE)
  ) {
    return 1;
  }

  return 0;
}

/** Human-readable summary of recent soreness/pump/workload for UI display. */
export function feedbackSummary(feedback: readonly FeedbackScores[]): string {
  if (feedback.length === 0) return "No recent feedback";

  const avg = (pick: (f: FeedbackScores) => number | null) =>
    feedback.reduce((sum, f) => sum + or(pick(f), 0), 0) / feedback.length;
  const avgS = avg((f) => f.soreness);
  const avgP = avg((f) => f.pump);
  const avgW = avg((f) => f.workload);

  const parts: string[] = [];
  if (avgS >= SORENESS_HIGH) parts.push("High soreness");
  else if (avgS <= SORENESS_LOW) parts.push("Low soreness");

  if (avgP >= PUMP_GOOD) parts.push("Good pump");
  else if (avgP <= PUMP_LOW) parts.push("Low pump");

  if (avgW >= WORKLOAD_HIGH) parts.push("High workload");
  else if (avgW <= WORKLOAD_LOW) parts.push("Low workload");

  if (parts.length === 0) parts.push("Moderate levels");
  return parts.join(", ");
}

/** This exercise's share of a muscle total, split about 70/30 main/secondary. */
export function allocateMuscleSets(
  totalSets: number,
  secondaryCount: number,
  finisher: boolean,
): number {
  if (secondaryCount === 0) return Math.max(MIN_SETS, Math.trunc(totalSets));

  const total = Math.max(Math.trunc(totalSets), secondaryCount + 1);
  let mainSets = Math.trunc(total * MAIN_EXERCISE_SET_SHARE + 0.5);
  mainSets = Math.max(MIN_SETS, Math.min(mainSets, total - secondaryCount));
  const secondarySets = total - mainSets;

  if (finisher) return Math.max(MIN_SETS, roundHalfEven(secondarySets / secondaryCount));
  return mainSets;
}

/**
 * Target sets for this exercise today:
 * A) anchor to the muscle's last exposure total (stored start without history),
 * B) move at most +/-1 from it, never below the muscle minimum,
 * C) direction from feedback; then split across main/secondary exercises.
 */
export function targetSetsFromContext(ctx: ProgressionContext): number {
  if (ctx.last_muscle_total === null) {
    return Math.max(MIN_SETS, Math.trunc(or(ctx.stored_target_sets, MIN_SETS)));
  }
  const adjustment = ctx.muscle_group
    ? feedbackAdjustment(ctx.today_feedback, ctx.recent_feedback)
    : 0;
  const targetTotal = Math.max(
    getMuscleVolumeMinimum(ctx.muscle_group),
    ctx.last_muscle_total + adjustment,
  );
  return allocateMuscleSets(targetTotal, ctx.secondary_count, isFinisherName(ctx.exercise_name));
}

/** Last session's first-set reps + 1, clamped to [MIN_TARGET_REPS, MAX_TARGET_REPS]. */
export function targetRepsFrom(
  storedTargetReps: number | null,
  lastSets: readonly LoggedSetInput[] | null,
): number {
  if (!lastSets || lastSets.length === 0) {
    return or(storedTargetReps, DEFAULT_TARGET_REPS_FALLBACK);
  }
  const firstSet = lastSets.reduce((min, s) => (s.set_number < min.set_number ? s : min));
  const lastReps = Math.trunc(or(firstSet.reps, DEFAULT_TARGET_REPS_FALLBACK));
  return Math.max(Math.min(lastReps + 1, MAX_TARGET_REPS), MIN_TARGET_REPS);
}

/** Carry the last weight forward and apply the fatigue model to each set. */
export function buildPlanRows(
  targetSets: number,
  targetReps: number,
  lastSets: readonly LoggedSetInput[] | null,
  exerciseName: string,
): PlanRow[] {
  const nextWeight =
    !lastSets || lastSets.length === 0
      ? (INITIAL_EXERCISE_WEIGHTS[exerciseName] ?? DEFAULT_BASE_WEIGHT)
      : or(lastSets[0].weight, DEFAULT_BASE_WEIGHT);

  const rows: PlanRow[] = [];
  for (let i = 1; i <= Math.trunc(targetSets); i++) {
    const fatiguedReps = targetReps - (i - 1) * FATIGUE_REP_DROP_PER_SET;
    rows.push({
      set_number: i,
      weight: round1(nextWeight),
      reps: Math.trunc(Math.max(fatiguedReps, MIN_REPS_FLOOR)),
      done: false,
    });
  }
  return rows;
}

/** Full recommendation for one exercise from its gathered context. */
export function recommendFromContext(ctx: ProgressionContext): Recommendation {
  const lastSets = ctx.last_session_sets && ctx.last_session_sets.length > 0 ? ctx.last_session_sets : null;
  const targetSets = targetSetsFromContext(ctx);
  const targetReps = targetRepsFrom(ctx.stored_target_reps, lastSets);
  return {
    target_sets: Math.trunc(targetSets),
    rows: buildPlanRows(targetSets, targetReps, lastSets, ctx.exercise_name),
  };
}
