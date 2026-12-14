// Post-workout summary: condenses a finished session into compact facts and
// asks Claude for a short, encouraging recap. Next.js API only (no Python mirror).

import Anthropic from "@anthropic-ai/sdk";
import type { Db } from "./db";
import { HttpError } from "./http";
import { getPreviousCompletedExerciseSets, getSessionById } from "./services";
import { getWorkoutData } from "./workoutData";
import { PUMP_LABELS, SORENESS_LABELS, WORKLOAD_LABELS } from "@/lib/feedbackLabels";

export const SUMMARY_MODEL = "claude-opus-5-5";

export interface WorkoutSummary {
  headline: string;
  highlights: string[];
  watch: string[];
  next_time: string[];
}

interface SetFact {
  weight: number | null;
  reps: number | null;
}

export interface SessionFacts {
  session_number: number;
  muscle_groups: {
    name: string;
    soreness_before: string | null;
    days_until_soreness_cleared: number | null;
    pump: string | null;
    workload: string | null;
    exercises: {
      name: string;
      sets_today: SetFact[];
      sets_last_time: SetFact[] | null;
      ready_for_more_weight: boolean;
    }[];
  }[];
}

// Feedback values are 1-based indexes into the labels the app shows.
function label(scale: string[], value: number | null | undefined): string | null {
  return value ? (scale[value - 1] ?? String(value)) : null;
}

interface ExerciseData {
  we_id: number;
  name: string;
  existing_sets: { set_number: number; weight: number | null; reps: number | null }[];
  weight_recommendation: unknown;
}

/** Everything Claude needs about one completed session, and nothing else. */
export async function buildSessionFacts(db: Db, sessionId: number): Promise<SessionFacts> {
  const sess = await getSessionById(db, sessionId);
  if (!sess) throw new HttpError(404, `Session ${sessionId} not found`);
  if (!sess.completed) throw new HttpError(409, "Finish the session before asking for a summary");

  const data = await getWorkoutData(db, sessionId, null);
  const muscleGroups: SessionFacts["muscle_groups"] = [];
  for (const [name, mg] of Object.entries(data.muscle_groups)) {
    const exercises = [];
    for (const raw of mg.exercises) {
      const ex = raw as ExerciseData;
      if (!ex.existing_sets.length) continue;
      const previous = await getPreviousCompletedExerciseSets(db, ex.we_id, sess.session_number);
      exercises.push({
        name: ex.name,
        sets_today: ex.existing_sets.map((s) => ({ weight: s.weight, reps: s.reps })),
        sets_last_time: previous.length ? previous.map((s) => ({ weight: s.weight, reps: s.reps })) : null,
        // Same rule the app uses for its "add weight" hint, applied to today's sets.
        ready_for_more_weight: (ex.existing_sets[0]?.reps ?? 0) >= 15,
      });
    }
    if (!exercises.length) continue;
    muscleGroups.push({
      name,
      soreness_before: label(SORENESS_LABELS, mg.soreness_value),
      days_until_soreness_cleared: mg.recovery_days,
      pump: label(PUMP_LABELS, mg.feedback_values?.pump),
      workload: label(WORKLOAD_LABELS, mg.feedback_values?.workload),
      exercises,
    });
  }
  return { session_number: sess.session_number, muscle_groups: muscleGroups };
}

const SYSTEM_PROMPT = `You write the short recap a lifter reads on their phone right after finishing a gym session.

How their training works: every set is taken to failure. Each session the app aims for one more rep than last time at the same weight. The lifter decides when to add weight; the app suggests it once the first set reaches 15 reps. Set counts move by at most one per session based on soreness, pump and workload feedback. Soreness is answered before the session ("Never got sore" ... "I'm still sore"), pump and workload after it.

You get today's sets, the sets from the last time each exercise was done, and the feedback for each muscle group. Compare like with like: same exercise, same weight. A rep drop after a weight increase is expected, not a regression.

Write in second person, plain and specific, with real numbers ("Bench 60 kg: 12, 10, 9 vs 11, 10, 8 last time"). No hype, no emojis, no generic advice about sleep or nutrition, no medical advice. If there is nothing worth saying in a section, return an empty list for it.

- headline: one sentence, the single most important thing about today.
- highlights: up to 3 wins (rep PRs at the same weight, more total reps, a weight increase that held up).
- watch: up to 2 things to keep an eye on (reps dropping at the same weight, workload "Too much", still sore going in).
- next_time: up to 3 concrete targets for next time (which exercise is ready for more weight, which rep numbers to beat).`;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    highlights: { type: "array", items: { type: "string" } },
    watch: { type: "array", items: { type: "string" } },
    next_time: { type: "array", items: { type: "string" } },
  },
  required: ["headline", "highlights", "watch", "next_time"],
  additionalProperties: false,
} as const;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function parseSummary(text: string): WorkoutSummary {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) throw new Error("Summary is not an object");
  const { headline, highlights, watch, next_time } = parsed as Record<string, unknown>;
  if (typeof headline !== "string" || !isStringArray(highlights) || !isStringArray(watch) || !isStringArray(next_time)) {
    throw new Error("Summary does not match the schema");
  }
  return { headline, highlights, watch, next_time };
}

let client: Anthropic | null = null;

/** Tests swap in a fake client. */
export function setSummaryClient(fake: Anthropic | null) {
  client = fake;
}

export function summaryConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

export async function generateSummary(facts: SessionFacts): Promise<WorkoutSummary> {
  if (!summaryConfigured()) throw new HttpError(503, "Workout summaries are not set up (ANTHROPIC_API_KEY is missing)");
  client ??= new Anthropic({ timeout: 50_000, maxRetries: 1 });

  let response;
  try {
    response = await client.beta.messages.create({
      model: SUMMARY_MODEL,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SUMMARY_SCHEMA } },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: JSON.stringify(facts) }],
    });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) throw new HttpError(503, "Summary service is busy, try again shortly");
    if (error instanceof Anthropic.AuthenticationError) throw new HttpError(503, "Summary service key was rejected");
    if (error instanceof Anthropic.APIError) throw new HttpError(502, `Summary service error (${error.status ?? "network"})`);
    throw error;
  }

  if (response.stop_reason === "refusal") throw new HttpError(502, "The summary could not be written for this session");
  if (response.stop_reason === "max_tokens") throw new HttpError(502, "The summary was cut off, try again");
  const text = response.content.find((block) => block.type === "text");
  if (!text || text.type !== "text") throw new HttpError(502, "The summary came back empty");
  try {
    return parseSummary(text.text);
  } catch {
    throw new HttpError(502, "The summary came back in an unexpected shape");
  }
}
