# progression.py

import os
from datetime import date, datetime, timezone
from typing import List, Tuple
from zoneinfo import ZoneInfo
from sqlalchemy import func
from sqlalchemy.orm import Session as OrmSession

from db import Set, Session, Feedback, WorkoutExercise, Exercise

# ------- constants / config -------

DEFAULT_BASE_WEIGHT = 50.0
INITIAL_EXERCISE_WEIGHTS = {
    "Romanian Deadlift": 50.0,
}

MIN_SETS = 1

# Minimum total direct sets per muscle exposure. Completed volume and recovery
# feedback drive every subsequent recommendation without a preferred target or cap.
DEFAULT_VOLUME_MINIMUM = 3
MUSCLE_VOLUME_MINIMUMS = {
    "Chest": 4,
    "Lats": 4,
    "Quads": 4,
    "Biceps": 4,
    "Triceps": 4,
    "Hamstrings": 3,
    "Glutes": 3,
    "Shoulders": 3,
}
MAIN_EXERCISE_SET_SHARE = 0.70

MIN_TARGET_REPS = 8
MAX_TARGET_REPS = 15

# Fatigue model: rep drop-off per set after the first
# This models realistic performance decline across sets
# Set 1 = target_reps, Set 2 = target_reps - 1, Set 3 = target_reps - 2, etc.
FATIGUE_REP_DROP_PER_SET = 1
MIN_REPS_FLOOR = 5  # Never recommend fewer than this many reps

# Secondary movements that receive the smaller share in a 70/30 split.
FINISHER_NAMES = {
    "Single-arm Chest Fly",
    "Straight-arm Pulldown",
    "Incline DB Curl",
    "Overhead Cable Extension",
}

# Soreness answers, recorded at the start of a session about the previous exposure.
SORENESS_NEVER = 1         # "Never got sore"
SORENESS_HEALED_EARLY = 2  # "Healed a while ago" - follow-up asks how many days
SORENESS_ON_TIME = 3       # "Healed right on time" - healed as the gap ended
SORENESS_STILL_SORE = 4    # "I'm still sore"

# Recovery days (until soreness cleared) drive today's set adjustment.
RECOVERY_FAST_DAYS = 1     # ≤1 day on two exposures in a row → room to add a set
RECOVERY_SLOW_DAYS = 3     # ≥3 days, or still sore → drop a set today

SORENESS_HIGH = 4      # summary text threshold
WORKLOAD_HIGH = 4      # ≥4 indicates too much volume

# thresholds for the human-readable feedback summary text only (get_feedback_summary)
SORENESS_LOW = 2.0
PUMP_LOW = 2.0
PUMP_GOOD = 3.0
WORKLOAD_LOW = 2.2


# ------- helpers -------

def _session_cache(db: OrmSession, namespace: str) -> dict:
    info = getattr(db, "info", None)
    if not isinstance(info, dict):
        return {}
    return info.setdefault(namespace, {})


def _completed_sets_by_session(db: OrmSession, workout_exercise_id: int, limit: int = 1) -> dict[int, list[Set]]:
    cache = _session_cache(db, "progression.completed_sets_by_session")
    key = (workout_exercise_id, limit)
    if key not in cache:
        recent_session_ids = (
            db.query(Session.id)
            .filter(
                Session.completed == 1,
                db.query(Set.id).filter(
                    Set.session_id == Session.id,
                    Set.workout_exercise_id == workout_exercise_id,
                ).exists(),
            )
            .order_by(Session.session_number.desc())
            .limit(max(0, limit))
        )
        sets = (
            db.query(Set)
            .join(Session, Set.session_id == Session.id)
            .filter(Set.workout_exercise_id == workout_exercise_id)
            .filter(Set.session_id.in_(recent_session_ids))
            .order_by(Session.session_number.desc(), Set.set_number.asc())
            .all()
        )
        sessions: dict[int, list[Set]] = {}
        for s in sets:
            sessions.setdefault(s.session_id, []).append(s)
        cache[key] = sessions
    return cache[key]


def get_last_session_sets(
    db: OrmSession, workout_exercise_id: int
) -> Tuple[int | None, List[Set] | None]:
    """
    Return (session_id, [Set, ...]) for the most recent completed session of this exercise.
    """
    sessions = _completed_sets_by_session(db, workout_exercise_id)
    if not sessions:
        return None, None

    last_sid = list(sessions.keys())[0]
    return last_sid, sessions[last_sid]


