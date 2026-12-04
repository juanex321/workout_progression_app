// Replays requests recorded from the FastAPI app (scripts/generate_api_fixtures.py)
// against the Next.js route handlers on a fresh Postgres database. Every
// response must match the Python API exactly.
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
    for (const statement of fixtures.schema) await client.query(statement);
    const { seedDefaultData } = await import("./seed");
    // seedDefaultData only needs query(); a plain Client works.
    await seedDefaultData(client as never);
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

describe.skipIf(!enabled)("Next.js API matches the FastAPI app", () => {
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
});
