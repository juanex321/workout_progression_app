"use client";
import { useState, useCallback, useEffect, useRef } from "react";
import type { MuscleGroupData } from "@/lib/types";
import { ExerciseSets } from "./ExerciseSets";
import { FeedbackForm } from "./FeedbackForm";
import { FeedbackSummary } from "./FeedbackSummary";
import { SorenessSelector } from "./SorenessSelector";
import { useSoreness } from "@/hooks/useSoreness";
import { getDraft, saveDraftSoreness } from "@/lib/draft";
import { startRest, stopRest } from "@/lib/restTimer";

type FeedbackValues = { soreness: number; pump: number; workload: number };

export function muscleGroupAnchorId(muscleGroup: string): string {
  return `mg-${muscleGroup.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

interface MuscleGroupCardProps {
  muscleGroup: string;
  data: MuscleGroupData;
  sessionId: number;
  sessionCompleted: boolean;
}

export function MuscleGroupCard({
  muscleGroup,
  data,
  sessionId,
  sessionCompleted,
}: MuscleGroupCardProps) {
  const [loggedMap, setLoggedMap] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    for (const ex of data.exercises) {
      initial[ex.we_id] =
        ex.existing_sets.length > 0 &&
        ex.existing_sets.length >= Math.max(ex.recommendations.length, 1);
    }
    return initial;
  });

  const [localSoreness, setLocalSoreness] = useState<number | null>(() => {
    if (data.soreness_value !== null && data.soreness_value !== undefined) return null;
    const draft = getDraft(sessionId);
    return draft?.soreness[muscleGroup] ?? null;
  });
  const [feedbackValues, setFeedbackValues] = useState<FeedbackValues | null>(
    data.feedback_values
  );
  const [feedbackComplete, setFeedbackComplete] = useState(data.feedback_exists);
  const [collapsed, setCollapsed] = useState(sessionCompleted || data.feedback_exists);
  const saveSoreness = useSoreness(sessionId);
  const sorenessRef = useRef<HTMLDivElement>(null);
  const [sorenessNudge, setSorenessNudge] = useState(false);
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (nudgeTimer.current) clearTimeout(nudgeTimer.current);
  }, []);

  // Log is blocked until recovery is picked; point the user at the question
  // instead of leaving them tapping a dead button.
  const handleLockedLogAttempt = useCallback(() => {
    sorenessRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setSorenessNudge(true);
    if (nudgeTimer.current) clearTimeout(nudgeTimer.current);
    nudgeTimer.current = setTimeout(() => setSorenessNudge(false), 1600);
  }, []);

  const effectiveSoreness = localSoreness ?? data.soreness_value;

  const handleSorenessChange = useCallback(
    (v: number, recoveryDays?: number) => {
      setLocalSoreness(v);
      saveDraftSoreness(sessionId, muscleGroup, v);
      saveSoreness.mutate({
        session_id: sessionId,
        muscle_group: muscleGroup,
        soreness: v,
        recovery_days: recoveryDays,
      });
    },
    [sessionId, muscleGroup, saveSoreness]
  );

  const handleAllLogged = useCallback((weId: number, allLogged: boolean) => {
    setLoggedMap((prev) => (prev[weId] === allLogged ? prev : { ...prev, [weId]: allLogged }));
  }, []);

  const handleFeedbackSaved = useCallback((values: FeedbackValues) => {
    setFeedbackValues(values);
    setFeedbackComplete(true);
    setCollapsed(true);
  }, [setCollapsed]);

  const allSetsLogged =
    data.exercises.length > 0 && Object.values(loggedMap).every(Boolean);
  useEffect(() => {
    if (allSetsLogged) stopRest(muscleGroup);
  }, [allSetsLogged, muscleGroup]);
  useEffect(() => () => stopRest(muscleGroup), [muscleGroup]);
  const handleSetLogged = useCallback(() => startRest(muscleGroup), [muscleGroup]);

  const showFeedback = allSetsLogged || feedbackComplete || sessionCompleted;
  const sorenessLocked = effectiveSoreness === null && !sessionCompleted && !feedbackComplete;
  const canCollapse = feedbackComplete || sessionCompleted;
  const hasRecentFeedback =
    !!data.feedback_summary && data.feedback_summary !== "No recent feedback";
  const loggedExerciseCount = Object.values(loggedMap).filter(Boolean).length;

  return (
    <section
      id={muscleGroupAnchorId(muscleGroup)}
      className="mb-5 scroll-mt-4 overflow-hidden rounded-[28px] border border-zinc-700 bg-zinc-950/90 shadow-[0_18px_50px_rgba(0,0,0,0.38)] backdrop-blur transition-all">
      <button
        type="button"
        onClick={() => canCollapse && setCollapsed((prev) => !prev)}
        className={`w-full px-5 py-4 text-left ${canCollapse ? "cursor-pointer" : "cursor-default"}`}
        aria-expanded={!collapsed}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-bold tracking-tight text-zinc-50">
                {muscleGroup}
              </h2>
            </div>
            <p className="mt-1 text-sm text-zinc-500">
              {feedbackComplete || sessionCompleted
                ? `${loggedExerciseCount}/${data.exercises.length} exercises complete · feedback saved`
                : allSetsLogged
                  ? "All sets complete · feedback ready"
                  : `${loggedExerciseCount}/${data.exercises.length} exercises complete`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canCollapse && (
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-black/25 text-zinc-300">
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  className={`h-4 w-4 transition-transform ${collapsed ? "" : "rotate-180"}`}
                  aria-hidden="true"
                >
                  <path
                    d="M5 7.5L10 12.5L15 7.5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            )}
          </div>
        </div>
      </button>

      {!collapsed && (
        <>
          <div className="space-y-5 border-t border-white/8 px-2.5 py-4 sm:px-4 sm:py-5">
            {hasRecentFeedback && (
              <p className="rounded-xl border border-white/8 bg-black/20 px-3 py-2 text-xs text-zinc-300">
                <span className="text-zinc-500">Last feedback:</span> {data.feedback_summary}
              </p>
            )}
            {!feedbackComplete && (
              <div ref={sorenessRef} className="scroll-mt-4">
                <SorenessSelector
                  muscleGroup={muscleGroup}
                  value={effectiveSoreness}
                  recoveryDays={data.recovery_days}
                  daysSinceLastTrained={data.days_since_last_trained}
                  onChange={handleSorenessChange}
                  disabled={sessionCompleted}
                  highlight={sorenessNudge && sorenessLocked}
                />
              </div>
            )}

            {data.exercises.map((exercise) => (
              <ExerciseSets
                key={exercise.we_id}
                exercise={exercise}
                sessionId={sessionId}
                disabled={sessionCompleted}
                sorenessLocked={sorenessLocked}
                onLockedLogAttempt={handleLockedLogAttempt}
                onAllLogged={(allLogged) => handleAllLogged(exercise.we_id, allLogged)}
                onSetLogged={handleSetLogged}
              />
            ))}
          </div>

          {showFeedback && (
            <div className="px-4 pb-4">
              {feedbackComplete && feedbackValues ? (
                <FeedbackSummary
                  muscleGroup={muscleGroup}
                  values={feedbackValues}
                  sessionId={sessionId}
                  disabled={sessionCompleted}
                  onSaved={handleFeedbackSaved}
                />
              ) : !sessionCompleted ? (
                <FeedbackForm
                  muscleGroup={muscleGroup}
                  sessionId={sessionId}
                  initialSoreness={effectiveSoreness ?? undefined}
                  onSaved={handleFeedbackSaved}
                />
              ) : null}
            </div>
          )}
        </>
      )}
    </section>
  );
}
