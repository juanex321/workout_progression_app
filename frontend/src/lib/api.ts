import type {
  SessionResponse,
  WorkoutDataResponse,
  SaveSetsRequest,
  SaveDraftRequest,
  FeedbackRequest,
  SorenessRequest,
} from "./types";

const BASE = "/api";

/** Shared key the API requires when NEXT_PUBLIC_APP_KEY is set (see src/proxy.ts). */
export const APP_KEY_HEADER = "x-app-key";
const APP_KEY = process.env.NEXT_PUBLIC_APP_KEY;

/** A response from the server with a non-2xx status. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`API error ${status}: ${body}`);
    this.name = "ApiError";
  }
}

/**
 * True when retrying later could succeed: no response at all (offline, DNS,
 * timeout) or a server-side failure. A 4xx means the request itself is wrong,
 * except 401: a missing or old app key is fixed by loading the current app,
 * so queued writes must wait for it, not be dropped.
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status >= 500 || [401, 408, 429].includes(error.status);
  }
  return true;
}

export async function fetchJSON<T>(
  url: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const { timeoutMs, headers, ...base } = init ?? {};
  const rest: RequestInit = {
    ...base,
    headers: APP_KEY ? { ...(headers as Record<string, string>), [APP_KEY_HEADER]: APP_KEY } : headers,
  };
  const controller = timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, controller ? { ...rest, signal: controller.signal } : rest);
    if (!res.ok) {
      throw new ApiError(res.status, await res.text());
    }
    return (await res.json()) as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function postJSON<T>(url: string, body: unknown, timeoutMs?: number): Promise<T> {
  return fetchJSON<T>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs,
  });
}

// Reads give up after this long so a weak signal falls back to the copy saved
// on the phone instead of spinning. Neon can take a few seconds to wake.
export const READ_TIMEOUT_MS = 10_000;
const FINISH_TIMEOUT_MS = 15_000;

export const api = {
  getCurrentWorkout(): Promise<WorkoutDataResponse> {
    return fetchJSON(`${BASE}/workout-data`, { timeoutMs: READ_TIMEOUT_MS });
  },

  getCurrentSession(): Promise<SessionResponse> {
    return fetchJSON(`${BASE}/sessions/current`, { timeoutMs: READ_TIMEOUT_MS });
  },

  getSessionByNumber(sessionNumber: number): Promise<SessionResponse> {
    return fetchJSON(`${BASE}/sessions/${sessionNumber}`, { timeoutMs: READ_TIMEOUT_MS });
  },

  getWorkoutData(sessionId: number): Promise<WorkoutDataResponse> {
    return fetchJSON(`${BASE}/workout-data?session_id=${sessionId}`, {
      timeoutMs: READ_TIMEOUT_MS,
    });
  },

  getWorkoutDataByNumber(sessionNumber: number): Promise<WorkoutDataResponse> {
    return fetchJSON(`${BASE}/workout-data?session_number=${sessionNumber}`, {
      timeoutMs: READ_TIMEOUT_MS,
    });
  },

  // Writes normally go through the offline outbox (lib/offline/outbox.ts),
  // which calls these endpoints itself; these stay for direct use.
  saveSets(req: SaveSetsRequest): Promise<{ status: string }> {
    return postJSON(`${BASE}/sets/save`, req);
  },

  saveDraft(req: SaveDraftRequest): Promise<{ status: string }> {
    return postJSON(`${BASE}/sets/draft`, req);
  },

  submitFeedback(req: FeedbackRequest): Promise<{ status: string }> {
    return postJSON(`${BASE}/feedback/muscle-group`, req);
  },

  saveSoreness(req: SorenessRequest): Promise<{ status: string }> {
    return postJSON(`${BASE}/feedback/soreness`, req);
  },

  completeSession(sessionId: number): Promise<SessionResponse> {
    // Safe to retry: completing an already completed session returns the next one.
    return fetchJSON(`${BASE}/sessions/${sessionId}/complete`, {
      method: "POST",
      timeoutMs: FINISH_TIMEOUT_MS,
    });
  },
};
