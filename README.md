# Workout Progression App

A smart workout tracking app that automatically adjusts your training volume and intensity based on how your muscles respond to each session.

## How It Works

### The Progression System

This app implements **feedback-driven progressive overload** - instead of following a fixed program, it adapts to YOUR body's response:

```
Answer recovery -> Log sets -> Rate pump and workload -> App adjusts next session
```

1. **Before training a muscle** - say how it recovered since you last trained it:
   Never got sore / Healed a while ago (you give the days) / Healed right on time / I'm still sore.
   The app turns this into recovery days using the gap since that muscle was last trained.
2. **You train** - log weight and reps for each set. Sets for a muscle are done in quick
   succession (myo-rep style): logging a set starts a 10-second rest-pause timer that beeps
   and vibrates at zero, then counts your overtime.
3. **You rate the muscle** - after its last set: **Pump** (1-5) and **Workload** (1-5).
4. **App adapts** - the next session adjusts sets by at most one, and rep targets.

Every set is trained to failure - there's no RIR/reps-in-reserve target and no
automatic deload. The feedback-driven +/-1 set adjustment is the only backoff
mechanism for overtraining.

### Progression Rules

| Signal | Action |
|--------|--------|
| Still sore, or recovery took 3+ days | -1 set this session (down to 1) |
| Workload 4+ on the last two sessions, or a 4+ recent average | -1 set |
| Recovered in 1 day or less on two exposures in a row, workload 3 or less | +1 set |
| Anything else | Same sets |
| Rep target | Last session's first-set reps + 1, kept within 8-15 |

Pump is shown in the feedback summary but doesn't change the set count.

**Weights stay the same** - you manually increase weight when you're ready. The app never
auto-increases weight; it suggests it when your first set reaches 15 reps.

### Exercise Rotation

Each session combines three rotations, repeating every 12 sessions:

- **Legs**: Quads (Leg Extension) -> Hamstrings -> Glutes (Hip Thrust). Hamstrings is
  Romanian Deadlift on push days and Leg Curl on pull days
- **Upper**: Push day (Chest/Triceps) alternates with Pull day (Back/Biceps). The pull
  day's main lift alternates Lat Pulldown and Cable Row
- **Shoulders, every session**: alternates Dumbbell Lateral Raise and Dumbbell Upright Row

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
- **Feedback**: Per muscle group with `soreness` (1-4), `recovery_days`, `pump` and `workload` (1-5)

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


