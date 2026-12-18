-- Baseline: the schema as the retired Python app (api/db.py + Alembic 001-007)
-- left it in production. Every statement is idempotent, so this is a no-op on
-- the existing Neon database and creates everything on a fresh one.

CREATE TABLE IF NOT EXISTS exercises (
  id SERIAL PRIMARY KEY,
  name VARCHAR NOT NULL,
  muscle_group VARCHAR
);

CREATE TABLE IF NOT EXISTS programs (
  id SERIAL PRIMARY KEY,
  name VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS workouts (
  id SERIAL PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES programs (id),
  name VARCHAR NOT NULL,
  day_label VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id SERIAL PRIMARY KEY,
  workout_id INTEGER NOT NULL REFERENCES workouts (id),
  session_number INTEGER NOT NULL,
  rotation_index INTEGER NOT NULL,
  date DATE NOT NULL,
  completed INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id SERIAL PRIMARY KEY,
  workout_id INTEGER NOT NULL REFERENCES workouts (id),
  exercise_id INTEGER NOT NULL REFERENCES exercises (id),
  order_index INTEGER NOT NULL,
  target_sets INTEGER NOT NULL,
  target_reps INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions (id),
  workout_exercise_id INTEGER REFERENCES workout_exercises (id),
  muscle_group VARCHAR,
  soreness INTEGER,
  pump INTEGER,
  workload INTEGER,
  recovery_days INTEGER,
  created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  CONSTRAINT uq_feedback_session_muscle UNIQUE (session_id, muscle_group)
);
-- Older databases predate this column (Alembic 007).
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS recovery_days INTEGER;

CREATE TABLE IF NOT EXISTS set_drafts (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions (id),
  workout_exercise_id INTEGER NOT NULL REFERENCES workout_exercises (id),
  payload VARCHAR NOT NULL,
  updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  CONSTRAINT uq_set_draft_session_exercise UNIQUE (session_id, workout_exercise_id)
);

CREATE TABLE IF NOT EXISTS sets (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions (id),
  workout_exercise_id INTEGER NOT NULL REFERENCES workout_exercises (id),
  set_number INTEGER NOT NULL,
  weight FLOAT,
  reps INTEGER,
  logged_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  CONSTRAINT uq_set_session_exercise_number UNIQUE (session_id, workout_exercise_id, set_number)
);

CREATE INDEX IF NOT EXISTS idx_exercises_lower_name ON exercises (lower(name));
CREATE INDEX IF NOT EXISTS idx_workout_exercises_workout_exercise ON workout_exercises (workout_id, exercise_id);
CREATE INDEX IF NOT EXISTS idx_sessions_workout_completed_number ON sessions (workout_id, completed, session_number);
CREATE INDEX IF NOT EXISTS idx_sessions_workout_number ON sessions (workout_id, session_number);
CREATE INDEX IF NOT EXISTS idx_sets_workout_exercise_session ON sets (workout_exercise_id, session_id);
CREATE INDEX IF NOT EXISTS idx_sets_session_workout_exercise ON sets (session_id, workout_exercise_id);
CREATE INDEX IF NOT EXISTS idx_sets_logged_at ON sets (logged_at);
CREATE INDEX IF NOT EXISTS idx_feedback_session_muscle ON feedback (session_id, muscle_group);
CREATE INDEX IF NOT EXISTS idx_feedback_muscle_created ON feedback (muscle_group, created_at);
