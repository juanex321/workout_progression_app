import { describe, expect, it } from "vitest";

import fixtures from "./fixtures/progression.json";
import {
  allocateMuscleSets,
  deriveRecoveryDays,
  feedbackAdjustment,
  feedbackSummary,
  getSessionExercises,
  recommendFromContext,
  round1,
} from "./index";
import type { FeedbackInput, ProgressionContext, Recommendation } from "./types";

// Fixtures were recorded from the retired Python engine and are now frozen
// regression cases. Change one only when a progression rule changes on purpose.

describe("matches the recorded progression rules", () => {
  it("deriveRecoveryDays", () => {
    for (const { args, expected } of fixtures.derive_recovery_days) {
      const [soreness, days, reported] = args as (number | null)[];
      expect(deriveRecoveryDays(soreness, days, reported), JSON.stringify(args)).toBe(expected);
    }
  });

  it("allocateMuscleSets", () => {
    for (const { args, expected } of fixtures.allocate_muscle_sets) {
      const [total, secondary, finisher] = args as [number, number, boolean];
      expect(allocateMuscleSets(total, secondary, finisher), JSON.stringify(args)).toBe(expected);
    }
  });

  it("feedbackAdjustment", () => {
    for (const { today, recent, expected } of fixtures.feedback_adjustment) {
      const result = feedbackAdjustment(today as FeedbackInput | null, recent as FeedbackInput[]);
      expect(result, JSON.stringify({ today, recent })).toBe(expected);
    }
  });

  it("feedbackSummary", () => {
    for (const { feedback, expected } of fixtures.feedback_summary) {
      expect(feedbackSummary(feedback as FeedbackInput[]), JSON.stringify(feedback)).toBe(expected);
    }
  });

  it("getSessionExercises", () => {
    for (const { session_index, expected } of fixtures.session_exercises) {
      expect(getSessionExercises(session_index)).toEqual(expected);
    }
  });

  it("round1 matches Python round(x, 1)", () => {
    for (const { value, expected } of fixtures.round_one_decimal) {
      expect(round1(value), String(value)).toBe(expected);
    }
  });

  it(`recommendFromContext over ${fixtures.recommendations.length} simulated sessions`, () => {
    for (const { context, expected } of fixtures.recommendations) {
      const result = recommendFromContext(context as ProgressionContext);
      expect(result, JSON.stringify(context)).toEqual(expected as Recommendation);
    }
  });
});

describe("engine behaviour", () => {
  const base: ProgressionContext = {
    exercise_name: "Cable Curl",
    muscle_group: "Biceps",
    stored_target_sets: 4,
    stored_target_reps: 12,
    last_muscle_total: 6,
    secondary_count: 0,
    today_feedback: null,
    recent_feedback: [],
    last_session_sets: [
      { set_number: 1, weight: 22.5, reps: 11 },
      { set_number: 2, weight: 22.5, reps: 10 },
    ],
  };

  it("adds one rep to last session's first set and carries the weight", () => {
    const { rows } = recommendFromContext(base);
    expect(rows[0]).toEqual({ set_number: 1, weight: 22.5, reps: 12, done: false });
    expect(rows.map((r) => r.reps)).toEqual([12, 11, 10, 9, 8, 7]);
  });

  it("drops one set when still sore", () => {
    const sore = { soreness: 4, recovery_days: 3, pump: null, workload: null };
    expect(recommendFromContext({ ...base, today_feedback: sore }).target_sets).toBe(5);
  });

  it("never goes below the muscle minimum", () => {
    const sore = { soreness: 4, recovery_days: 3, pump: null, workload: null };
    const ctx = { ...base, last_muscle_total: 4, today_feedback: sore };
    expect(recommendFromContext(ctx).target_sets).toBe(4);
  });

  it("uses the stored prescription without history", () => {
    const ctx = { ...base, last_muscle_total: null, last_session_sets: null };
    const result = recommendFromContext(ctx);
    expect(result.target_sets).toBe(4);
    expect(result.rows[0]).toEqual({ set_number: 1, weight: 50, reps: 12, done: false });
  });
});
