// Post-workout summary: response parsing, the Claude request, and the facts
// built from the database (the last part needs TEST_DATABASE_URL, like api.test.ts).

import type Anthropic from "@anthropic-ai/sdk";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import fixtures from "./fixtures/api.json";
import { HttpError } from "./http";
import { generateSummary, parseSummary, setSummaryClient, SUMMARY_MODEL, type SessionFacts } from "./summary";

const SUMMARY = {
  headline: "Bench went up a rep on every set.",
  highlights: ["Bench 60 kg: 12, 10, 9 vs 11, 9, 8 last time"],
  watch: [],
  next_time: ["Beat 12 reps on the first bench set"],
};

const FACTS: SessionFacts = {
  session_number: 2,
  muscle_groups: [
    {
      name: "Chest",
      soreness_before: "Healed right on time",
      days_until_soreness_cleared: 2,
      pump: "Good",
      workload: "Just right",
      exercises: [
        {
          name: "Bench Press",
          sets_today: [{ weight: 60, reps: 12 }],
          sets_last_time: [{ weight: 60, reps: 11 }],
          ready_for_more_weight: false,
        },
      ],
    },
  ],
};

function fakeClient(response: Partial<Anthropic.Beta.BetaMessage>) {
  const calls: unknown[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: unknown) => {
          calls.push(params);
          return { stop_reason: "end_turn", content: [], ...response };
        },
      },
    },
  };
  setSummaryClient(client as unknown as Anthropic);
  return calls;
}

describe("parseSummary", () => {
  it("accepts the schema", () => {
    expect(parseSummary(JSON.stringify(SUMMARY))).toEqual(SUMMARY);
  });

  it("rejects anything else", () => {
    expect(() => parseSummary("not json")).toThrow();
    expect(() => parseSummary(JSON.stringify({ ...SUMMARY, watch: "none" }))).toThrow();
    expect(() => parseSummary(JSON.stringify({ highlights: [], watch: [], next_time: [] }))).toThrow();
  });
});

describe("generateSummary", () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = "test-key";
  });
  afterEach(() => setSummaryClient(null));
  afterAll(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
  });

  it("sends the session facts and returns the parsed summary", async () => {
    const calls = fakeClient({ content: [{ type: "text", text: JSON.stringify(SUMMARY), citations: null }] });
    await expect(generateSummary(FACTS)).resolves.toEqual(SUMMARY);

    const params = calls[0] as Record<string, unknown>;
    expect(params.model).toBe(SUMMARY_MODEL);
    expect(params.fallbacks).toBe("default");
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(params.output_config).toMatchObject({ format: { type: "json_schema" } });
    expect(params.messages).toEqual([{ role: "user", content: JSON.stringify(FACTS) }]);
  });

  it("turns a refusal into a 502", async () => {
    fakeClient({ stop_reason: "refusal", content: [] });
    await expect(generateSummary(FACTS)).rejects.toMatchObject({ status: 502 });
  });

  it("turns malformed output into a 502", async () => {
    fakeClient({ content: [{ type: "text", text: "{\"headline\": 1}", citations: null }] });
    await expect(generateSummary(FACTS)).rejects.toBeInstanceOf(HttpError);
  });

  it("is a 503 without an API key", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    await expect(generateSummary(FACTS)).rejects.toMatchObject({ status: 503 });
    process.env.ANTHROPIC_API_KEY = "test-key";
  });
});

const testUrl = process.env.TEST_DATABASE_URL ?? "";
const dbEnabled = testUrl !== "" && new URL(testUrl).pathname.includes("test");

type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

interface Exercise {
  we_id: number;
  name: string;
}
interface WorkoutData {
  session_id: number;
  session_number: number;
  muscle_groups: Record<string, { exercises: Exercise[] }>;
}

