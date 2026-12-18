# Workout Progression App

A smart workout tracking app that automatically adjusts your training volume and intensity based on how your muscles respond to each session.

## How It Works

### The Progression System

This app implements **feedback-driven progressive overload** - instead of following a fixed program, it adapts to YOUR body's response:

```
Log Sets -> Submit Feedback -> App Adjusts Next Session
```

1. **You train** - Log weight, reps for each set
2. **You rate the session** - After finishing all exercises for a muscle group, rate:
   - **Soreness** (1-4): How sore/fatigued does the muscle feel?
   - **Pump** (1-4): How good was the pump?
   - **Workload** (1-4): Was it too easy, just right, or too much?
3. **App adapts** - Next session automatically adjusts:
   - **Sets** (primary): Increase if under-stimulated, decrease if overtrained
   - **Reps** (secondary): Increase by 1 if hitting all targets (up to 15)

Every set is trained to failure - there's no RIR/reps-in-reserve target and no
automatic deload. The feedback-driven +/-1 set adjustment is the only backoff
mechanism for overtraining.

### Progression Rules

| Feedback Pattern | Action |
|------------------|--------|
| Low soreness + Low pump + Low workload | +1 set (no upper cap) |
| High soreness OR High workload | -1 set (down to the muscle's minimum) |
| First set hits target reps | +1 rep (up to 15) |

**Weights stay the same** - you manually increase weight when you're ready. The app never auto-increases weight.

### Exercise Rotation

The app rotates through exercises automatically:

- **Hamstrings**: Romanian deadlifts (50 lb starting weight) on push/chest days; leg curls on pull/back days
- **Upper**: Push day (Chest/Triceps) alternates with Pull day (Back/Biceps)
- **Every session**: Lateral raises for shoulders

## Tech Stack

| Component | Technology |
|-----------|------------|
| App and API | Next.js 16 (TypeScript), route handlers in `frontend/src/app/api` |
| Database | PostgreSQL (Neon), via `pg` with plain SQL |
| Hosting | Vercel |
| Offline | Writes queue on the phone and sync in the background; a service worker keeps the app shell |

## Project Structure

```
workout_progression_app/
└── frontend/
    ├── scripts/migrate.ts      # `npm run migrate`: apply schema migrations + seed data
    └── src/
        ├── app/                # Pages and the API route handlers (app/api)
        ├── components/, hooks/ # UI
        ├── lib/engine/         # Progression rules and exercise rotation (pure, no I/O)
        ├── lib/offline/        # Outbox, saved workout copy, sync
        └── server/             # Database access, services, migrations/*.sql
```

## Database Schema

```
Program (1) ─── (*) Workout (1) ─── (*) WorkoutExercise ─── Exercise
                        │                    │
                        │                    │
                   Session (1) ───────── (*) Set
                        │
                        └─── (*) Feedback (per muscle group)
```

### Key Models

- **Session**: A single workout instance with `rotation_index` to track exercise rotation
- **Set**: Logged set with `weight`, `reps`, `logged_at`
- **Feedback**: Per muscle group with `soreness`, `pump`, `workload` (1-4 scale)

The schema lives in `frontend/src/server/migrations/` as plain SQL files, applied in name
order by `npm run migrate` and recorded in the `schema_migrations` table.

## Quick Start

### Local Development

You need Node 22 and a Postgres database (any local one works).

```bash
git clone <repo-url>
cd workout_progression_app/frontend
npm install
cp .env.example .env.local   # then set DATABASE_URL
npm run migrate              # create the tables and default data
npm run dev                  # http://localhost:3000
```

Tests: `TEST_DATABASE_URL=postgresql://.../workout_test npm test` (the database name must
contain "test"; it is wiped).

### Deployment

| Piece | Where it runs | How it deploys |
|-------|---------------|----------------|
| App + API (`frontend/`) | Vercel project `workout-progression-app` | Automatically from GitHub (previews per PR, production from `main`) |
| Database | Neon Postgres | `DATABASE_URL` on the Vercel project (Production and Preview) |

A schema change is a new file in `frontend/src/server/migrations/`. Run `npm run migrate`
against Neon (with its `DATABASE_URL`) before merging code that needs it.

## Configuration

Edit `frontend/src/lib/engine/plan.ts` to customize the rotation and defaults:

```ts
// Hamstring exercise by upper-body focus
export const HAMSTRING_PUSH_EXERCISE = "Romanian Deadlift";
export const HAMSTRING_PULL_EXERCISE = "Leg Curl";

// Default targets
export const DEFAULT_TARGET_SETS = 4;
export const DEFAULT_TARGET_REPS = 10;
```

## License

MIT License


