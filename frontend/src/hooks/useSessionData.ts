"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { loadWorkoutOffline, workoutQueryKey } from "@/lib/offline";
import type { WorkoutDataResponse } from "@/lib/types";

// While showing the copy saved on the phone, keep trying the server.
const OFFLINE_REFETCH_MS = 20_000;

function offlineRefetch(data: WorkoutDataResponse | undefined): number | false {
  return data?._offline ? OFFLINE_REFETCH_MS : false;
}

export function useSessionData(sessionId: number | null) {
  return useQuery({
    queryKey: workoutQueryKey(sessionId),
    queryFn: () => loadWorkoutOffline(() => api.getWorkoutData(sessionId!), sessionId),
    enabled: !!sessionId,
    staleTime: Infinity, // Load once and hold locally during a session
    // The bootstrap request already populates this cache. Do not fetch it twice.
    refetchOnMount: true,
    gcTime: 10 * 60 * 1000,
    // Run the query function even with no signal: it falls back to the phone.
    networkMode: "always",
    refetchInterval: (query) => offlineRefetch(query.state.data),
  });
}

export function useCurrentSession() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["current-session"],
    queryFn: async () => {
      const workout = await loadWorkoutOffline(() => api.getCurrentWorkout(), null);
      queryClient.setQueryData(workoutQueryKey(workout.session_id), workout);
      return workout;
    },
    staleTime: 30_000,
    networkMode: "always",
    refetchInterval: (query) => offlineRefetch(query.state.data),
  });
}
