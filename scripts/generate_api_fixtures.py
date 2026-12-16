"""Record API parity fixtures for the Next.js API (frontend/src/app/api).

Drives the real FastAPI app (TestClient) through seeded, simulated training
blocks on a dedicated Postgres test database, and records every request with
the status and JSON it returned. frontend/src/server/api.test.ts replays the
same requests against the TypeScript route handlers on a fresh database and
must get identical responses.

Needs TEST_DATABASE_URL pointing at a throwaway Postgres database whose name
contains "test" (its public schema is dropped and recreated), e.g.:

    TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/workout_test \
        python scripts/generate_api_fixtures.py [--check]
"""
from __future__ import annotations

import json
import os
import random
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_PATH = ROOT / "frontend" / "src" / "server" / "fixtures" / "api.json"

SCENARIO_SEEDS = (1, 2)
SESSIONS_PER_SCENARIO = 8


def test_database_url() -> str:
    url = os.environ.get("TEST_DATABASE_URL", "").strip()
    if not url:
        raise SystemExit("TEST_DATABASE_URL is not set")
    name = urlparse(url).path.lstrip("/")
    if "test" not in name:
        raise SystemExit(f"Refusing to reset database {name!r}: its name must contain 'test'")
    return url


def _load_api(url: str):
    """Import the API bound to the test database (api/db.py reads DATABASE_URL at import)."""
    os.environ["DATABASE_URL"] = url
    os.environ.pop("SKIP_DB_INIT", None)
    sys.path.insert(0, str(ROOT))
    from api.index import app  # noqa: E402
    import db  # noqa: E402  (api/db.py, shared module object)

    return app, db


def schema_statements(db_module) -> list[str]:
    """DDL for an empty database: SQLAlchemy tables plus the API's read-path indexes."""
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.schema import CreateTable

    dialect = postgresql.dialect()
    statements = [
        str(CreateTable(table).compile(dialect=dialect)).strip()
        for table in db_module.Base.metadata.sorted_tables
    ]
    statements += [
        "CREATE INDEX IF NOT EXISTS idx_exercises_lower_name ON exercises (lower(name))",
        "CREATE INDEX IF NOT EXISTS idx_workout_exercises_workout_exercise ON workout_exercises (workout_id, exercise_id)",
        "CREATE INDEX IF NOT EXISTS idx_sessions_workout_completed_number ON sessions (workout_id, completed, session_number)",
        "CREATE INDEX IF NOT EXISTS idx_sessions_workout_number ON sessions (workout_id, session_number)",
        "CREATE INDEX IF NOT EXISTS idx_sets_workout_exercise_session ON sets (workout_exercise_id, session_id)",
        "CREATE INDEX IF NOT EXISTS idx_sets_session_workout_exercise ON sets (session_id, workout_exercise_id)",
        "CREATE INDEX IF NOT EXISTS idx_sets_logged_at ON sets (logged_at)",
        "CREATE INDEX IF NOT EXISTS idx_feedback_session_muscle ON feedback (session_id, muscle_group)",
        "CREATE INDEX IF NOT EXISTS idx_feedback_muscle_created ON feedback (muscle_group, created_at)",
    ]
    return statements


def reset_database(db_module, statements: list[str]) -> None:
    from sqlalchemy import text

    db_module.engine.dispose()
    with db_module.engine.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
        for statement in statements:
            conn.execute(text(statement))
    db_module.seed_default_data()


class Recorder:
    def __init__(self, client, db_module):
        self.client = client
        self.db = db_module
        self.steps: list[dict] = []

    def request(self, method: str, path: str, body=None, compare: str = "json"):
        response = self.client.request(method, path, json=body)
        step = {"type": "request", "method": method, "path": path, "status": response.status_code}
        if body is not None:
            step["body"] = body
        if compare == "json":
            step["response"] = response.json()
        else:
            step["compare"] = compare
        self.steps.append(step)
        return response.json()

    def sql(self, statement: str) -> None:
        from sqlalchemy import text

        with self.db.engine.begin() as conn:
            conn.execute(text(statement))
        self.steps.append({"type": "sql", "sql": statement})


def _exercises(data: dict) -> list[dict]:
    return [ex for group in data["muscle_groups"].values() for ex in group["exercises"]]


