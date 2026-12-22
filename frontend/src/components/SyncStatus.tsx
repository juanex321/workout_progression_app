"use client";
import { useSyncExternalStore } from "react";
import { getOutbox, type OutboxState } from "@/lib/offline";

const IDLE: OutboxState = { pending: 0, syncing: false, offline: false, rejected: 0 };

function useOutboxState(): OutboxState {
  const outbox = getOutbox();
  return useSyncExternalStore(outbox.subscribe, outbox.getState, () => IDLE);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Shows whether everything logged has reached the server. Hidden when it has.
 * Nothing here blocks logging: changes wait on the phone until they go through.
 */
export function SyncStatus({ showingSavedCopy }: { showingSavedCopy?: boolean }) {
  const state = useOutboxState();
  const outbox = getOutbox();

  const rejected = state.rejected > 0 && (
    <div role="alert" className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-xs text-red-200">
      <span>
        The server refused {plural(state.rejected, "change")}. Reload to see what was saved.
      </span>
      <span className="flex shrink-0 gap-3">
        <button
          type="button"
          onClick={() => {
            outbox.clearRejected();
            window.location.reload();
          }}
          className="underline"
        >
          Reload
        </button>
        <button type="button" onClick={() => outbox.clearRejected()} className="underline">
          Dismiss
        </button>
      </span>
    </div>
  );

  return (
    <>
      {rejected}
      <SyncBanner state={state} outbox={outbox} showingSavedCopy={showingSavedCopy} />
    </>
  );
}

function SyncBanner({
  state,
  outbox,
  showingSavedCopy,
}: {
  state: ReturnType<typeof useOutboxState>;
  outbox: ReturnType<typeof getOutbox>;
  showingSavedCopy?: boolean;
}) {
  if (state.pending > 0) {
    const waiting = plural(state.pending, "change");
    return (
      <div role="status" className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
        <span>
          {state.syncing
            ? `Syncing ${waiting}...`
            : `No connection. ${waiting} saved on this phone, will sync automatically.`}
        </span>
        {!state.syncing && (
          <button type="button" onClick={() => outbox.nudge()} className="shrink-0 underline">
            Retry
          </button>
        )}
      </div>
    );
  }

  if (showingSavedCopy) {
    return (
      <div role="status" className="mb-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-zinc-300">
        No connection. Showing the workout saved on this phone; you can keep logging.
      </div>
    );
  }

  return null;
}
