"use client";

import { useEffect, useRef, useState } from "react";
import { REST_SECONDS, restAlert, stopRest, useRestTimer } from "@/lib/restTimer";

export function RestTimer() {
  const timer = useRestTimer();
  const [now, setNow] = useState(() => Date.now());
  const alerted = useRef<number | null>(null);

  useEffect(() => {
    if (!timer) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [timer]);

  const left = timer ? REST_SECONDS - Math.floor(Math.max(0, now - timer.startedAt) / 1000) : REST_SECONDS;

  useEffect(() => {
    if (timer && left <= 0 && alerted.current !== timer.startedAt) {
      alerted.current = timer.startedAt;
      restAlert();
    }
  }, [timer, left]);

  if (!timer) return null;
  const over = left <= 0;

  return (
    <div
      role="timer"
      aria-live="polite"
      className={`fixed inset-x-0 bottom-0 z-50 border-t px-4 py-3 ${
        over ? "border-amber-500/50 bg-amber-950" : "border-zinc-700 bg-zinc-900"
      }`}
    >
      <div className="mx-auto flex max-w-2xl items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-zinc-400">{timer.label} · rest pause</p>
          <p className={`text-2xl font-bold tabular-nums ${over ? "text-amber-400" : "text-zinc-100"}`}>
            {over ? `Go! +${-left}s` : `${left}s`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => stopRest()}
          className="rounded-md px-3 py-2 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
