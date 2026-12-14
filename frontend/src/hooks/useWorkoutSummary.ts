"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { WorkoutSummary } from "@/lib/types";

// Summaries cost a model call, so each one is generated once and kept on the phone.
const STORAGE_PREFIX = "workout_summary_v1:";

export function readCachedSummary(sessionId: number): WorkoutSummary | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + sessionId);
    return raw ? (JSON.parse(raw) as WorkoutSummary) : undefined;
  } catch {
    return undefined;
  }
}

function cacheSummary(sessionId: number, summary: WorkoutSummary) {
  try {
    localStorage.setItem(STORAGE_PREFIX + sessionId, JSON.stringify(summary));
  } catch {
    // Storage full or blocked: the summary still shows, it just isn't kept.
  }
}

/**
 * The summary for a finished session. Always shows one already kept on the
 * phone; only asks the server for a new one when `generate` is true.
 * Resolves to null when there is none yet and `generate` is false.
 */
export function useWorkoutSummary(sessionId: number, generate: boolean) {
  return useQuery({
    queryKey: ["workoutSummary", sessionId, generate],
    queryFn: async (): Promise<WorkoutSummary | null> => {
      const cached = readCachedSummary(sessionId);
      if (cached || !generate) return cached ?? null;
      const { summary } = await api.getSummary(sessionId);
      cacheSummary(sessionId, summary);
      return summary;
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 0,
    // Fail straight away with no signal (shows "needs a connection") instead of pausing silently.
    networkMode: "always",
  });
}
