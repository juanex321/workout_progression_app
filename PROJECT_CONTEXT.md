# Shared Project Context (Agent-Agnostic)

Last updated: 2026-12-03
Repository: `workout_progression_app`

## Purpose

Workout tracking app with adaptive progression. Users log sets, submit muscle-group feedback, and the app adjusts future volume and rep targets based on recent performance and recovery. Every set is trained to failure - there is no RIR phase system or intensity guidance.

## Active Stack

- Next.js frontend in `frontend/`
- FastAPI backend in `api/`
- SQLAlchemy ORM
- PostgreSQL via `DATABASE_URL` in hosted environments
- SQLite fallback for local scripts/dev flows
- Alembic for schema migrations

## Core Files

- `frontend/src/app/page.tsx`: primary UI route
- `frontend/src/components/`: workout UI components
- `frontend/src/hooks/`: React Query hooks for frontend data flow
- `api/index.py`: FastAPI entry point
- `api/routes/`: sessions, exercises, feedback, and progression endpoints
- `api/db.py`: the single source of DB config and models
- `api/services.py`: API-layer CRUD/service logic
- `progression.py`: set/rep recommendation logic
- `plan.py`: session exercise rotation and defaults
- `db.py`: shim that loads `api/db.py` as module `db` for scripts, tests and Alembic
- `init_db.py`: initial schema/seed setup

## Database Model Snapshot

Defined in `api/db.py` (root `db.py` re-exports the same module):

- `Program`
- `Workout`
- `Exercise`
- `WorkoutExercise`
- `Session`
- `Set`
- `Feedback`

## Progression System

- Every set is trained to failure within a fixed rep range - no RIR phases, no
  automatic deload/wave-reset. This was removed 2026-07-23; see the "Remove RIR
  phase system" commit if the history is ever needed.
- Primary adjustment: sets up/down from feedback trends (bounded +/-1 per session)
- Secondary adjustment: reps increase by 1 when performance supports it
- Weights are generally user-driven, not auto-progressed aggressively

Main entry points:

- `progression.py::recommend_weights_and_reps`
- `progression.py::adjust_sets_based_on_feedback`
- `progression.py::gather_progression_context` + `recommend_from_context`: plain-data contract

TypeScript engine (migration step 2, not yet used by the app):

- `frontend/src/lib/engine/` is a pure port of the progression core and `plan.py`
- `scripts/generate_engine_fixtures.py` records Python inputs/outputs to
  `frontend/src/lib/engine/fixtures/progression.json`; `npm test` must match them all
- After changing any progression rule, update both engines and regenerate the
  fixtures; `test_engine_fixtures.py` fails while they are stale

## Runtime and Env

Frontend:

- `frontend` runs on Vercel
- `API_MODE` (build-time env) picks who answers `/api/*`:
  - `python` (default): `frontend/next.config.js` forwards to `BACKEND_URL` (FastAPI)
  - `next`: the TypeScript route handlers in `frontend/src/app/api` answer, using `DATABASE_URL`
- Rollback from `next` = unset `API_MODE` and redeploy

Next.js API (migration step 3, off by default):

- `frontend/src/server/` ports `api/` (services, workout-data assembly, progression queries)
  on plain parameterized SQL via `pg`; recommendations use `frontend/src/lib/engine`
- `scripts/generate_api_fixtures.py` drives the FastAPI app through simulated training blocks
  on a throwaway Postgres (`TEST_DATABASE_URL`, name must contain "test") and records every
  request/response to `frontend/src/server/fixtures/api.json`
- `frontend/src/server/api.test.ts` replays them against the route handlers; responses must match
- After changing API behaviour, change both APIs and regenerate; `test_api_fixtures.py` fails while stale
- The schema is still owned by `api/db.py` + Alembic; the TypeScript API never creates tables

Backend:

- `api` runs as FastAPI on Vercel (project `workout-progression-api-candidate`, Python 3.12)
- Deployed manually via `scripts/package_vercel_api.py`; merging to `main` does not redeploy it
- Render (`render.yaml`) is kept as a rollback target; frontend Preview/Development `BACKEND_URL` points there
- Hosted DB (Neon) is supplied through `DATABASE_URL`

DB URL resolution (`api/db.py`):

1. `DATABASE_URL`
2. local SQLite fallback at `workout.db` (refused on hosted runtimes)

Useful commands:

- `pip install -r requirements.txt` (API deps + pytest/alembic; hosts install `api/requirements.txt`)
- `python init_db.py`
- `uvicorn api.index:app --reload --port 8000`
- `cd frontend && npm run dev`
- `python -m pytest` (whole suite; safe in one process)

## CI

`.github/workflows/ci.yml` runs on every PR and on pushes to `main`:

- Backend: `python -m pytest` on Python 3.12 (production runtime) with `DATABASE_URL` empty and a Postgres service as `TEST_DATABASE_URL`
- Frontend: `npm run lint`, `npx tsc --noEmit`, `npm test` (engine + API parity, with Postgres), `npm run build` in both API modes

PRs merge to `main` only after CI is green.

## Working Conventions

- Keep frontend changes inside `frontend/`
- Keep API request/response work in `api/routes/` and `api/services.py`
- Keep business rules in `progression.py`
- Use `with get_session() as db:` for root DB operations
- Shared root progression modules must remain safe to import from the API runtime

## Risks / Attention Points

- Hosted Postgres and local SQLite paths both exist, so DB changes need coverage for both
- Models live only in `api/db.py`; never re-add model definitions to root `db.py`

## Quick Orientation Path

1. Read `README.md`
2. Inspect `frontend/src/app/page.tsx` and related hooks/components
3. Trace the matching `api/routes/*` handler and `api/services.py`
4. Validate progression changes in `progression.py`
5. Run the relevant frontend/API/test checks
