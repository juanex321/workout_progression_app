// Schema migrations: plain SQL files in ./migrations, applied in name order and
// recorded in schema_migrations, then the default program/exercise data.
// Run with `npm run migrate` (uses DATABASE_URL). Never called by the API.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Db } from "./db";
import { seedDefaultData } from "./seed";

const MIGRATIONS_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));
// Any constant: keeps two migrate runs from interleaving.
const LOCK_ID = 727_001;

export function migrationFiles(dir: string = MIGRATIONS_DIR): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

/** Apply pending migrations and seed; returns the names applied this run. */
export async function runMigrations(db: Db, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  await db.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await db.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name VARCHAR PRIMARY KEY,
         applied_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
       )`,
    );
    const done = new Set(
      (await db.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((row) => row.name),
    );
    const applied: string[] = [];
    for (const name of migrationFiles(dir)) {
      if (done.has(name)) continue;
      await db.query("BEGIN");
      try {
        await db.query(readFileSync(`${dir}/${name}`, "utf8"));
        await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw new Error(`Migration ${name} failed: ${(error as Error).message}`);
      }
      applied.push(name);
    }
    await seedDefaultData(db);
    return applied;
  } finally {
    await db.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}
