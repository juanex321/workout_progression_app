"use client";
import { useState } from "react";
import { ApiError } from "@/lib/api";
import { useWorkoutSummary } from "@/hooks/useWorkoutSummary";

interface WorkoutSummaryCardProps {
  sessionId: number;
  sessionNumber: number;
  /** Generate right away (just finished) instead of waiting for a tap. */
  autoGenerate?: boolean;
  onDismiss?: () => void;
}

function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return "The summary needs a connection.";
  }
  if (error instanceof ApiError && error.status === 503) {
    return "Summaries aren't available right now.";
  }
  return "Couldn't write the summary.";
}

function Section({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  if (!items.length) return null;
  return (
    <div className="mt-3">
      <p className={`text-[11px] font-semibold uppercase tracking-[0.18em] ${tone}`}>{title}</p>
      <ul className="mt-1 space-y-1">
        {items.map((item) => (
          <li key={item} className="text-sm leading-snug text-zinc-200">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WorkoutSummaryCard({
  sessionId,
  sessionNumber,
  autoGenerate = false,
  onDismiss,
}: WorkoutSummaryCardProps) {
  const [generate, setGenerate] = useState(autoGenerate);
  const { data: summary, isFetching, error, refetch } = useWorkoutSummary(sessionId, generate);

  let body;
  if (summary) {
    body = (
      <>
        <p className="mt-1 text-base font-semibold leading-snug text-zinc-50">{summary.headline}</p>
        <Section title="Wins" items={summary.highlights} tone="text-emerald-300" />
        <Section title="Keep an eye on" items={summary.watch} tone="text-amber-300" />
        <Section title="Next time" items={summary.next_time} tone="text-sky-300" />
      </>
    );
  } else if (isFetching) {
    body = (
      <p className="mt-2 text-sm text-zinc-400" role="status">
        Writing your summary...
      </p>
    );
  } else if (error) {
    body = (
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="text-sm text-red-300">{errorMessage(error)}</p>
        <button
          type="button"
          onClick={() => refetch()}
          className="min-h-11 shrink-0 rounded-xl border border-white/15 bg-zinc-800 px-4 text-sm font-semibold text-zinc-100 active:bg-zinc-700"
        >
          Try again
        </button>
      </div>
    );
  } else if (summary === null) {
    body = (
      <button
        type="button"
        onClick={() => setGenerate(true)}
        className="mt-2 min-h-11 w-full rounded-xl border border-white/15 bg-zinc-800 px-4 text-sm font-semibold text-zinc-100 active:bg-zinc-700"
      >
        Summarize this session
      </button>
    );
  } else {
    return null;
  }

  return (
    <section className="mb-4 rounded-2xl border border-emerald-400/20 bg-emerald-500/5 p-4" aria-label="Session summary">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] uppercase tracking-[0.2em] text-zinc-500">Session {sessionNumber} summary</p>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close summary"
            className="-mr-2 -mt-2 h-9 w-9 rounded-xl text-lg text-zinc-400 active:bg-white/10"
          >
            &times;
          </button>
        )}
      </div>
      {body}
    </section>
  );
}
