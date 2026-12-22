"use client";
import { useState, useCallback, useEffect, useRef } from "react";
import type { DraftSetRow, ExerciseData } from "@/lib/types";
import { SetRow } from "./SetRow";
import { SetCounter } from "./SetCounter";
import { useLogSet } from "@/hooks/useLogSet";
import { useSaveDraft } from "@/hooks/useSaveDraft";

interface DraftSet {
  set_number: number;
  weight: number;
  reps: number;
  logged: boolean;
  saveError?: boolean;
  repsCarriedFromLastSession?: boolean;
  repsManuallyEdited?: boolean;
}

const MIN_USER_SETS = 1;

function draftStorageKey(sessionId: number, weId: number): string {
  return `draft_sets_${sessionId}_${weId}`;
}

function loadDraft(sessionId: number, weId: number): DraftSet[] | null {
  try {
    const raw = localStorage.getItem(draftStorageKey(sessionId, weId));
    if (!raw) return null;
    return JSON.parse(raw) as DraftSet[];
  } catch {
    return null;
  }
}

function saveDraft(sessionId: number, weId: number, sets: DraftSet[]): void {
  try {
    localStorage.setItem(draftStorageKey(sessionId, weId), JSON.stringify(sets));
  } catch {
    // Storage full or unavailable; ignore.
  }
}

function clearDraft(sessionId: number, weId: number): void {
  try {
    localStorage.removeItem(draftStorageKey(sessionId, weId));
  } catch {
    // Ignore.
  }
}

// Fallback source when there's no local draft — e.g. localStorage was
// cleared, or this session is being resumed on a different device.
function draftFromServer(rows: DraftSetRow[] | null): DraftSet[] | null {
  if (!rows || rows.length === 0) return null;
  return rows.map((row) => ({
    set_number: row.set_number,
    weight: row.weight,
    reps: row.reps,
    logged: false,
  }));
}

interface ExerciseSetsProps {
  exercise: ExerciseData;
  sessionId: number;
  disabled: boolean;
  sorenessLocked?: boolean;
  onLockedLogAttempt?: () => void;
  onAllLogged?: (allLogged: boolean) => void;
  onSetLogged?: () => void;
}

