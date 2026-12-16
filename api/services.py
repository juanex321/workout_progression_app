# services.py
from __future__ import annotations

import json
from typing import Optional

from sqlalchemy.dialects.postgresql import insert as pg_insert

from db import (
    Session as DbSession,
    WorkoutExercise,
    Exercise,
    Set,
    SetDraft,
    Feedback,
)
from progression import (
    SORENESS_HEALED_EARLY,
    derive_recovery_days,
    get_days_since_last_trained,
    local_today,
)
from plan import DEFAULT_TARGET_SETS, DEFAULT_TARGET_REPS, EXERCISE_DEFAULT_SETS, EXERCISE_DEFAULT_REPS, EXERCISE_MUSCLE_GROUPS


WEIGHT_RECOMMENDATION_STANDARD = "Good candidate for a weight increase — consider adding 2.5 lb next session"
WEIGHT_RECOMMENDATION_STRONG = "Strong candidate for a weight increase — add 2.5–5 lb next session"


def get_current_session(db, workout_id: int) -> DbSession:
    """
    Get the current (most recent incomplete) session, or create a new one if all are complete.
    """
    # Try to get the most recent incomplete session
    sess = (
        db.query(DbSession)
        .filter(DbSession.workout_id == workout_id, DbSession.completed == 0)
        .order_by(DbSession.session_number.desc())
        .first()
    )
    if sess:
        return sess

    # All sessions are complete, create the next one
    last_session = (
        db.query(DbSession)
        .filter(DbSession.workout_id == workout_id)
        .order_by(DbSession.session_number.desc())
        .first()
    )
    
    if last_session:
        next_session_number = last_session.session_number + 1
        # Import get_session_exercises here to avoid circular import
        from plan import get_session_exercises
        total_workouts = 6  # LCM of three lower-body and two upper-body rotations.
        next_rotation_index = (last_session.rotation_index + 1) % total_workouts
    else:
        next_session_number = 1
        next_rotation_index = 0

    sess = DbSession(
        workout_id=workout_id,
        session_number=next_session_number,
        rotation_index=next_rotation_index,
        completed=0,
        date=local_today()
    )
    db.add(sess)
    db.commit()
    db.refresh(sess)
    return sess


def get_session_by_number(db, workout_id: int, session_number: int) -> Optional[DbSession]:
    """
    Get a specific session by its session number.
    """
    return (
        db.query(DbSession)
        .filter(DbSession.workout_id == workout_id, DbSession.session_number == session_number)
        .first()
    )


def complete_session(db, session_id: int) -> DbSession:
    """
    Mark a session as complete and create the next session.
    Returns the newly created next session.
    """
    sess = db.query(DbSession).filter(DbSession.id == session_id).first()
    if not sess:
        raise ValueError(f"Session {session_id} not found")
    
    # Mark current session as complete
    sess.completed = 1
    db.add(sess)
    db.commit()
    
    # Create next session
    return get_current_session(db, sess.workout_id)


def get_or_create_workout_exercise(db, workout, ex_name: str, order_index: int) -> WorkoutExercise:
    """
    Ensures:
      - Exercise exists (by name)
      - WorkoutExercise exists (workout_id + exercise_id)
      - Applies default target_sets for finishers
    """
    name_normalized = ex_name.strip()

    exercise = (
        db.query(Exercise)
        .filter(Exercise.name.ilike(name_normalized))
        .first()
    )
    if not exercise:
        muscle_group = EXERCISE_MUSCLE_GROUPS.get(name_normalized, None)
        exercise = Exercise(name=name_normalized, muscle_group=muscle_group)
        db.add(exercise)
        db.flush()  # get exercise.id

    from sqlalchemy.orm import joinedload
    we = (
        db.query(WorkoutExercise)
        .options(joinedload(WorkoutExercise.exercise))
        .filter(
            WorkoutExercise.workout_id == workout.id,
            WorkoutExercise.exercise_id == exercise.id,
        )
        .first()
    )
    if not we:
        target_sets = EXERCISE_DEFAULT_SETS.get(name_normalized, DEFAULT_TARGET_SETS)
        target_reps = EXERCISE_DEFAULT_REPS.get(name_normalized, DEFAULT_TARGET_REPS)
        we = WorkoutExercise(
            workout_id=workout.id,
            exercise_id=exercise.id,
            order_index=order_index,
            target_sets=target_sets,
            target_reps=target_reps,
        )
        we.exercise = exercise  # Attach exercise object
        db.add(we)

    # Ensure exercise is attached even for existing records
    if we.exercise is None:
        we.exercise = exercise

    return we


def load_existing_sets(db, session_id: int, workout_exercise_id: int) -> list[Set]:
    return (
        db.query(Set)
        .filter(Set.session_id == session_id, Set.workout_exercise_id == workout_exercise_id)
        .order_by(Set.set_number.asc())
        .all()
    )


