// Postgres access for the Next.js API. Server code only: never import from client components.

import { Pool, type PoolClient, types } from "pg";

// count(*) is int8: return numbers, not strings.
types.setTypeParser(20, (value) => parseInt(value, 10));
// timestamp without time zone / date: keep the database's text so no Node
// time-zone conversion can shift a day boundary.
types.setTypeParser(1114, (value) => value);
types.setTypeParser(1082, (value) => value);

export type Db = PoolClient;

let pool: Pool | undefined;

/** Accept pasted forms of DATABASE_URL (a `psql '...'` command, quotes, leading text). */
export function normalizeDatabaseUrl(raw: string): string {
  let url = raw.trim();
  if (url.toLowerCase().startsWith("psql ")) url = url.slice(5).trim();
  if ((url.startsWith("'") && url.endsWith("'")) || (url.startsWith('"') && url.endsWith('"'))) {
    url = url.slice(1, -1).trim();
  }
  const start = url.search(/postgres(ql)?:\/\//);
  if (start > 0) url = url.slice(start);
  // pg already treats prefer/require/verify-ca as verify-full and warns on every
  // cold start that this will change; saying verify-full keeps today's behaviour.
  return url.replace(/([?&]sslmode=)(prefer|require|verify-ca)(?=&|$)/i, "$1verify-full");
}

export function databaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? "";
  if (!raw.trim()) {
    throw new Error("DATABASE_URL is not set; the Next.js API needs the Neon connection string.");
  }
  return normalizeDatabaseUrl(raw);
}

function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: databaseUrl(),
      max: Number(process.env.DB_POOL_MAX ?? 3),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 15_000,
    });
  }
  return pool;
}

/** Close the pool (tests, scripts). */
export async function closePool(): Promise<void> {
  const current = pool;
  pool = undefined;
  if (current) await current.end();
}

async function connect(): Promise<PoolClient> {
  try {
    return await getPool().connect();
  } catch {
    // Neon may be waking from suspension: one short retry.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return getPool().connect();
  }
}

/** Run fn in one transaction; commit on success, roll back on error. */
export async function withTransaction<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** The lifter's time zone: training days follow their calendar, not UTC's. */
export function appTimeZone(): string {
  return process.env.APP_TIMEZONE || "America/New_York";
}

/** Today's date in APP_TIMEZONE as YYYY-MM-DD. */
export function localToday(now: Date = new Date(), timeZone: string = appTimeZone()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Whole days between two YYYY-MM-DD dates (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
