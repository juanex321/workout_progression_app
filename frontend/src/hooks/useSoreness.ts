"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { queueWrite } from "@/lib/offline";
import type { SorenessRequest } from "@/lib/types";

/**
 * Save today's soreness. Queued like every write; once it reaches the server
 * the workout reloads, because the server adjusts the set counts from it.
 */
export function useSoreness(sessionId: number | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: SorenessRequest) => {
      queueWrite(queryClient, { kind: "soreness", body: { ...data, session_id: sessionId ?? data.session_id } });
      return { status: "queued" };
    },
    networkMode: "always",
    retry: 0,
  });
}