def get_last_n_session_set_counts(
    db: OrmSession, workout_exercise_id: int, n: int = 2
) -> List[int]:
    """
    Return the actual number of sets performed in the last N completed sessions.

    Returns a list ordered most-recent-first: [S_last, S_prev, ...]
    Empty list if no history.
    """
    sessions = _completed_sets_by_session(db, workout_exercise_id, limit=n)
    if not sessions:
        return []

    # Return set counts for the last N sessions
    counts = []
    for sid in list(sessions.keys())[:n]:
        counts.append(len(sessions[sid]))

    return counts


def get_muscle_volume_minimum(muscle_group: str | None) -> int:
    """Return the minimum direct sets for one muscle exposure."""
    if not muscle_group:
        return DEFAULT_VOLUME_MINIMUM
    return MUSCLE_VOLUME_MINIMUMS.get(muscle_group, DEFAULT_VOLUME_MINIMUM)


def _muscle_secondary_count(
    db: OrmSession,
    we: WorkoutExercise,
    muscle_group: str | None,
    session_exercise_names: list[str] | None = None,
) -> int:
    """
    Count designated secondary exercises for this muscle.

    When session_exercise_names is given, only exercises in that session count.
    Workout rows outlive rotation changes, so a removed secondary would otherwise
    keep claiming a share of the muscle's sets.
    """
    if not muscle_group or not getattr(we, "workout_id", None):
        return 0

    query = (
        db.query(Exercise.name)
        .join(WorkoutExercise, WorkoutExercise.exercise_id == Exercise.id)
        .filter(WorkoutExercise.workout_id == we.workout_id)
        .filter(Exercise.muscle_group == muscle_group)
    )
    if session_exercise_names is not None:
        query = query.filter(Exercise.name.in_(session_exercise_names))
    rows = query.all()
    return sum(1 for (name,) in rows if (name or "").strip() in FINISHER_NAMES)


def get_exercise_set_bounds(db: OrmSession, we: WorkoutExercise) -> tuple[int, int | None]:
    """Every exercise has a one-set floor and no upper ceiling."""
    return MIN_SETS, None


def _allocate_muscle_sets_to_exercise(
    db: OrmSession,
    we: WorkoutExercise,
    muscle_group: str | None,
    total_sets: int,
    session_exercise_names: list[str] | None = None,
) -> int:
    """Allocate a muscle total approximately 70/30 between main and secondary work."""
    secondary_count = _muscle_secondary_count(db, we, muscle_group, session_exercise_names)
    return allocate_muscle_sets(total_sets, secondary_count, is_finisher(we))


def allocate_muscle_sets(total_sets: int, secondary_count: int, finisher: bool) -> int:
    """Pure core of the 70/30 split: this exercise's share of a muscle total."""
    if secondary_count == 0:
        return max(MIN_SETS, int(total_sets))

    total_sets = max(int(total_sets), secondary_count + 1)
    main_sets = int((total_sets * MAIN_EXERCISE_SET_SHARE) + 0.5)
    main_sets = max(MIN_SETS, min(main_sets, total_sets - secondary_count))
    secondary_sets = total_sets - main_sets

    if finisher:
        # Python round() is half-to-even; the TypeScript port mirrors this.
        return max(MIN_SETS, int(round(secondary_sets / secondary_count)))
    return main_sets


def get_last_n_muscle_group_set_counts(
    db: OrmSession, muscle_group: str, n: int = 2
) -> List[int]:
    """
    Return total direct sets for a muscle group in the last N completed exposures.

    Counts all exercises for that muscle in the same completed session so main
    lifts and secondary exercises are combined into one muscle-level dose.
    """
    if not muscle_group:
        return []

    cache = _session_cache(db, "progression.muscle_set_counts")
    key = (muscle_group, n)
    if key not in cache:
        rows = (
            db.query(Session.id, func.count(Set.id), Session.session_number)
            .join(Set, Session.id == Set.session_id)
            .join(WorkoutExercise, Set.workout_exercise_id == WorkoutExercise.id)
            .join(Exercise, WorkoutExercise.exercise_id == Exercise.id)
            .filter(Exercise.muscle_group == muscle_group)
            .filter(Session.completed == 1)
            .group_by(Session.id, Session.session_number)
            .order_by(Session.session_number.desc())
            .limit(n)
            .all()
        )
        cache[key] = [int(row[1]) for row in rows]
    return cache[key]