def get_previous_completed_exercise_sets(
    db,
    workout_exercise_id: int,
    before_session_number: int,
) -> list[Set]:
    """
    Return the logged sets for the most recent completed session strictly before
    the reference session number for this exact workout exercise.
    """
    previous_session_id = (
        db.query(DbSession.id)
        .filter(
            DbSession.completed == 1,
            DbSession.session_number < before_session_number,
            db.query(Set.id).filter(
                Set.session_id == DbSession.id,
                Set.workout_exercise_id == workout_exercise_id,
            ).exists(),
        )
        .order_by(DbSession.session_number.desc())
        .limit(1)
        .scalar_subquery()
    )
    return (
        db.query(Set)
        .filter(
            Set.workout_exercise_id == workout_exercise_id,
            Set.session_id == previous_session_id,
        )
        .order_by(Set.set_number.asc())
        .all()
    )


def get_recent_first_set_reps(
    db,
    workout_exercise_id: int,
    before_session_number: int,
    n_sessions: int = 3,
) -> list[int]:
    """
    Return the first-set reps from the last n completed sessions for an exercise,
    ordered most-recent first. Used to gauge rep consistency before recommending
    a weight increase.
    """
    rows = (
        db.query(Set.reps)
        .join(DbSession, Set.session_id == DbSession.id)
        .filter(
            Set.workout_exercise_id == workout_exercise_id,
            Set.set_number == 1,
            Set.reps.isnot(None),
            DbSession.completed == 1,
            DbSession.session_number < before_session_number,
        )
        .order_by(DbSession.session_number.desc())
        .limit(n_sessions)
        .all()
    )
    return [int(r.reps) for r in rows]


def build_last_session_metadata(last_sets: list[Set]):
    """Build compact summary + recommendation metadata from one completed session."""
    if not last_sets:
        return None, None

    ordered_sets = sorted(last_sets, key=lambda set_row: set_row.set_number)
    last_weight = next(
        (float(set_row.weight) for set_row in ordered_sets if set_row.weight is not None),
        None,
    )
    reps = [int(set_row.reps) for set_row in ordered_sets if set_row.reps is not None]

    if last_weight is None or not reps:
        return None, None

    summary = {
        "last_weight": last_weight,
        "avg_reps": int(round(sum(reps) / len(reps))),
        "first_set_reps": reps[0],
        "set_count": len(ordered_sets),
        "sets": [
            {
                "set_number": int(set_row.set_number),
                "reps": int(set_row.reps),
            }
            for set_row in ordered_sets
            if set_row.reps is not None
        ],
    }

    recommendation = None
    first_set_reps = int(ordered_sets[0].reps or 0)
    sets_at_15 = sum(1 for rep_count in reps if rep_count >= 15)
    required_sets = max(1, int(len(reps) * 0.8))

    # Weight progression is earned by top-set performance. Back-off sets only
    # decide whether this is a standard or strong recommendation.
    if first_set_reps >= 15 and sets_at_15 >= required_sets:
        recommendation = {
            "level": "strong",
            "message": WEIGHT_RECOMMENDATION_STRONG,
            "context_note": None,
        }
    elif first_set_reps >= 15:
        recommendation = {
            "level": "standard",
            "message": WEIGHT_RECOMMENDATION_STANDARD,
            "context_note": None,
        }

    return summary, recommendation


def get_exercise_last_session_metadata(
    db,
    workout_exercise_id: int,
    before_session_number: int,
):
    """Fetch and derive the compact last-session block for one exercise."""
    last_sets = get_previous_completed_exercise_sets(
        db,
        workout_exercise_id=workout_exercise_id,
        before_session_number=before_session_number,
    )
    return build_last_session_metadata(last_sets)


def save_sets(db, session_id: int, workout_exercise_id: int, rows, set_count: int | None = None) -> None:
    """
    rows: iterable of dict-like rows with set_number, weight, reps, done(optional)
    Upserts each row by set_number, then deletes sets above set_count when given
    (the user lowered the set count). Safe to retry.
    """
    for row in rows:
        # Skip incomplete sets
        if ("done" in row and not row["done"]) or ("logged" in row and not row["logged"]):
            continue
        set_num = int(row["set_number"])
        existing = (
            db.query(Set)
            .filter(
                Set.session_id == session_id,
                Set.workout_exercise_id == workout_exercise_id,
                Set.set_number == set_num,
            )
            .first()
        )
        if existing:
            existing.weight = float(row["weight"])
            existing.reps = int(row["reps"])
        else:
            db.add(Set(
                session_id=session_id,
                workout_exercise_id=workout_exercise_id,
                set_number=set_num,
                weight=float(row["weight"]),
                reps=int(row["reps"]),
            ))

    if set_count is not None:
        db.query(Set).filter(
            Set.session_id == session_id,
            Set.workout_exercise_id == workout_exercise_id,
            Set.set_number > set_count,
        ).delete(synchronize_session=False)

    db.commit()


