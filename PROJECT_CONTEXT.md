# Shared Project Context (Agent-Agnostic)

Last updated: 2026-12-18
Repository: `workout_progression_app`

## Purpose

Workout tracking app with adaptive progression. Users log sets, submit muscle-group feedback, and the app adjusts future volume and rep targets based on recent performance and recovery. Every set is trained to failure - there is no RIR phase system or intensity guidance.

## Active Stack

- One Next.js 16 app in `frontend/` (TypeScript): UI, API route handlers and progression engine
- PostgreSQL (Neon) via `DATABASE_URL`, accessed with `pg` and plain parameterized SQL
- Schema as plain SQL migrations, applied by `npm run migrate`
- Hosted on Vercel; installable PWA with offline logging
- The Python/FastAPI app was retired on 2026-12-18 (git history has it)

## Core Files

- `frontend/src/app/straight-sets/page.tsx`: the workout screen (`app/page.tsx` re-exports it)
- `frontend/src/components/`, `frontend/src/hooks/`: UI and React Query hooks
- `frontend/src/app/api/`: route handlers (sessions, workout-data, sets, feedback, health)
- `frontend/src/server/`: database access (`db.ts`), services, workout-data assembly,
  progression queries (`progressionData.ts`), seed data, migrations
- `frontend/src/server/migrations/*.sql` + `migrate.ts`: schema; `frontend/scripts/migrate.ts` is the CLI
- `frontend/src/lib/engine/`: pure progression rules (`progression.ts`) and rotation (`plan.ts`)
- `frontend/src/lib/offline/`: outbox, saved workout copy, sync
- `frontend/src/proxy.ts`: optional shared app key on `/api/*`

## Database Model Snapshot

Tables (see `frontend/src/server/migrations/0001_baseline.sql`):

- `programs`, `workouts`, `exercises`, `workout_exercises`
- `sessions` (`rotation_index`, `completed`)
- `sets` (unique per session + exercise + set number)
- `feedback` (one row per session + muscle group; nullable `recovery_days`: days until
  soreness from the previous exposure cleared, 0 = never sore)
- `set_drafts` (server-side autosave of in-progress sets)
- `schema_migrations` (which migration files have run)

## Progression System

- Every set is trained to failure within a fixed rep range - no RIR phases, no
  automatic deload/wave-reset. This was removed 2026-07-23; see the "Remove RIR
  phase system" commit if the history is ever needed.
- Primary adjustment: sets up/down from feedback trends (bounded +/-1 per session)
- Secondary adjustment: reps increase by 1 when performance supports it
- Weights are user-driven, never auto-progressed
- Soreness is asked before the session. With "Healed a while ago" the user also
  gives recovery days; otherwise `deriveRecoveryDays` infers them from days
  since the muscle was last trained. Fast or slow recovery feeds today's set count.
- Days are calendar days in `APP_TIMEZONE` (default `America/New_York`)
- A completed session's recovery days are kept when its feedback is edited with the same
  soreness (the "days since last trained" gap no longer applies); the UI hides Edit there
- Rotation (`TOTAL_WORKOUTS` in `server/services.ts`) is 12 sessions: LCM of the 3 leg
  focuses and the 4-session pull-main cycle (Lat Pulldown / Cable Row). 6 repeated Lat Pulldown

Main entry points (`frontend/src/lib/engine/`):

- `recommendFromContext`: sets, reps and weights for one exercise from a plain-data context
- `ProgressionQueries.gatherContext` (`frontend/src/server/progressionData.ts`) builds that context
- `feedbackAdjustment`, `deriveRecoveryDays`, `getSessionExercises`

Tests that guard the rules:

- `engine.test.ts` replays `lib/engine/fixtures/progression.json`, recorded from the
  retired Python engine and now frozen
- `server/api.test.ts` replays `server/fixtures/api.json`: two simulated training blocks of
  requests and the exact responses expected
