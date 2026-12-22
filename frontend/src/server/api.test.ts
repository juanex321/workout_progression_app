// Replays requests recorded from the retired FastAPI app (fixtures/api.json,
// now frozen) against the Next.js route handlers on a fresh Postgres database
// built by the migrations. Every response must still match the recording.
//
// Needs TEST_DATABASE_URL (a throwaway database whose name contains "test").
// CI provides one; locally the suite is skipped without it.

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixtures from "./fixtures/api.json";

const testUrl = process.env.TEST_DATABASE_URL ?? "";
const enabled = testUrl !== "" && new URL(testUrl).pathname.includes("test");

type Step =
  | { type: "sql"; sql: string }
  | {
      type: "request";
      method: string;
      path: string;
      body?: unknown;
      status: number;
      response?: unknown;
      compare?: string;
    };

type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

let routes: Record<string, Record<string, Handler>>;
let closePool: () => Promise<void>;

async function loadRoutes() {
  process.env.DATABASE_URL = testUrl;
  const db = await import("./db");
  closePool = db.closePool;
  routes = {
    "/api/workout-data": { GET: (await import("../app/api/workout-data/route")).GET },
    "/api/sessions/current": { GET: (await import("../app/api/sessions/current/route")).GET },
    "/api/sessions/[id]": { GET: (await import("../app/api/sessions/[id]/route")).GET },
    "/api/sessions/[id]/complete": { POST: (await import("../app/api/sessions/[id]/complete/route")).POST },
    "/api/sets/save": { POST: (await import("../app/api/sets/save/route")).POST },
    "/api/sets/draft": { POST: (await import("../app/api/sets/draft/route")).POST },
    "/api/feedback/muscle-group": { POST: (await import("../app/api/feedback/muscle-group/route")).POST },
    "/api/feedback/soreness": { POST: (await import("../app/api/feedback/soreness/route")).POST },
  } as Record<string, Record<string, Handler>>;
}

function route(path: string): { key: string; id: string } {
  const pathname = new URL(path, "http://test").pathname;
  if (routes[pathname]) return { key: pathname, id: "" };
  let match = pathname.match(/^\/api\/sessions\/([^/]+)\/complete$/);
  if (match) return { key: "/api/sessions/[id]/complete", id: match[1] };
  match = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (match) return { key: "/api/sessions/[id]", id: match[1] };
  throw new Error(`No route for ${path}`);
}

async function send(step: Extract<Step, { type: "request" }>) {
  const { key, id } = route(step.path);
  const handler = routes[key][step.method];
  const request = new Request(new URL(step.path, "http://test"), {
    method: step.method,
    headers: step.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: step.body === undefined ? undefined : JSON.stringify(step.body),
  });
  const response = await handler(request, { params: Promise.resolve({ id }) });
  return { status: response.status, json: await response.json() };
}

async function resetDatabase() {
  const client = new Client({ connectionString: testUrl });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE");
    await client.query("CREATE SCHEMA public");
    const { runMigrations } = await import("./migrate");
    // runMigrations only needs query(); a plain Client works.
    await runMigrations(client as never);
  } finally {
    await client.end();
  }
}

async function runSql(sql: string) {
  const client = new Client({ connectionString: testUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

describe.skipIf(!enabled)("Next.js API matches the recorded API behaviour", () => {
  beforeAll(loadRoutes);
  afterAll(async () => closePool?.());

  for (const scenario of fixtures.scenarios) {
    it(`${scenario.name} (${scenario.steps.length} steps)`, async () => {
      await resetDatabase();
      for (const [index, step] of (scenario.steps as Step[]).entries()) {
        if (step.type === "sql") {
          await runSql(step.sql);
          continue;
        }
        const label = `step ${index}: ${step.method} ${step.path}`;
        const { status, json } = await send(step);
        expect(status, label).toBe(step.status);
        if (step.compare === "status") continue;
        expect(json, label).toEqual(step.response);
        if (step.path.startsWith("/api/workout-data") && step.status === 200) {
          // Muscle groups are rendered in response order, so key order matters too.
          const keys = (o: unknown) => Object.keys((o as { muscle_groups: object }).muscle_groups);
          expect(keys(json), label).toEqual(keys(step.response));
        }
      }
    }, 120_000);
  }

  it("concurrent session requests create only one session", async () => {
    await resetDatabase();
    const current = () => send({ type: "request", method: "GET", path: "/api/sessions/current", status: 200 });
    const first = await Promise.all([current(), current(), current()]);
    const finish = () => send({ type: "request", method: "POST", path: "/api/sessions/1/complete", status: 200 });
    const next = await Promise.all([finish(), finish(), current()]);
    const ids = (rs: { json: unknown }[]) => new Set(rs.map((r) => (r.json as { session_id: number }).session_id));
    expect(ids(first).size).toBe(1);
    expect(ids(next.slice(0, 2)).size).toBe(1);
    const client = new Client({ connectionString: testUrl });
    await client.connect();
    try {
      const { rows } = await client.query("SELECT count(*)::int AS n FROM sessions");
      expect(rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  }, 120_000);

  it("feedback edit recomputes recovery days unless still 'Healed a while ago'", async () => {
    await resetDatabase();
    const { json } = await send({ type: "request", method: "GET", path: "/api/sessions/current", status: 200 });
    const session_id = (json as { session_id: number }).session_id;
    const post = (path: string, body: object) =>
      send({ type: "request", method: "POST", path, body: { session_id, ...body }, status: 200 });
    const recovery = async (mg: string) => {
      const client = new Client({ connectionString: testUrl });
      await client.connect();
      try {
        const { rows } = await client.query(
          "SELECT recovery_days FROM feedback WHERE session_id = $1 AND muscle_group = $2", [session_id, mg]);
        return rows[0].recovery_days;
      } finally {
        await client.end();
      }
    };
    const full = { pump: 2, workload: 2 };
    await post("/api/feedback/soreness", { muscle_group: "Chest", soreness: 1 });
    await post("/api/feedback/muscle-group", { muscle_group: "Chest", soreness: 2, ...full });
    expect(await recovery("Chest")).toBeNull();
    await post("/api/feedback/soreness", { muscle_group: "Back", soreness: 2, recovery_days: 3 });
    await post("/api/feedback/muscle-group", { muscle_group: "Back", soreness: 2, ...full });
    expect(await recovery("Back")).toBe(3);

    // Editing a completed session keeps its days unless the answer changed.
    await post("/api/feedback/soreness", { muscle_group: "Quads", soreness: 3 });
    await runSql(`UPDATE feedback SET recovery_days = 4 WHERE muscle_group = 'Quads'`);
    await send({ type: "request", method: "POST", path: `/api/sessions/${session_id}/complete`, status: 200 });
    await post("/api/feedback/muscle-group", { muscle_group: "Quads", soreness: 3, ...full });
    expect(await recovery("Quads")).toBe(4);
    await post("/api/feedback/muscle-group", { muscle_group: "Quads", soreness: 1, ...full });
    expect(await recovery("Quads")).toBe(0);
  }, 120_000);
});
