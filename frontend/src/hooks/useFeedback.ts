"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { queueWrite } from "@/lib/offline";
import type { FeedbackRequest } from "@/lib/types";

/** Save end-of-muscle feedback. Queued like every write. */
export function useFeedback(sessionId: number | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: FeedbackRequest) => {
      queueWrite(queryClient, { kind: "feedback", body: { ...data, session_id: sessionId ?? data.session_id } });
      return { status: "queued" };
    },
    networkMode: "always",
    retry: 0,
  });
}
