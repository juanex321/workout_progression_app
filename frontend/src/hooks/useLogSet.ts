"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { queueWrite } from "@/lib/offline";
import type { SaveSetsRequest } from "@/lib/types";

/** Log sets: saved on the phone at once, sent to the server when there is signal. */
export function useLogSet() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: SaveSetsRequest) => {
      queueWrite(queryClient, { kind: "sets", body: data });
      return { status: "queued" };
    },
    networkMode: "always",
    retry: 0,
  });
}
