# Shared Project Context (Agent-Agnostic)

Last updated: 2026-12-14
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
- `api/bootstrap.py`: explicit API-side DB init (`python -m api.bootstrap`): tables, indexes, seed data
- `scripts/package_vercel_api.py`: builds the allowlisted API folder for hand deploys to Vercel

## Database Model Snapshot

Defined in `api/db.py` (root `db.py` re-exports the same module):

- `Program`
- `Workout`
- `Exercise`
- `WorkoutExercise`
- `Session`
- `Set`
- `Feedback` (includes nullable `recovery_days`: days until soreness from the previous exposure cleared; 0 = never sore)
- `SetDraft` (server-side autosave of in-progress sets)

## Progression System

- Every set is trained to failure within a fixed rep range - no RIR phases, no
  automatic deload/wave-reset. This was removed 2026-07-23; see the "Remove RIR
  phase system" commit if the history is ever needed.
- Primary adjustment: sets up/down from feedback trends (bounded +/-1 per session)
- Secondary adjustment: reps increase by 1 when performance supports it
- Weights are generally user-driven, not auto-progressed aggressively
- Soreness is asked before the session. With "Healed a while ago" the user also
  gives recovery days; otherwise `derive_recovery_days` infers them from days
  since the muscle was last trained. Fast or slow recovery feeds today's set count.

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

Hosting details and the deploy procedure are in `HOSTING_MIGRATION.md`.

Frontend:

- `frontend` runs on Vercel (project `workout-progression-app`), auto-deployed from Git `main`
- `API_MODE` (build-time env) picks who answers `/api/*`:
  - `python` (code default): `frontend/next.config.js` rewrites to `BACKEND_URL` (FastAPI) at build time
  - `next`: the TypeScript route handlers in `frontend/src/app/api` answer, using `DATABASE_URL`
- Production runs `API_MODE=next` (set on the Vercel project, with `DATABASE_URL` as a sensitive
  var on Production and Preview); the FastAPI project stays deployed as the rollback
- Rollback from `next` = remove `API_MODE` on the frontend project and redeploy
- Initial load uses one bootstrap request, `GET /api/workout-data`, which fills the per-session React Query cache

Offline-first logging (migration step 4, `frontend/src/lib/offline/`):

- Every write (logged sets, drafts, soreness, feedback) goes through the outbox (`outbox.ts`):
  saved to localStorage first, shown on screen at once, sent in order in the background,
  retried with backoff on network/5xx errors, dropped (and reported) on 4xx
- Safe to resend because every write endpoint is an upsert; keep it that way
- Only the newest draft/soreness/feedback per key is kept; logged sets always send in order
- The in-progress workout is saved on the phone (`snapshot.ts`): last server response plus
  synced writes; queued writes are applied on read (`applyWrite.ts` mirrors the server)
- Reads time out after 10 s and fall back to that copy; the UI then retries every 20 s
- Finishing a session needs the server: it flushes the outbox first and refuses while
  anything is still queued
- `public/sw.js` keeps the app shell (pages, `/_next/static`) on the phone; it never touches `/api/*`.
  Registered in production builds only
- `SyncStatus` shows queued/syncing/refused changes; hidden when everything is synced
- If a write endpoint's behaviour changes, update `applyWrite.ts` to match

Post-workout summary (`frontend/src/server/summary.ts`, Next.js API only):

- `POST /api/sessions/{id}/summary` (finished sessions only, else 409) builds compact facts
  (today's sets, the sets from the last time each exercise was done, feedback labels) and asks
  Claude (`claude-opus-5-5`, structured JSON output, server-side refusal fallback) for a recap:
  headline, wins, things to watch, targets for next time
- Needs `ANTHROPIC_API_KEY` (Sensitive var on the frontend Vercel project); without it the route
  answers 503 and the card says summaries aren't available
- Nothing is stored server-side: the phone keeps each summary in localStorage
  (`workout_summary_v1:{sessionId}`), so it is generated once per session per device
- The summary card opens automatically after Finish; past finished sessions show a
  "Summarize this session" button. Not available in `API_MODE=python` (no FastAPI route)

Next.js API (migration step 3, live in production):

- `frontend/src/server/` ports `api/` (services, workout-data assembly, progression queries)
  on plain parameterized SQL via `pg`; recommendations use `frontend/src/lib/engine`
- `scripts/generate_api_fixtures.py` drives the FastAPI app through simulated training blocks
  on a throwaway Postgres (`TEST_DATABASE_URL`, name must contain "test") and records every
  request/response to `frontend/src/server/fixtures/api.json`
- `frontend/src/server/api.test.ts` replays them against the route handlers; responses must match
- After changing API behaviour, change both APIs and regenerate; `test_api_fixtures.py` fails while stale
- The schema is still owned by `api/db.py` + Alembic; the TypeScript API never creates tables

Backend:

- `api` runs as FastAPI on Vercel (project `workout-progression-api-candidate`, Python 3.12, alias
  `workout-progression-api-candidate.vercel.app`), region `iad1`, Fluid compute
- **Not Git-connected**: API changes must be repackaged with `scripts/package_vercel_api.py`
  and deployed by hand after merging, or production keeps running the old API
- Database: Neon Postgres via `DATABASE_URL` (Production only; Preview has none, so add a
  Neon test-branch secret before preview testing)
- `SKIP_DB_INIT=true` skips create_all/indexes/seed on startup; `ensure_schema_columns()`
  still adds new nullable columns. Other schema changes need an Alembic migration
- Render was the API host until 2026-10-16 and is retired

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
- Frontend and API deploy separately; a merged API change is not live until it is deployed by hand

## Quick Orientation Path

1. Read `README.md`
2. Inspect `frontend/src/app/page.tsx` and related hooks/components
3. Trace the matching `api/routes/*` handler and `api/services.py`
4. Validate progression changes in `progression.py`
5. Run the relevant frontend/API/test checks
