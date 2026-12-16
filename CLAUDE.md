# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Use `PROJECT_CONTEXT.md` as the canonical, shared project memory for this repository.

## Architecture

Important import detail:

- `api/index.py` inserts `api/` ahead of the repo root on `sys.path`
- Bare imports like `from db import ...` resolve to `api/db.py` inside the API runtime
- Shared modules such as `progression.py` still import `db` by bare name, so they pick up `api/db.py` when running under the API
- Root `db.py` is only a shim that loads `api/db.py` as module `db`, so scripts, tests, Alembic and the API all share one model stack

## Development Commands

Set `BACKEND_URL` when the API is not on `http://localhost:8000`.

### Root scripts and tests
```bash
pip install -r requirements.txt
python init_db.py
python -m pytest
python scripts/generate_engine_fixtures.py   # after any progression rule change
TEST_DATABASE_URL=postgresql://.../workout_test python scripts/generate_api_fixtures.py  # after API changes
cd frontend && TEST_DATABASE_URL=... npm test  # engine + API parity
```

## Key Conventions

- Keep UI logic in `frontend/`
- Keep API orchestration in `api/`, mirrored in `frontend/src/server/` + `frontend/src/app/api/` (keep both in lockstep until the Python API is retired)
- Keep progression logic in `progression.py`, mirrored in `frontend/src/lib/engine/` (keep both in lockstep)
- Use `with get_session() as db:` for root DB operations
- Database URL resolution in `api/db.py`: `DATABASE_URL` env var, then local SQLite fallback
- Define models only in `api/db.py`; root `db.py` must stay a shim
- Frontend writes go through the offline outbox (`frontend/src/lib/offline/`), never straight `fetch`; write endpoints must stay idempotent upserts

## Progression System

Every set is trained to failure - there is no RIR phase system and no automatic
deload. Key points:

- Sets adjust by recent feedback with a bounded plus/minus 1 change per session
- Soreness is answered at the start of a session and applies to that session's sets.
  It is converted to `recovery_days` (days until the last exposure stopped being sore,
  using the gap since that muscle was last trained); "Healed a while ago" asks for the
  days. Still sore or 3+ days → -1; 1 day or less on two exposures in a row → +1
- Days are calendar days in `APP_TIMEZONE` (default `America/New_York`), not UTC
- Rep target formula: `target_reps = last_reps + 1`, clamped to `[MIN_TARGET_REPS, MAX_TARGET_REPS]`
- Weight is carried forward unchanged; the user decides when to add weight
