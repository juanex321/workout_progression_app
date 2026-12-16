"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { getOutbox, getSnapshot, workoutQueryKey } from "@/lib/offline";

/** Thrown when sets or feedback are still waiting for a signal. */
export class PendingWritesError extends Error {
  constructor(readonly pending: number) {
    super(`${pending} change${pending === 1 ? "" : "s"} still waiting for signal`);
    this.name = "PendingWritesError";
  }
}

/**
 * Finishing needs the server (it starts the next session), and everything
 * logged in this session has to be there first: send the outbox, then finish.
 */
export function useFinishWorkout() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (sessionId: number) => {
      const outbox = getOutbox();
      await outbox.flush();
      const pending = outbox.pending(sessionId).length;
      if (pending > 0) throw new PendingWritesError(pending);
      return api.completeSession(sessionId);
    },
    networkMode: "always",
    retry: 0,
    onSuccess: (_next, sessionId) => {
      getSnapshot().clear(sessionId);
      queryClient.invalidateQueries({ queryKey: ["current-session"] });
      queryClient.invalidateQueries({ queryKey: workoutQueryKey(sessionId) });
      queryClient.invalidateQueries({ queryKey: ["workout-data-v2"] });
    },
  });
}
