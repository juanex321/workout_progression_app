"""Generate parity fixtures for the TypeScript progression engine.

Runs seeded, simulated training histories through the real Python progression
code (in-memory SQLite, real models) and records, for every recommendation:

- the plain-data context gathered from the database, and
- what the database-backed Python path recommended for it.

It also records direct cases for the smaller pure functions. The TypeScript
tests in frontend/src/lib/engine must reproduce every expected value exactly.

While generating, each case also checks that the pure context path
(recommend_from_context) agrees with the database path
(recommend_weights_and_reps), so the shared contract stays honest.

Usage:
    python scripts/generate_engine_fixtures.py          # rewrite the fixture file
    python scripts/generate_engine_fixtures.py --check  # exit 1 if it is stale
"""
from __future__ import annotations

import json
import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from db import Base, Exercise, Feedback, Program, Session, Set, Workout, WorkoutExercise  # noqa: E402
import plan  # noqa: E402
import progression  # noqa: E402

FIXTURE_PATH = ROOT / "frontend" / "src" / "lib" / "engine" / "fixtures" / "progression.json"

SIMULATION_SEEDS = range(12)
SESSIONS_PER_SIMULATION = 10
BASE_TIME = datetime(2026, 1, 5, 18, 0, 0)
# Includes quarter-pound values whose 1-decimal rounding is an exact binary tie.
WEIGHT_CHOICES = [0.0, 12.5, 15.0, 17.25, 20.0, 22.25, 22.5, 25.0, 30.0, 32.75, 40.0, 50.0, 61.05]


def _new_db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def _seed_workout(db, rng: random.Random):
    program = Program(name="Sim")
    db.add(program)
    db.flush()
    workout = Workout(program_id=program.id, name="Sim Workout", day_label="Day")
    db.add(workout)
    db.flush()
    wes = {}
    for order_index, (name, muscle) in enumerate(plan.EXERCISE_MUSCLE_GROUPS.items()):
        exercise = Exercise(name=name, muscle_group=muscle)
        db.add(exercise)
        db.flush()
        stored_sets = plan.EXERCISE_DEFAULT_SETS.get(name, plan.DEFAULT_TARGET_SETS)
        if rng.random() < 0.1:
            stored_sets = rng.choice([0, 2, 6])
        we = WorkoutExercise(
            workout_id=workout.id,
            exercise_id=exercise.id,
            order_index=order_index,
            target_sets=stored_sets,
            target_reps=plan.EXERCISE_DEFAULT_REPS.get(name, rng.choice([plan.DEFAULT_TARGET_REPS, plan.DEFAULT_TARGET_REPS, 0])),
        )
        we.exercise = exercise
        db.add(we)
        wes[name] = we
    db.flush()
    return workout, wes


def _simulate(seed: int) -> list[dict]:
    rng = random.Random(seed)
    db = _new_db()
    workout, wes = _seed_workout(db, rng)
    cases = []
    when = BASE_TIME
    last_trained: dict[str, datetime] = {}

    for session_number in range(1, SESSIONS_PER_SIMULATION + 1):
        when += timedelta(days=rng.randint(1, 5), minutes=rng.randint(0, 59))
        session = Session(
            workout_id=workout.id,
            session_number=session_number,
            rotation_index=session_number - 1,
            date=when.date(),
            completed=0,
        )
        db.add(session)
        db.flush()

        names = plan.get_session_exercises(session_number - 1)
        muscles = sorted({wes[n].exercise.muscle_group for n in names})

        # Start of session: soreness answer per muscle (sometimes skipped).
        feedback_rows = {}
        for offset, muscle in enumerate(muscles):
            if rng.random() < 0.2:
                continue
            soreness = rng.choice([1, 2, 3, 4])
            gap = (when.date() - last_trained[muscle].date()).days if muscle in last_trained else None
            reported = rng.choice([None, 1, 2, 3, 6]) if soreness == progression.SORENESS_HEALED_EARLY else None
            recovery = progression.derive_recovery_days(soreness, gap, reported)
            if rng.random() < 0.1:
                recovery = None  # legacy row saved before recovery_days existed
            fb = Feedback(
                session_id=session.id,
                muscle_group=muscle,
                soreness=soreness,
                recovery_days=recovery,
                created_at=when + timedelta(seconds=offset),
            )
            db.add(fb)
            feedback_rows[muscle] = fb
        db.flush()

        # Recommend, record and log each exercise.
        for name in names:
            we = wes[name]
            context = progression.gather_progression_context(db, we, names, session.id)
            context = json.loads(json.dumps(context))
            rows = progression.recommend_weights_and_reps(db, we, None, names, session.id)
            expected = {"target_sets": len(rows), "rows": rows}
            pure = progression.recommend_from_context(context)
            if pure != expected:
                raise AssertionError(f"pure/db mismatch seed={seed} session={session_number} {name}: {pure} != {expected}")
            cases.append({"context": context, "expected": expected})

            performed = max(1, len(rows) + rng.choice([-1, 0, 0, 0, 1]))
            weight = rng.choice(WEIGHT_CHOICES) if rng.random() < 0.3 else rows[0]["weight"]
            first_reps = rng.choice([None, 0, 4, 7, 8, 10, 12, 14, 15, 16]) if rng.random() < 0.3 else rows[0]["reps"] + rng.choice([-2, -1, 0, 1])
            for set_number in range(1, performed + 1):
                reps = None if first_reps is None else max(0, first_reps - (set_number - 1))
                db.add(Set(
                    session_id=session.id,
                    workout_exercise_id=we.id,
                    set_number=set_number,
                    weight=weight,
                    reps=reps,
                    logged_at=when + timedelta(minutes=set_number),
                ))
            db.flush()

        # End of session: pump/workload per muscle (sometimes skipped), then complete.
        for offset, muscle in enumerate(muscles):
            last_trained[muscle] = when
            if rng.random() < 0.15:
                continue
            fb = feedback_rows.get(muscle)
            if fb is None:
                fb = Feedback(session_id=session.id, muscle_group=muscle, created_at=when + timedelta(seconds=offset))
                db.add(fb)
            fb.pump = rng.choice([1, 2, 3, 4, 5])
            fb.workload = rng.choice([1, 2, 3, 3, 4, 5])
        if rng.random() < 0.9:
            session.completed = 1
        db.commit()
        # Fresh per-session query caches, as each API request gets.
        db.info.clear()

    db.close()
    return cases