def get_recent_muscle_group_feedback(
    db: OrmSession, muscle_group: str, limit: int = 3
) -> List[Feedback]:
    """
    Get recent feedback for a muscle group (not tied to specific exercises).

    This is used for muscle-group-level feedback that applies to all exercises
    in that muscle group.
    """
    cache = _session_cache(db, "progression.recent_muscle_feedback")
    key = (muscle_group, limit)
    if key not in cache:
        cache[key] = (
            db.query(Feedback)
            .join(Session, Feedback.session_id == Session.id)
            .filter(Feedback.muscle_group == muscle_group)
            .filter(Session.completed == 1)
            .filter(Feedback.pump.isnot(None))
            .filter(Feedback.workload.isnot(None))
            .order_by(Feedback.created_at.desc())
            .limit(limit)
            .all()
        )
    return cache[key]


def app_timezone() -> ZoneInfo:
    """The lifter's time zone: training days follow their calendar, not UTC's."""
    return ZoneInfo(os.environ.get("APP_TIMEZONE") or "America/New_York")


def local_today() -> date:
    return datetime.now(app_timezone()).date()


def to_local_date(moment: datetime) -> date:
    """Calendar date of a stored timestamp (the database's now(), which is UTC)."""
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(app_timezone()).date()


def get_days_since_last_trained(
    db: OrmSession, muscle_group: str | None, today: date | None = None
) -> int | None:
    """Days between the muscle's last completed exposure and today (None if never trained)."""
    if not muscle_group:
        return None

    cache = _session_cache(db, "progression.days_since_last_trained")
    if muscle_group not in cache:
        cache[muscle_group] = (
            db.query(func.max(Set.logged_at))
            .join(Session, Set.session_id == Session.id)
            .join(WorkoutExercise, Set.workout_exercise_id == WorkoutExercise.id)
            .join(Exercise, WorkoutExercise.exercise_id == Exercise.id)
            .filter(Exercise.muscle_group == muscle_group)
            .filter(Session.completed == 1)
            .scalar()
        )
    last_logged = cache[muscle_group]
    if last_logged is None:
        return None
    return max(0, ((today or local_today()) - to_local_date(last_logged)).days)


def derive_recovery_days(
    soreness: int | None, days_since_last_trained: int | None, reported_days: int | None = None
) -> int | None:
    """
    Turn a soreness answer into days-until-recovered.

    Only "Healed a while ago" is ambiguous once gaps get long, so it is the one
    answer that takes reported_days; it is clamped to fit inside the gap.
    """
    if soreness == SORENESS_NEVER:
        return 0
    if soreness == SORENESS_HEALED_EARLY:
        if days_since_last_trained is None:
            return reported_days
        latest = max(1, days_since_last_trained - 1)
        if reported_days is None:
            return 1 if latest == 1 else None
        return max(1, min(int(reported_days), latest))
    if soreness in (SORENESS_ON_TIME, SORENESS_STILL_SORE):
        # Sore for (at least) the whole gap.
        return days_since_last_trained
    return None


def _feedback_recovery_days(fb: Feedback) -> int | None:
    if fb.recovery_days is not None:
        return fb.recovery_days
    # Rows saved before recovery_days existed: only "never sore" is unambiguous.
    return 0 if fb.soreness == SORENESS_NEVER else None


def _recovered_fast(fb: Feedback | None) -> bool:
    if fb is None or fb.soreness == SORENESS_STILL_SORE:
        return False
    days = _feedback_recovery_days(fb)
    return days is not None and days <= RECOVERY_FAST_DAYS


def _recovered_slow(fb: Feedback | None) -> bool:
    if fb is None:
        return False
    if fb.soreness == SORENESS_STILL_SORE:
        return True
    days = _feedback_recovery_days(fb)
    return days is not None and days >= RECOVERY_SLOW_DAYS


