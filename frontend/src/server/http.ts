// Small HTTP helpers for route handlers: error bodies in the {"detail": ...} shape the frontend expects
// and request validation.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown,
  ) {
    super(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
}

function validationError(location: (string | number)[], message: string): HttpError {
  return new HttpError(422, [{ loc: location, msg: message, type: "value_error" }]);
}

/**
 * Postgres errors that retrying can never fix (bad data, a missing session or
 * exercise) get a 4xx so the offline outbox drops them instead of retrying
 * forever. Unique violations (23505) stay 500: they come from insert races
 * and succeed on retry.
 */
function permanentDbErrorStatus(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return null;
  if (code.startsWith("22")) return 422;
  if (code.startsWith("23") && code !== "23505") return 409;
  return null;
}

/** Wrap a handler so HttpErrors become JSON responses and anything else a 500. */
export async function handle(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(await fn());
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ detail: error.detail }, { status: error.status });
    }
    const status = permanentDbErrorStatus(error);
    if (status !== null) {
      console.error(error);
      return Response.json({ detail: (error as Error).message }, { status });
    }
    console.error(error);
    return Response.json({ detail: "Internal Server Error" }, { status: 500 });
  }
}

const INT_PATTERN = /^[+-]?\d+$/;

function parseIntLike(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && INT_PATTERN.test(value.trim())) return parseInt(value, 10);
  return null;
}

/** A required integer path parameter. */
export function intParam(name: string, value: string): number {
  const parsed = parseIntLike(value);
  if (parsed === null) throw validationError(["path", name], "Input should be a valid integer");
  return parsed;
}

/** An optional integer query parameter (null when absent). */
export function optionalIntQuery(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null) return null;
  const parsed = parseIntLike(raw);
  if (parsed === null) throw validationError(["query", name], "Input should be a valid integer");
  return parsed;
}

export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw validationError(["body"], "Input should be a valid JSON object");
}

export function requireInt(body: Record<string, unknown>, field: string): number {
  const parsed = parseIntLike(body[field]);
  if (parsed === null) throw validationError(["body", field], "Input should be a valid integer");
  return parsed;
}

export function optionalInt(body: Record<string, unknown>, field: string): number | null {
  if (body[field] === undefined || body[field] === null) return null;
  return requireInt(body, field);
}

export function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string") throw validationError(["body", field], "Input should be a valid string");
  return value;
}

export function requireNumber(value: unknown, location: (string | number)[]): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  throw validationError(location, "Input should be a valid number");
}

export function requireArray(body: Record<string, unknown>, field: string): unknown[] {
  const value = body[field];
  if (!Array.isArray(value)) throw validationError(["body", field], "Input should be a valid list");
  return value;
}

export function requireObject(value: unknown, location: (string | number)[]): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  throw validationError(location, "Input should be a valid dictionary");
}

/** value, or a 422 when it is outside [min, max]. */
export function inRange(value: number, location: (string | number)[], min: number, max = Infinity): number {
  if (value < min) throw validationError(location, `Input should be greater than or equal to ${min}`);
  if (value > max) throw validationError(location, `Input should be less than or equal to ${max}`);
  return value;
}

/** A set row's set_number (>= 1), weight (>= 0) and reps (>= 0). */
export function requireSetRow(row: Record<string, unknown>, location: (string | number)[]) {
  const int = (field: string) => {
    const parsed = parseIntLike(row[field]);
    if (parsed === null) throw validationError([...location, field], "Input should be a valid integer");
    return parsed;
  };
  return {
    set_number: inRange(int("set_number"), [...location, "set_number"], 1),
    weight: inRange(requireNumber(row.weight, [...location, "weight"]), [...location, "weight"], 0),
    reps: inRange(int("reps"), [...location, "reps"], 0),
  };
}