- Change a fixture only when a rule or response changes on purpose, and say so in the PR.
  Deliberate changes so far: recovery days on feedback edits (#54) and the 12-session
  rotation (#55); these are bug fixes, don't restore the old values

## Runtime and Env

- Vercel project `workout-progression-app`, auto-deployed from GitHub (previews per PR,
  production from `main`)
- `DATABASE_URL`: Neon connection string (Sensitive, Production and Preview). `db.ts`
  accepts pasted forms (`psql '...'`, quotes) and spells `sslmode=require` as `verify-full`,
  which is what pg already does
- `APP_TIMEZONE`: optional, default `America/New_York`
- `NEXT_PUBLIC_APP_KEY`: optional; when set, `/api/*` (except `/api/health`) needs it in
  `x-app-key`, which the app sends. Build-time: redeploy after changing it
- Initial load uses one bootstrap request, `GET /api/workout-data`, which fills the per-session React Query cache

Schema changes:

- Add a new file `frontend/src/server/migrations/NNNN_name.sql` (never edit an applied one)
- Run `DATABASE_URL=<neon url> npm run migrate` from `frontend/` before merging code that
  needs it; it applies pending files in order, records them, then seeds default data
- The API never creates or alters tables
- `0001_baseline.sql` is idempotent: on the existing Neon database it only records itself

Offline-first logging (`frontend/src/lib/offline/`):

- Every write (logged sets, drafts, soreness, feedback) goes through the outbox (`outbox.ts`):
  saved to localStorage first, shown on screen at once, sent in order in the background,
  retried with backoff on network/5xx errors, dropped (and reported) on 4xx
- Safe to resend because every write endpoint is an upsert; keep it that way
- Only the newest draft/soreness/feedback per key is kept; logged sets always send in order
- The in-progress workout is saved on the phone (`snapshot.ts`): last server response plus
  synced writes; queued writes are applied on read (`applyWrite.ts` mirrors the server)
- Reads time out after 10 s and fall back to that copy; the UI then retries every 20 s.
  Session navigation also times out at 10 s and Finish at 15 s (safe to retry)
- Finishing a session needs the server: it flushes the outbox first and refuses while
  anything is still queued
- `public/sw.js` keeps the app shell (pages, `/_next/static`) on the phone; it never touches `/api/*`.
  Registered in production builds only
- `SyncStatus` shows queued/syncing/refused changes; hidden when everything is synced.
  The refused banner stacks above the others and offers Reload
- If a write endpoint's behaviour changes, update `applyWrite.ts` to match

Useful commands (from `frontend/`):

- `npm run dev`
- `npm run migrate` (needs `DATABASE_URL`)
- `TEST_DATABASE_URL=postgresql://.../workout_test npm test` (db name must contain "test"; it is wiped)
- `npm run lint`, `npx tsc --noEmit`, `npm run build`

## CI

`.github/workflows/ci.yml` runs on every PR and on pushes to `main`: `npm run lint`,
`npx tsc --noEmit`, `npm test` (engine + API replay + migrations, with a Postgres service),
`npm run build`.

PRs merge to `main` only after CI is green.

## Working Conventions

- Keep UI in `components/`, `hooks/` and `app/`; API orchestration in `src/server/` + `src/app/api/`
- Keep progression rules pure in `src/lib/engine/` (no I/O); database reads for them in `progressionData.ts`
- Frontend writes go through the offline outbox, never straight `fetch`; write endpoints stay idempotent upserts
- Server code (`src/server/`) must never be imported from client components
- Route handlers range-check input (`inRange`, `requireSetRow` in `server/http.ts`): scales
  follow `lib/feedbackLabels.ts`; bad input is a 422, which the outbox drops
- `getCurrentSession` takes a per-workout advisory lock so concurrent requests can't each
  create a session; every caller runs in `withTransaction`
- Workout loads call `ProgressionQueries.prefetch` (batched queries); keep new per-exercise
  lookups batched there
- Rest-pause timer: `lib/restTimer.ts` + `components/RestTimer.tsx`; logging a set starts
  10 s (`REST_SECONDS`), each log restarts it, it stops when the muscle's sets are all logged
  or its card unmounts

## Risks / Attention Points

- Production and Preview share the Neon database: preview deployments write real data
- A migration must be run against Neon by hand before the code that needs it is merged
- The frozen fixtures are the only record of the original Python behaviour (apart from the
  deliberate fixes listed under Progression System tests); review fixture diffs carefully

## Quick Orientation Path

1. Read `README.md`
2. Inspect `frontend/src/app/straight-sets/page.tsx` and related hooks/components
3. Trace the matching `frontend/src/app/api/*` handler and `frontend/src/server/` service
4. Validate progression changes in `frontend/src/lib/engine/` and its tests
5. Run lint, type check, tests and build