def get_session_soreness_feedback(
    db: OrmSession, muscle_group: str, session_id: int
) -> Feedback | None:
    """The soreness answer given for this muscle in this session, if any."""
    cache = _session_cache(db, "progression.session_soreness")
    key = (muscle_group, session_id)
    if key not in cache:
        cache[key] = (
            db.query(Feedback)
            .filter(Feedback.session_id == session_id)
            .filter(Feedback.muscle_group == muscle_group)
            .filter(Feedback.soreness.isnot(None))
            .first()
        )
    return cache[key]


def get_feedback_summary(db: OrmSession, muscle_group: str) -> str:
    """Human-readable summary of recent soreness/pump/workload for UI display."""
    if not muscle_group:
        return "No feedback data"

    return feedback_summary(get_recent_muscle_group_feedback(db, muscle_group, limit=3))


def feedback_summary(fb_list) -> str:
    """Pure core of get_feedback_summary; fb_list items need soreness/pump/workload."""
    if not fb_list:
        return "No recent feedback"

    avg_s = sum(f.soreness or 0 for f in fb_list) / len(fb_list)
    avg_p = sum(f.pump or 0 for f in fb_list) / len(fb_list)
    avg_w = sum(f.workload or 0 for f in fb_list) / len(fb_list)

    parts = []
    if avg_s >= SORENESS_HIGH:
        parts.append("High soreness")
    elif avg_s <= SORENESS_LOW:
        parts.append("Low soreness")

    if avg_p >= PUMP_GOOD:
        parts.append("Good pump")
    elif avg_p <= PUMP_LOW:
        parts.append("Low pump")

    if avg_w >= WORKLOAD_HIGH:
        parts.append("High workload")
    elif avg_w <= WORKLOAD_LOW:
        parts.append("Low workload")

    if not parts:
        parts.append("Moderate levels")

    return ", ".join(parts)


def is_finisher(we: WorkoutExercise) -> bool:
    return is_finisher_name(we.exercise.name)


def is_finisher_name(name: str | None) -> bool:
    return (name or "").strip() in FINISHER_NAMES


def compute_feedback_adjustment(
    db: OrmSession, muscle_group: str, session_id: int | None = None
) -> int:
    """
    Compute a set adjustment direction for this muscle's session.

    Today's soreness answer (how the last exposure recovered) applies to today:
        -1 if still sore or recovery took RECOVERY_SLOW_DAYS or more
        -1 if workload was high on the last two exposures (or on average)
        +1 if recovery took RECOVERY_FAST_DAYS or less today and on the
           previous exposure, with manageable workload
         0 otherwise
    """
    today, fb_list = _adjustment_feedback(db, muscle_group, session_id)
    return feedback_adjustment(today, fb_list)


def _adjustment_feedback(db: OrmSession, muscle_group: str, session_id: int | None):
    """(today's soreness feedback, recent completed feedback excluding today)."""
    today = get_session_soreness_feedback(db, muscle_group, session_id) if session_id else None
    fb_list = [
        fb for fb in get_recent_muscle_group_feedback(db, muscle_group, limit=3)
        if session_id is None or fb.session_id != session_id
    ]
    return today, fb_list


def feedback_adjustment(today, fb_list) -> int:
    """
    Pure core of compute_feedback_adjustment.

    today: this session's soreness feedback (or None); fb_list: recent completed
    feedback for the muscle, most recent first, excluding this session. Items need
    soreness, recovery_days and workload.
    """
    recent_two = fb_list[:2]

    if _recovered_slow(today):
        return -1

    # Repeated workload 4+ means the current dose is already costly enough.
    if len(recent_two) >= 2 and all((f.workload or 0) >= WORKLOAD_HIGH for f in recent_two):
        return -1
    if fb_list and sum(f.workload or 0 for f in fb_list) / len(fb_list) >= WORKLOAD_HIGH:
        return -1

    # Two fast recoveries in a row with manageable workload → room to grow.
    if (
        _recovered_fast(today)
        and recent_two
        and _recovered_fast(recent_two[0])
        and all((f.workload or 0) <= 3 for f in recent_two)
    ):
        return +1

    return 0