def run_scenario(seed: int, client, db_module) -> list[dict]:
    rng = random.Random(seed)
    rec = Recorder(client, db_module)

    rec.request("GET", "/api/sessions/current")
    for session_index in range(SESSIONS_PER_SCENARIO):
        data = rec.request("GET", "/api/workout-data")
        session_id = data["session_id"]
        muscles = list(data["muscle_groups"])

        # Soreness at the start of the session (sometimes skipped or answered twice).
        for muscle in muscles:
            if rng.random() < 0.15:
                continue
            for _ in range(2 if rng.random() < 0.1 else 1):
                soreness = rng.choice([1, 2, 3, 4])
                body = {"session_id": session_id, "muscle_group": muscle, "soreness": soreness}
                if soreness == 2 and rng.random() < 0.7:
                    body["recovery_days"] = rng.choice([1, 2, 3, 5])
                rec.request("POST", "/api/feedback/soreness", body)

        data = rec.request("GET", f"/api/workout-data?session_id={session_id}")

        for exercise in _exercises(data):
            recs = exercise["recommendations"]
            if rng.random() < 0.4:
                draft = [
                    {"set_number": r["set_number"], "weight": r["weight"] + rng.choice([0, 2.5]), "reps": r["reps"]}
                    for r in recs[: rng.randint(1, len(recs))]
                ]
                rec.request("POST", "/api/sets/draft", {
                    "session_id": session_id, "workout_exercise_id": exercise["we_id"], "rows": draft,
                })
            performed = max(1, len(recs) + rng.choice([-1, 0, 0, 1]))
            weight = recs[0]["weight"] if rng.random() < 0.7 else rng.choice([20.0, 22.25, 27.5, 32.5, 45.0])
            first = recs[0]["reps"] + rng.choice([-2, -1, 0, 0, 1, 2, 4])
            rows = []
            for n in range(1, performed + 1):
                row = {"set_number": n, "weight": weight, "reps": max(1, first - (n - 1))}
                if rng.random() < 0.1:
                    row["done"] = False
                rows.append(row)
            rec.request("POST", "/api/sets/save", {
                "session_id": session_id, "workout_exercise_id": exercise["we_id"], "rows": rows,
            })
            if rng.random() < 0.15:
                # Edit an already-logged set (upsert by set number).
                rec.request("POST", "/api/sets/save", {
                    "session_id": session_id, "workout_exercise_id": exercise["we_id"],
                    "rows": [{"set_number": 1, "weight": weight + 2.5, "reps": max(1, first - 1), "logged": True}],
                })
            if performed > 1 and rng.random() < 0.15:
                # Lower the set count below sets already logged.
                rec.request("POST", "/api/sets/save", {
                    "session_id": session_id, "workout_exercise_id": exercise["we_id"],
                    "rows": [], "set_count": performed - 1,
                })
            if rng.random() < 0.5:
                rec.request("POST", "/api/sets/draft", {
                    "session_id": session_id, "workout_exercise_id": exercise["we_id"], "rows": [],
                })

        rec.request("GET", f"/api/workout-data?session_id={session_id}")

        for muscle in muscles:
            if rng.random() < 0.1:
                continue
            rec.request("POST", "/api/feedback/muscle-group", {
                "session_id": session_id,
                "muscle_group": muscle,
                "soreness": rng.choice([1, 2, 3, 4]),
                "pump": rng.choice([1, 2, 3, 4, 5]),
                "workload": rng.choice([1, 2, 3, 3, 4, 5]),
            })

        rec.request("GET", f"/api/workout-data?session_id={session_id}")
        finished = rec.request("POST", f"/api/sessions/{session_id}/complete")

        # Look back at the session just completed.
        number = data["session_number"]
        rec.request("GET", f"/api/sessions/{number}")
        rec.request("GET", f"/api/workout-data?session_number={number}")

        # Rest days before the next session: move all history back in time.
        gap = rng.choice([1, 2, 2, 3, 4, 6])
        rec.sql(f"UPDATE sets SET logged_at = logged_at - interval '{gap} days'")
        rec.sql(f"UPDATE feedback SET created_at = created_at - interval '{gap} days'")
        rec.request("GET", f"/api/sessions/{finished['session_number']}")

        if session_index == 0:
            rec.request("GET", "/api/sessions/999")
            rec.request("GET", "/api/workout-data?session_id=99999")
            rec.request("GET", "/api/workout-data?session_number=999")
            rec.request("POST", "/api/sessions/99999/complete")
            rec.request("GET", "/api/sessions/abc", compare="status")
            rec.request("GET", "/api/workout-data?session_id=abc", compare="status")
            rec.request("POST", "/api/sets/save", {"session_id": "x", "rows": []}, compare="status")

    rec.request("GET", "/api/sessions/current")
    rec.request("GET", "/api/workout-data")
    return rec.steps


def build_fixtures(url: str) -> dict:
    from fastapi.testclient import TestClient

    app, db_module = _load_api(url)
    statements = schema_statements(db_module)
    # No context manager: skip FastAPI startup (init/seed), the reset does it.
    client = TestClient(app)
    scenarios = []
    for seed in SCENARIO_SEEDS:
        reset_database(db_module, statements)
        scenarios.append({"name": f"training-block-{seed}", "steps": run_scenario(seed, client, db_module)})
    db_module.engine.dispose()
    return {
        "_comment": "Generated by scripts/generate_api_fixtures.py from the FastAPI app. Do not edit by hand.",
        "schema": statements,
        "scenarios": scenarios,
    }


def render(fixtures: dict) -> str:
    lines = ["{", f'  "_comment": {json.dumps(fixtures["_comment"])},', '  "schema": [']
    lines += [
        "    " + json.dumps(s) + ("," if i < len(fixtures["schema"]) - 1 else "")
        for i, s in enumerate(fixtures["schema"])
    ]
    lines += ["  ],", '  "scenarios": [']
    for s_index, scenario in enumerate(fixtures["scenarios"]):
        lines.append(f'    {{"name": {json.dumps(scenario["name"])}, "steps": [')
        steps = scenario["steps"]
        for i, step in enumerate(steps):
            comma = "," if i < len(steps) - 1 else ""
            lines.append("      " + json.dumps(step, separators=(",", ":"), sort_keys=False) + comma)
        lines.append("    ]}" + ("," if s_index < len(fixtures["scenarios"]) - 1 else ""))
    lines += ["  ]", "}"]
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    content = render(build_fixtures(test_database_url()))
    if "--check" in argv:
        current = FIXTURE_PATH.read_text(encoding="utf-8") if FIXTURE_PATH.exists() else ""
        if current != content:
            print(f"{FIXTURE_PATH.relative_to(ROOT)} is stale; run python scripts/generate_api_fixtures.py")
            return 1
        print("API fixtures are up to date.")
        return 0
    FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE_PATH.write_text(content, encoding="utf-8")
    print(f"Wrote {FIXTURE_PATH.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
