# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Use `PROJECT_CONTEXT.md` as the canonical, shared project memory for this repository.

## Architecture

One Next.js app in `frontend/` holds the UI, the API (`src/app/api` route handlers backed by
`src/server/`) and the progression engine (`src/lib/engine/`). Postgres (Neon) is reached with
`pg` and plain SQL. The Python/FastAPI app was retired; it is only in git history.

## Development Commands

Run from `frontend/`:

```bash
npm install
npm run migrate        # needs DATABASE_URL; creates/updates the schema and default data
npm run dev
npm run lint && npx tsc --noEmit
TEST_DATABASE_URL=postgresql://.../workout_test npm test   # db name must contain "test"; it is wiped
npm run build
```

## Key Conventions

- Keep UI logic in `frontend/src/{app,components,hooks}`
- Keep API orchestration in `frontend/src/server/` + `frontend/src/app/api/`
- Keep progression rules pure (no I/O) in `frontend/src/lib/engine/`
- Schema changes are new SQL files in `frontend/src/server/migrations/` (never edit an applied
  one), run against Neon with `npm run migrate` before merging the code that needs them.
  The API never creates or alters tables
- `engine.test.ts` and `api.test.ts` replay frozen fixtures; change a fixture only when a rule
  or response changes on purpose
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