def adjust_sets_based_on_feedback(
    db: OrmSession,
    we: WorkoutExercise,
    session_exercise_names: list[str] | None = None,
    session_id: int | None = None,
) -> int:
    """
    Determine target sets using session-to-session bounded progression.

    Rules:
    A) Base sets come from the last session's ACTUAL sets performed (not stored target).
       If no history exists, use the exercise's stored starting prescription.
    B) Sets can only change by ±1 per session (hard limiter).
    C) Feedback alone drives direction (+1/-1/0) from that most recent total,
       including today's soreness answer when session_id is given.

    """
    muscle_group = we.exercise.muscle_group if we.exercise and we.exercise.muscle_group else None

    # Rule A: Anchor to last session's actual sets performed
    history = get_last_n_muscle_group_set_counts(db, muscle_group, n=1) if muscle_group else []
    if not history:
        min_sets, _ = get_exercise_set_bounds(db, we)
        s_reco = max(min_sets, int(we.target_sets or MIN_SETS))
    else:
        # Rule C: Compute the user-feedback adjustment direction.
        adj = compute_feedback_adjustment(db, muscle_group, session_id) if muscle_group else 0
        # Rule B: Apply the ±1 feedback adjustment with a minimum but no ceiling.
        target_total = max(get_muscle_volume_minimum(muscle_group), history[0] + adj)
        s_reco = _allocate_muscle_sets_to_exercise(
            db, we, muscle_group, target_total, session_exercise_names
        )

    if s_reco != we.target_sets:
        we.target_sets = int(s_reco)
        db.add(we)

    return int(s_reco)


def target_sets_from_context(context: dict) -> int:
    """Pure equivalent of adjust_sets_based_on_feedback (rules A-C above), from a context."""
    muscle_group = context["muscle_group"]
    last_total = context["last_muscle_total"]

    # Rule A: Anchor to last exposure's actual sets; without history use the stored start.
    if last_total is None:
        return max(MIN_SETS, int(context["stored_target_sets"] or MIN_SETS))

    # Rule C: Compute the user-feedback adjustment direction.
    adj = feedback_adjustment(
        context["today_feedback"], context["recent_feedback"]
    ) if muscle_group else 0

    # Rule B: Apply the ±1 feedback adjustment with a minimum but no ceiling.
    target_total = max(get_muscle_volume_minimum(muscle_group), last_total + adj)
    return allocate_muscle_sets(
        target_total, context["secondary_count"], is_finisher_name(context["exercise_name"])
    )


def calculate_target_reps(we: WorkoutExercise, last_sets: List[Set] | None) -> int:
    """
    Calculate target reps based on last session's performance.

    Every set is trained to failure within a fixed rep range: the target is a
    starting aim, not a hard stop. Progression is +1 rep from last session's
    first set, bounded to [MIN_TARGET_REPS, MAX_TARGET_REPS]. Hitting the top
    of the range signals a weight increase (surfaced via the last-session weight
    recommendation, see services.py::build_last_session_metadata).

    Args:
        we: WorkoutExercise object
        last_sets: Sets from the last session

    Returns:
        Target reps for next session
    """
    return target_reps_from(we.target_reps, last_sets)


def target_reps_from(stored_target_reps: int | None, last_sets) -> int:
    """Pure core of calculate_target_reps; last_sets items need set_number and reps."""
    if not last_sets:
        # No history - use stored target or default
        return stored_target_reps or 10

    # Get first set from last session (strongest/freshest set)
    first_set = min(last_sets, key=lambda s: s.set_number)
    last_reps = int(first_set.reps or 10)

    target_reps = last_reps + 1
    target_reps = min(target_reps, MAX_TARGET_REPS)
    target_reps = max(target_reps, MIN_TARGET_REPS)

    return int(target_reps)


# ------- pure context (shared contract with the TypeScript engine) -------

def _feedback_dict(fb: Feedback | None) -> dict | None:
    if fb is None:
        return None
    return {
        "soreness": fb.soreness,
        "recovery_days": fb.recovery_days,
        "pump": fb.pump,
        "workload": fb.workload,
    }