export function ExerciseSets({
  exercise,
  sessionId,
  disabled,
  sorenessLocked,
  onLockedLogAttempt,
  onSetLogged,
  onAllLogged,
}: ExerciseSetsProps) {
  const formatWeight = (value: number): string =>
    Number.isInteger(value) ? `${value}` : value.toFixed(1);

  const initSets = (): DraftSet[] => {
    const cached = loadDraft(sessionId, exercise.we_id) ?? draftFromServer(exercise.draft);
    const priorRepsBySet = new Map(
      (exercise.last_session_summary?.sets ?? []).map((setRow) => [
        setRow.set_number,
        setRow.reps,
      ])
    );
    const recommendedRepsBySet = new Map(
      exercise.recommendations.map((recommendation) => [
        recommendation.set_number,
        recommendation.reps,
      ])
    );
    const existingMap = new Map<number, DraftSet>(
      exercise.existing_sets.map((setRow) => [
        setRow.set_number,
        {
          set_number: setRow.set_number,
          weight: setRow.weight ?? 0,
          reps: setRow.reps ?? 0,
          logged: true,
        } satisfies DraftSet,
      ])
    );

    const mergedRecommendations: DraftSet[] = exercise.recommendations.map((recommendation) => {
      const existing = existingMap.get(recommendation.set_number);
      const priorReps =
        recommendation.set_number > 1
          ? priorRepsBySet.get(recommendation.set_number)
          : undefined;
      return (
        existing ?? {
          set_number: recommendation.set_number,
          weight: recommendation.weight,
          reps: priorReps ?? recommendation.reps,
          logged: false,
          repsCarriedFromLastSession: priorReps !== undefined,
          repsManuallyEdited: false,
        }
      );
    });

    const recommendationNumbers = new Set(
      exercise.recommendations.map((recommendation) => recommendation.set_number)
    );
    const extraLoggedSets: DraftSet[] = exercise.existing_sets
      .filter((setRow) => !recommendationNumbers.has(setRow.set_number))
      .map((setRow) => ({
        set_number: setRow.set_number,
        weight: setRow.weight ?? 0,
        reps: setRow.reps ?? 0,
        logged: true,
      }));

    const baseSets: DraftSet[] =
      mergedRecommendations.length > 0
        ? [...mergedRecommendations, ...extraLoggedSets].sort(
            (a, b) => a.set_number - b.set_number
          )
        : exercise.existing_sets.length > 0
          ? exercise.existing_sets.map((setRow) => ({
              set_number: setRow.set_number,
              weight: setRow.weight ?? 0,
              reps: setRow.reps ?? 0,
              logged: true,
            }))
          : exercise.recommendations.map((recommendation) => ({
              set_number: recommendation.set_number,
              weight: recommendation.weight,
              reps: recommendation.reps,
              logged: false,
            }));

    if (!cached || cached.length === 0) {
      return baseSets;
    }

    const cachedPlannedCount = Math.max(
      ...cached.map((setRow) => setRow.set_number)
    );
    const highestLoggedSet = Math.max(
      0,
      ...exercise.existing_sets.map((setRow) => setRow.set_number)
    );
    // Until a set is logged, follow the current recommendation; a draft saved
    // under an older plan should not cap or pad the set count.
    const followRecommendation = highestLoggedSet === 0 && exercise.recommendations.length > 0;
    const effectivePlannedCount = followRecommendation
      ? exercise.recommendations.length
      : Math.max(cachedPlannedCount, highestLoggedSet);
    const plannedBaseSets = baseSets.filter(
      (setRow) => setRow.logged || setRow.set_number <= effectivePlannedCount
    );
    const cachedMap = new Map(cached.map((setRow) => [setRow.set_number, setRow]));
    const mergedWithDraft = plannedBaseSets.map((setRow) => {
      const draftSet = cachedMap.get(setRow.set_number);
      if (!draftSet || setRow.logged) return setRow;
      const cachedIsOldUntouchedRecommendation =
        draftSet.repsCarriedFromLastSession === undefined &&
        draftSet.repsManuallyEdited === undefined &&
        draftSet.reps === recommendedRepsBySet.get(setRow.set_number) &&
        !!setRow.repsCarriedFromLastSession;
      const useFreshPriorReps = cachedIsOldUntouchedRecommendation;
      const reps = useFreshPriorReps ? setRow.reps : draftSet.reps;
      const repsCarriedFromLastSession = useFreshPriorReps
        ? true
        : (draftSet.repsCarriedFromLastSession ??
          (!!setRow.repsCarriedFromLastSession && reps === setRow.reps));
      return {
        ...setRow,
        weight: draftSet.weight,
        reps,
        saveError: draftSet.saveError,
        repsCarriedFromLastSession,
        repsManuallyEdited:
          draftSet.repsManuallyEdited ??
          (!repsCarriedFromLastSession &&
            reps !== recommendedRepsBySet.get(setRow.set_number)),
      };
    });

    const existingNumbers = new Set(mergedWithDraft.map((setRow) => setRow.set_number));
    const extraDraftSets = followRecommendation
      ? []
      : cached.filter((setRow) => !existingNumbers.has(setRow.set_number));

    return [...mergedWithDraft, ...extraDraftSets].sort(
      (a, b) => a.set_number - b.set_number
    );
  };

  const [sets, setSets] = useState<DraftSet[]>(initSets);
  const [plannedCount, setPlannedCount] = useState(sets.length || exercise.target_sets);
  const [savingSet, setSavingSet] = useState<number | null>(null);
  const [showCompletedSets, setShowCompletedSets] = useState(false);

  const { mutate: saveDraftRemote } = useSaveDraft();

  const isInitialMount = useRef(true);
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }

    if (sets.every((setRow) => setRow.logged)) {
      clearDraft(sessionId, exercise.we_id);
    } else {
      saveDraft(sessionId, exercise.we_id, sets);
    }

    // Also back the draft up server-side (debounced) so a cleared browser or
    // a different device can still recover in-progress, not-yet-logged sets.
    if (disabled) return;
    const rows = sets
      .filter((setRow) => !setRow.logged)
      .map((setRow) => ({
        set_number: setRow.set_number,
        weight: setRow.weight,
        reps: setRow.reps,
      }));
    const timeout = setTimeout(() => {
      saveDraftRemote({ session_id: sessionId, workout_exercise_id: exercise.we_id, rows });
    }, 800);
    return () => clearTimeout(timeout);
  }, [sets, sessionId, exercise.we_id, disabled, saveDraftRemote]);

  const logSet = useLogSet();

  useEffect(() => {
    onAllLogged?.(sets.length > 0 && sets.every((setRow) => setRow.logged));
  }, [sets, onAllLogged]);

  const updateSet = useCallback(
    (setNumber: number, field: "weight" | "reps", value: number) => {
      setSets((prev) =>
        prev.map((setRow) =>
          setRow.set_number === setNumber
            ? {
                ...setRow,
                [field]: value,
                logged: false,
                ...(field === "reps"
                  ? {
                      repsCarriedFromLastSession: false,
                      repsManuallyEdited: true,
                    }
                  : {}),
              }
            : setRow
        )
      );
    },
    []
  );

  const handleLog = useCallback(
    (setNumber: number) => {
      setSets((prev) =>
        prev.map((setRow) =>
          setRow.set_number === setNumber ? { ...setRow, saveError: false } : setRow
        )
      );
      setSavingSet(setNumber);
      onSetLogged?.();

      // Capture the logged set's values before the mutation so we can propagate them
      const loggedSet = sets.find((s) => s.set_number === setNumber);
      const loggedWeight = loggedSet?.weight ?? 0;
      const loggedReps = loggedSet?.reps ?? 0;

      const updatedSets = sets.map((setRow) =>
        setRow.set_number === setNumber ? { ...setRow, logged: true } : setRow
      );

      logSet.mutate(
        {
          session_id: sessionId,
          workout_exercise_id: exercise.we_id,
          rows: updatedSets
            .filter((setRow) => setRow.logged)
            .map((setRow) => ({
              set_number: setRow.set_number,
              weight: setRow.weight,
              reps: setRow.reps,
              done: true,
            })),
        },
        {
          onSuccess: () => {
            setSets((prev) => {
              const marked = prev.map((setRow) =>
                setRow.set_number === setNumber
                  ? {
                      ...setRow,
                      logged: true,
                      saveError: false,
                      repsCarriedFromLastSession: false,
                    }
                  : setRow
              );
              // Re-logging an earlier set must not overwrite plans that follow a later one.
              if (marked.some((setRow) => setRow.logged && setRow.set_number > setNumber)) {
                return marked;
              }
              // Preserve exact prior-session or manually edited reps. Only generated
              // recommendations continue to follow the newly logged performance.
              return marked.map((setRow) => {
                if (!setRow.logged && setRow.set_number > setNumber) {
                  return {
                    ...setRow,
                    weight: loggedWeight,
                    reps:
                      setRow.repsCarriedFromLastSession || setRow.repsManuallyEdited
                        ? setRow.reps
                        : Math.max(
                            5,
                            loggedReps - (setRow.set_number - setNumber)
                          ),
                  };
                }
                return setRow;
              });
            });
            setSavingSet(null);
          },
          onError: () => {
            setSets((prev) =>
              prev.map((setRow) =>
                setRow.set_number === setNumber
                  ? { ...setRow, logged: false, saveError: true }
                  : setRow
              )
            );
            setSavingSet(null);
          },
        }
      );
    },
    [sets, sessionId, exercise.we_id, logSet, onSetLogged]
  );

  // Today's soreness answer can change the recommended set count after the
  // plan is on screen; follow it until the first set is logged.
  const recommendedCount = exercise.recommendations.length;
  const [seenRecommendedCount, setSeenRecommendedCount] = useState(recommendedCount);
  if (seenRecommendedCount !== recommendedCount) {
    setSeenRecommendedCount(recommendedCount);
    if (recommendedCount > 0 && !sets.some((setRow) => setRow.logged)) {
      const added = exercise.recommendations
        .filter((recommendation) => recommendation.set_number > sets.length)
        .map((recommendation) => ({
          set_number: recommendation.set_number,
          weight: sets[sets.length - 1]?.weight ?? recommendation.weight,
          reps: recommendation.reps,
          logged: false,
        }));
      setSets([...sets.slice(0, recommendedCount), ...added]);
      setPlannedCount(recommendedCount);
    }
  }

  const handleSetCountChange = useCallback((newCount: number) => {
    const loggedCount = sets.filter((setRow) => setRow.logged).length;
    const requestedCount = Math.max(newCount, MIN_USER_SETS);
    const adjustedCount = Math.max(
      loggedCount,
      exercise.max_sets == null
        ? requestedCount
        : Math.min(requestedCount, exercise.max_sets)
    );
    setPlannedCount(adjustedCount);
    // A set the server already has (logged, maybe edited since) would come
    // back on reload and count toward the next session: delete it there too.
    if (exercise.existing_sets.some((set) => set.set_number > adjustedCount)) {
      logSet.mutate({
        session_id: sessionId,
        workout_exercise_id: exercise.we_id,
        rows: [],
        set_count: adjustedCount,
      });
    }
    setSets((prev) => {
      if (adjustedCount > prev.length) {
        const lastSet = prev[prev.length - 1];
        const newSets = [...prev];
        for (let i = prev.length + 1; i <= adjustedCount; i++) {
          newSets.push({
            set_number: i,
            weight: lastSet?.weight ?? 0,
            reps: Math.max((lastSet?.reps ?? 10) - 1, 5),
            logged: false,
          });
        }
        return newSets;
      }

      return prev.slice(0, adjustedCount);
    });
  }, [sets, exercise.max_sets, exercise.existing_sets, exercise.we_id, sessionId, logSet]);

  const loggedSetCount = sets.filter((setRow) => setRow.logged).length;
  const allLogged = sets.length > 0 && sets.every((setRow) => setRow.logged);
  const activeSet = sets.find((setRow) => !setRow.logged) ?? sets[sets.length - 1] ?? null;
  const setsExpanded = !allLogged || showCompletedSets;
  const minimumSetCount = Math.max(MIN_USER_SETS, loggedSetCount);
  const canAdjustSetCount =
    !disabled &&
    (exercise.max_sets == null || exercise.max_sets > MIN_USER_SETS);
  const showSetCounter = setsExpanded && canAdjustSetCount;
  const lastRepsBySet = new Map(
    (exercise.last_session_summary?.sets ?? []).map((setRow) => [setRow.set_number, setRow.reps])
  );
  const lastSessionLabel = exercise.last_session_summary
    ? [
        `${formatWeight(exercise.last_session_summary.last_weight)} lb`,
        typeof exercise.last_session_summary.set_count === "number"
          ? `${exercise.last_session_summary.set_count} sets`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <section className="rounded-2xl border border-white/12 bg-zinc-900/70 p-2.5 sm:p-3 shadow-[0_12px_30px_rgba(0,0,0,0.2)]">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
        <div className="min-w-0 flex items-center self-center">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-sm font-semibold text-zinc-100">{exercise.name}</h3>
            {exercise.is_finisher && (
              <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase tracking-[0.18em] text-zinc-400">
                Finisher
              </span>
            )}
          </div>
        </div>

        <div className="flex min-w-0 items-center justify-between gap-2 sm:contents">
          {allLogged && (
            <button
              type="button"
              onClick={() => setShowCompletedSets((prev) => !prev)}
              aria-expanded={showCompletedSets}
              className={`min-w-0 justify-self-center rounded-full border px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] transition-colors ${
                showCompletedSets
                  ? "border-zinc-400/40 bg-zinc-600 text-zinc-100 active:bg-zinc-500"
                  : "border-emerald-400/20 bg-emerald-500/10 text-emerald-200 hover:border-emerald-300/30 hover:bg-emerald-500/15 active:bg-emerald-500/20"
              }`}
            >
              {showCompletedSets ? "Hide sets" : "Show sets"}
            </button>
          )}

          {!showSetCounter && (
            <span className="shrink-0 rounded-full border border-white/10 bg-black/20 px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-300">
              {plannedCount} sets
            </span>
          )}
        </div>
      </div>

      {lastSessionLabel && (
        <p className="mt-1 text-xs text-zinc-400">
          <span className="text-zinc-500">Last session:</span> {lastSessionLabel}
        </p>
      )}

      {exercise.weight_recommendation && (() => {
        const rec = exercise.weight_recommendation;
        const styles =
          rec.level === "strong"
            ? "border-amber-400/30 bg-amber-500/10 text-amber-200"
            : "border-amber-400/20 bg-amber-400/8 text-amber-200";
        return (
          <p className={`mt-2 rounded-xl border px-3 py-2 text-xs ${styles}`}>
            {rec.message}
            {rec.context_note ? `. ${rec.context_note}` : ""}
          </p>
        );
      })()}

      {setsExpanded && (
        <div className="mt-3 space-y-1.5 rounded-2xl border border-white/8 bg-black/15 p-1 sm:space-y-1 sm:p-2">
          {sorenessLocked && !disabled && (
            <button
              type="button"
              onClick={onLockedLogAttempt}
              className="w-full rounded-xl border border-blue-400/25 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-200"
            >
              Pick recovery above to start logging
            </button>
          )}
          <div className="grid grid-cols-2 items-center gap-1.5 px-1.5 pb-0.5 text-center text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500 sm:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)_6rem] sm:gap-2">
            <span className="hidden sm:inline">Set</span>
            <span>Weight (lb)</span>
            <span>Reps</span>
            <span className="hidden sm:inline">Log</span>
          </div>
          {sets.map((setRow) => (
            <SetRow
              key={setRow.set_number}
              setNumber={setRow.set_number}
              weight={setRow.weight}
              reps={setRow.reps}
              logged={setRow.logged}
              pending={savingSet === setRow.set_number}
              saveError={!!setRow.saveError}
              disabled={disabled}
              sorenessLocked={sorenessLocked}
              onLockedLogAttempt={onLockedLogAttempt}
              highlight={!setRow.logged && setRow.set_number === activeSet?.set_number}
              repsFromLastSession={
                !setRow.logged && !!setRow.repsCarriedFromLastSession
              }
              lastReps={setRow.logged ? undefined : lastRepsBySet.get(setRow.set_number)}
              onWeightChange={(value) => updateSet(setRow.set_number, "weight", value)}
              onRepsChange={(value) => updateSet(setRow.set_number, "reps", value)}
              onLog={() => handleLog(setRow.set_number)}
            />
          ))}
          {showSetCounter && (
            <div className="border-t border-white/8 px-1.5 pt-2">
              <SetCounter
                count={plannedCount}
                onChange={handleSetCountChange}
                min={minimumSetCount}
                max={
                  exercise.max_sets == null
                    ? null
                    : Math.max(exercise.max_sets, loggedSetCount)
                }
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
