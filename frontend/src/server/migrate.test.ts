// The migrations build a working schema and are safe to re-run (needs TEST_DATABASE_URL).

import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { migrationFiles, runMigrations } from "./migrate";

const testUrl = process.env.TEST_DATABASE_URL ?? "";
const enabled = testUrl !== "" && new URL(testUrl).pathname.includes("test");

describe.skipIf(!enabled)("runMigrations", () => {
  it("applies every file once, then does nothing", async () => {
    const client = new Client({ connectionString: testUrl });
    await client.connect();
    try {
      await client.query("DROP SCHEMA public CASCADE");
      await client.query("CREATE SCHEMA public");

      expect(await runMigrations(client as never)).toEqual(migrationFiles());
      expect(await runMigrations(client as never)).toEqual([]);

      // Seeded once, not twice.
      const counts = await client.query<{ programs: number; workouts: number }>(
        "SELECT (SELECT count(*) FROM programs)::int AS programs, (SELECT count(*) FROM workouts)::int AS workouts",
      );
      expect(counts.rows[0]).toEqual({ programs: 1, workouts: 1 });
    } finally {
      await client.end();
    }
  });
});