def _feedback_like(rng: random.Random) -> dict:
    return {
        "soreness": rng.choice([None, 1, 2, 3, 4]),
        "recovery_days": rng.choice([None, 0, 1, 2, 3, 5]),
        "pump": rng.choice([None, 1, 2, 3, 4, 5]),
        "workload": rng.choice([None, 1, 2, 3, 4, 5]),
    }


class _Obj:
    def __init__(self, data: dict):
        self.__dict__.update(data)


def build_fixtures() -> dict:
    rng = random.Random(2026)

    derive_recovery_days = [
        {"args": [soreness, days, reported],
         "expected": progression.derive_recovery_days(soreness, days, reported)}
        for soreness in (None, 1, 2, 3, 4, 9)
        for days in (None, 0, 1, 2, 3, 5, 8)
        for reported in (None, 0, 1, 2, 4, 10)
    ]

    allocate_muscle_sets = [
        {"args": [total, secondary, finisher],
         "expected": progression.allocate_muscle_sets(total, secondary, finisher)}
        for total in range(0, 21)
        for secondary in range(0, 4)
        for finisher in (False, True)
    ]

    def fast_like() -> dict:
        # Biased towards quick recovery and manageable workload to reach the +1 branch.
        return {
            "soreness": rng.choice([None, 1, 2, 3, 4]),
            "recovery_days": rng.choice([None, 0, 1, 1, 2]),
            "pump": rng.choice([None, 2, 3, 4]),
            "workload": rng.choice([None, 1, 2, 3, 3, 4]),
        }

    feedback_adjustment = []
    for index in range(600):
        make = (lambda: _feedback_like(rng)) if index < 400 else fast_like
        today = make() if rng.random() < 0.8 else None
        recent = [make() for _ in range(rng.randint(0, 3))]
        feedback_adjustment.append({
            "today": today,
            "recent": recent,
            "expected": progression.feedback_adjustment(
                _Obj(today) if today else None, [_Obj(fb) for fb in recent]
            ),
        })

    feedback_summary = []
    for _ in range(200):
        items = [_feedback_like(rng) for _ in range(rng.randint(0, 3))]
        feedback_summary.append({
            "feedback": items,
            "expected": progression.feedback_summary([_Obj(fb) for fb in items]),
        })

    session_exercises = [
        {"session_index": i, "expected": plan.get_session_exercises(i)} for i in range(24)
    ]

    round_values = [k / 4 for k in range(0, 400)] + [k / 20 for k in range(0, 400)]
    round_values += [round(rng.uniform(0, 300), rng.choice([2, 3, 6])) for _ in range(300)]
    round_one_decimal = [{"value": v, "expected": round(float(v), 1)} for v in round_values]

    recommendations = []
    for seed in SIMULATION_SEEDS:
        recommendations.extend(_simulate(seed))

    return {
        "_comment": "Generated by scripts/generate_engine_fixtures.py from the Python engine. Do not edit by hand.",
        "derive_recovery_days": derive_recovery_days,
        "allocate_muscle_sets": allocate_muscle_sets,
        "feedback_adjustment": feedback_adjustment,
        "feedback_summary": feedback_summary,
        "session_exercises": session_exercises,
        "round_one_decimal": round_one_decimal,
        "recommendations": recommendations,
    }


def render(fixtures: dict) -> str:
    # One case per line keeps diffs readable without bloating the file.
    lines = ["{"]
    keys = list(fixtures)
    for k_index, key in enumerate(keys):
        value = fixtures[key]
        trailer = "," if k_index < len(keys) - 1 else ""
        if isinstance(value, list):
            lines.append(f"  {json.dumps(key)}: [")
            for i, item in enumerate(value):
                comma = "," if i < len(value) - 1 else ""
                lines.append("    " + json.dumps(item, separators=(",", ":"), sort_keys=True) + comma)
            lines.append("  ]" + trailer)
        else:
            lines.append(f"  {json.dumps(key)}: {json.dumps(value)}{trailer}")
    lines.append("}")
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    content = render(build_fixtures())
    if "--check" in argv:
        current = FIXTURE_PATH.read_text(encoding="utf-8") if FIXTURE_PATH.exists() else ""
        if current != content:
            print(f"{FIXTURE_PATH.relative_to(ROOT)} is stale; run python scripts/generate_engine_fixtures.py")
            return 1
        print("Engine fixtures are up to date.")
        return 0
    FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE_PATH.write_text(content, encoding="utf-8")
    print(f"Wrote {FIXTURE_PATH.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
