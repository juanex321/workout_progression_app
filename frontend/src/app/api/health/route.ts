import { databaseUrl, withTransaction } from "@/server/db";

export const dynamic = "force-dynamic";

function sanitize(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}${parsed.pathname}`;
  } catch {
    return "<unavailable>";
  }
}

export async function GET() {
  try {
    await withTransaction((db) => db.query("SELECT 1"));
    return Response.json({
      status: "ok",
      api: "next",
      database: { source: "DATABASE_URL", engine: "postgresql", target: sanitize(databaseUrl()) },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ status: "error", api: "next", startup_error: message }, { status: 503 });
  }
}
