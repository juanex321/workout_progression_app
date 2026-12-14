"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { queueWrite } from "@/lib/offline";
import type { SaveDraftRequest } from "@/lib/types";

/**
 * Background autosave for in-progress (not yet logged) set values. localStorage
 * is still the fast path for the same browser; this gives unlogged edits a
 * server-side backup for a cleared browser or a different device. Goes through
 * the outbox, where only the newest draft per exercise is kept.
 */
export function useSaveDraft() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: SaveDraftRequest) => {
      queueWrite(queryClient, { kind: "draft", body: data });
      return { status: "queued" };
    },
    networkMode: "always",
    retry: 0,
  });
}