def gather_progression_context(
    db: OrmSession,
    we: WorkoutExercise,
    session_exercise_names: list[str] | None = None,
    session_id: int | None = None,
) -> dict:
    """
    Collect every database fact the recommendation needs as plain data.

    The result is JSON-serializable and is the exact input of
    recommend_from_context, mirrored by frontend/src/lib/engine.
    """
    exercise = we.exercise
    muscle_group = exercise.muscle_group if exercise and exercise.muscle_group else None
    exercise_name = exercise.name if exercise else ""

    history = get_last_n_muscle_group_set_counts(db, muscle_group, n=1) if muscle_group else []
    last_total = int(history[0]) if history else None

    today, recent = (None, [])
    secondary_count = 0
    if muscle_group and last_total is not None:
        today, recent = _adjustment_feedback(db, muscle_group, session_id)
        secondary_count = _muscle_secondary_count(db, we, muscle_group, session_exercise_names)

    _, last_sets = get_last_session_sets(db, we.id)

    return {
        "exercise_name": exercise_name,
        "muscle_group": muscle_group,
        "stored_target_sets": we.target_sets,
        "stored_target_reps": we.target_reps,
        "last_muscle_total": last_total,
        "secondary_count": secondary_count,
        "today_feedback": _feedback_dict(today),
        "recent_feedback": [_feedback_dict(fb) for fb in recent],
        "last_session_sets": None if not last_sets else [
            {"set_number": st.set_number, "weight": st.weight, "reps": st.reps}
            for st in last_sets
        ],
    }


class _Row:
    """Attribute access over a context dict entry for the shared helpers."""

    def __init__(self, data: dict):
        self.__dict__.update(data)


def recommend_from_context(context: dict) -> dict:
    """Pure recommendation: {"target_sets": int, "rows": [...]} from a context dict."""
    ctx = dict(context)
    ctx["today_feedback"] = _Row(ctx["today_feedback"]) if ctx["today_feedback"] else None
    ctx["recent_feedback"] = [_Row(fb) for fb in ctx["recent_feedback"]]
    last_sets = [_Row(st) for st in ctx["last_session_sets"]] if ctx["last_session_sets"] else None

    # 1) volume adjustment (primary progression)
    target_sets = target_sets_from_context(ctx)

    # 2) rep calculation based on last session's first-set performance
    target_reps = target_reps_from(ctx["stored_target_reps"], last_sets)

    rows = build_plan_rows(target_sets, target_reps, last_sets, ctx["exercise_name"])
    return {"target_sets": int(target_sets), "rows": rows}


def build_plan_rows(target_sets: int, target_reps: int, last_sets, exercise_name: str) -> list[dict]:
    """Carry the last weight forward and apply the fatigue model to each set."""
    # Weight — always carry forward last session's weight, no auto-cut
    if not last_sets:
        next_weight = INITIAL_EXERCISE_WEIGHTS.get(exercise_name, DEFAULT_BASE_WEIGHT)
    else:
        next_weight = last_sets[0].weight or DEFAULT_BASE_WEIGHT

    rows: list[dict] = []
    for i in range(1, int(target_sets) + 1):
        sets_of_fatigue = i - 1
        fatigued_reps = target_reps - (sets_of_fatigue * FATIGUE_REP_DROP_PER_SET)
        set_reps = max(fatigued_reps, MIN_REPS_FLOOR)

        rows.append({
            "set_number": i,
            "weight": round(float(next_weight), 1),
            "reps": int(set_reps),
            "done": False,
        })

    return rows


# ------- main API -------

def recommend_weights_and_reps(
    db: OrmSession,
    we: WorkoutExercise,
    muscle_group: str = None,
    session_exercise_names: list[str] | None = None,
    session_id: int | None = None,
) -> list[dict]:
    """
    Main entry used by the API recommendation flow.

    Progression hierarchy:
    1. Adjust target_sets: feedback-driven and bounded ±1 per session, with no
       upper set ceiling (see adjust_sets_based_on_feedback).
    2. Adjust target_reps based on last session's first-set performance.
    3. Carry forward last session's weight unchanged (user controls weight increases).
    4. Return rows ready for API serialization and UI rendering. Every set is
       trained to failure - there's no reps-in-reserve target.

    muscle_group is accepted for backward compatibility; the exercise's own
    muscle group is always used.
    """
    # 1) volume adjustment (primary progression); also persists we.target_sets
    target_sets = adjust_sets_based_on_feedback(db, we, session_exercise_names, session_id)

    # 2) get last session data
    _, last_sets = get_last_session_sets(db, we.id)

    # 3) rep calculation based on last session's first-set performance
    target_reps = calculate_target_reps(we, last_sets)

    # 4) weight carry-forward and fatigue model
    return build_plan_rows(target_sets, target_reps, last_sets, we.exercise.name if we.exercise else "")