def save_set_draft(db, session_id: int, workout_exercise_id: int, rows: list[dict]) -> None:
    """
    Persist the client's current in-progress (not yet logged) set values so
    they survive a cleared browser or a switch to another device.

    rows: list of {set_number, weight, reps}. An empty list deletes the draft
    (everything for this exercise has been logged or reset).
    """
    existing = (
        db.query(SetDraft)
        .filter(
            SetDraft.session_id == session_id,
            SetDraft.workout_exercise_id == workout_exercise_id,
        )
        .first()
    )

    if not rows:
        if existing:
            db.delete(existing)
            db.commit()
        return

    payload = json.dumps(rows)
    if existing:
        existing.payload = payload
    else:
        db.add(SetDraft(
            session_id=session_id,
            workout_exercise_id=workout_exercise_id,
            payload=payload,
        ))
    db.commit()


def get_set_drafts_by_workout_exercise(
    db, session_id: int, workout_exercise_ids: list[int]
) -> dict[int, list[dict]]:
    """Batch-load draft rows for one session, keyed by workout_exercise_id."""
    if not workout_exercise_ids:
        return {}

    drafts = (
        db.query(SetDraft)
        .filter(
            SetDraft.session_id == session_id,
            SetDraft.workout_exercise_id.in_(workout_exercise_ids),
        )
        .all()
    )
    result: dict[int, list[dict]] = {}
    for draft in drafts:
        try:
            result[draft.workout_exercise_id] = json.loads(draft.payload)
        except (TypeError, ValueError):
            continue
    return result


def check_feedback_exists(db, session_id: int, workout_exercise_id: int) -> bool:
    """
    Check if feedback already exists for this exercise in this session.
    """
    feedback = (
        db.query(Feedback)
        .filter(
            Feedback.session_id == session_id,
            Feedback.workout_exercise_id == workout_exercise_id,
        )
        .first()
    )
    return feedback is not None


def save_feedback(
    db, session_id: int, workout_exercise_id: int, soreness: int, pump: int, workload: int
) -> None:
    """
    Save feedback to the database for a given session and exercise.
    If feedback already exists, update it. Otherwise, create new feedback.
    """
    existing_feedback = (
        db.query(Feedback)
        .filter(
            Feedback.session_id == session_id,
            Feedback.workout_exercise_id == workout_exercise_id,
        )
        .first()
    )

    if existing_feedback:
        existing_feedback.soreness = soreness
        existing_feedback.pump = pump
        existing_feedback.workload = workload
    else:
        feedback = Feedback(
            session_id=session_id,
            workout_exercise_id=workout_exercise_id,
            soreness=soreness,
            pump=pump,
            workload=workload,
        )
        db.add(feedback)

    db.commit()


def get_soreness_value(db, session_id: int, muscle_group: str):
    """
    Return the soreness value from any Feedback record for this session/muscle,
    even if pump/workload are not yet set (soreness-only state).
    Returns None if no Feedback row exists at all.
    """
    feedback = (
        db.query(Feedback)
        .filter(
            Feedback.session_id == session_id,
            Feedback.muscle_group == muscle_group,
        )
        .first()
    )
    return feedback.soreness if feedback else None


def save_soreness_only(
    db, session_id: int, muscle_group: str, soreness: int, reported_recovery_days: int | None = None
) -> None:
    """
    Save or update soreness (and the recovery days it implies) for a muscle group,
    leaving pump/workload untouched.
    Uses an atomic upsert to prevent duplicate rows under concurrent requests.
    """
    recovery_days = derive_recovery_days(
        soreness, get_days_since_last_trained(db, muscle_group), reported_recovery_days
    )
    stmt = (
        pg_insert(Feedback)
        .values(
            session_id=session_id,
            muscle_group=muscle_group,
            soreness=soreness,
            recovery_days=recovery_days,
        )
        .on_conflict_do_update(
            constraint="uq_feedback_session_muscle",
            set_={"soreness": soreness, "recovery_days": recovery_days},
        )
    )
    db.execute(stmt)
    db.commit()




def save_muscle_group_feedback(
    db, session_id: int, muscle_group: str, soreness: int, pump: int, workload: int
) -> None:
    """
    Save full feedback for a muscle group.
    Uses an atomic upsert to prevent duplicate rows under concurrent requests.
    """
    recovery_days = derive_recovery_days(soreness, get_days_since_last_trained(db, muscle_group))
    update = {"soreness": soreness, "pump": pump, "workload": workload}
    if soreness != SORENESS_HEALED_EARLY:
        # "Healed a while ago" keeps the days reported with the soreness answer.
        update["recovery_days"] = recovery_days
    stmt = (
        pg_insert(Feedback)
        .values(
            session_id=session_id,
            muscle_group=muscle_group,
            soreness=soreness,
            pump=pump,
            workload=workload,
            recovery_days=recovery_days,
        )
        .on_conflict_do_update(
            constraint="uq_feedback_session_muscle",
            set_=update,
        )
    )
    db.execute(stmt)
    db.commit()