describe.skipIf(!dbEnabled)("buildSessionFacts", () => {
  let closePool: () => Promise<void>;
  let buildSessionFacts: typeof import("./summary").buildSessionFacts;
  let withTransaction: typeof import("./db").withTransaction;
  let routes: { workoutData: Handler; complete: Handler; saveSets: Handler; feedback: Handler };

  beforeAll(async () => {
    process.env.DATABASE_URL = testUrl;
    const db = await import("./db");
    closePool = db.closePool;
    withTransaction = db.withTransaction;
    buildSessionFacts = (await import("./summary")).buildSessionFacts;
    routes = {
      workoutData: (await import("../app/api/workout-data/route")).GET as Handler,
      complete: (await import("../app/api/sessions/[id]/complete/route")).POST as Handler,
      saveSets: (await import("../app/api/sets/save/route")).POST as Handler,
      feedback: (await import("../app/api/feedback/muscle-group/route")).POST as Handler,
    };

    const client = new Client({ connectionString: testUrl });
    await client.connect();
    try {
      await client.query("DROP SCHEMA public CASCADE");
      await client.query("CREATE SCHEMA public");
      for (const statement of fixtures.schema) await client.query(statement);
      const { seedDefaultData } = await import("./seed");
      await seedDefaultData(client as never);
    } finally {
      await client.end();
    }
  });
  afterAll(async () => closePool?.());

  const call = async (handler: Handler, url: string, body?: unknown, id = "") => {
    const response = await handler(
      new Request(new URL(url, "http://test"), {
        method: body === undefined ? "GET" : "POST",
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    );
    return response.json();
  };

  const facts = (sessionId: number) => withTransaction((db) => buildSessionFacts(db, sessionId));

  /** Log every exercise at 50 kg (reps from `reps`) and finish with feedback. */
  async function train(reps: number[]): Promise<WorkoutData> {
    const data = (await call(routes.workoutData, "/api/workout-data")) as WorkoutData;
    for (const [muscleGroup, mg] of Object.entries(data.muscle_groups)) {
      for (const ex of mg.exercises) {
        await call(routes.saveSets, "/api/sets/save", {
          session_id: data.session_id,
          workout_exercise_id: ex.we_id,
          rows: reps.map((r, i) => ({ set_number: i + 1, weight: 50, reps: r, done: true })),
        });
      }
      await call(routes.feedback, "/api/feedback/muscle-group", {
        session_id: data.session_id,
        muscle_group: muscleGroup,
        soreness: 3,
        pump: 3,
        workload: 5,
      });
    }
    return data;
  }

  it("refuses a session that is not finished", async () => {
    const data = (await call(routes.workoutData, "/api/workout-data")) as WorkoutData;
    await expect(facts(data.session_id)).rejects.toMatchObject({ status: 409 });
  });

  it("collects today's sets, last time's sets and feedback labels", async () => {
    const first = await train([10, 9]);
    await call(routes.complete, `/api/sessions/${first.session_id}/complete`, {}, String(first.session_id));
    const firstFacts = await facts(first.session_id);
    expect(firstFacts.session_number).toBe(first.session_number);
    expect(firstFacts.muscle_groups.map((mg) => mg.name)).toEqual(Object.keys(first.muscle_groups));
    const firstExercise = firstFacts.muscle_groups[0].exercises[0];
    expect(firstExercise.sets_today).toEqual([
      { weight: 50, reps: 10 },
      { weight: 50, reps: 9 },
    ]);
    expect(firstExercise.sets_last_time).toBeNull();
    expect(firstFacts.muscle_groups[0]).toMatchObject({ pump: "Good", workload: "Too much" });

    // Exercises rotate, so keep training until one comes back.
    const lastSets = new Map(
      firstFacts.muscle_groups.flatMap((mg) => mg.exercises.map((ex) => [ex.name, ex.sets_today] as const)),
    );
    let checked = 0;
    for (let round = 0; round < 6 && checked === 0; round++) {
      const reps = [15, 12 - round];
      const data = await train(reps);
      await call(routes.complete, `/api/sessions/${data.session_id}/complete`, {}, String(data.session_id));
      for (const ex of (await facts(data.session_id)).muscle_groups.flatMap((mg) => mg.exercises)) {
        if (lastSets.has(ex.name)) {
          expect(ex.sets_last_time, ex.name).toEqual(lastSets.get(ex.name));
          expect(ex.ready_for_more_weight).toBe(true);
          checked++;
        } else {
          expect(ex.sets_last_time, ex.name).toBeNull();
        }
        lastSets.set(ex.name, ex.sets_today);
      }
    }
    expect(checked).toBeGreaterThan(0);
  }, 60_000);
});
