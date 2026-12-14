// Baseline data for a fresh database: the TypeScript port of seed_default_data
// in api/db.py (exercise catalog, one program, one workout). Idempotent.

import type { Db } from "./db";
import { EXERCISE_MUSCLE_GROUPS } from "@/lib/engine";

export async function seedDefaultData(db: Db): Promise<void> {
  const names = Object.keys(EXERCISE_MUSCLE_GROUPS);
  const existing = await db.query<{ name: string }>(
    "SELECT name FROM exercises WHERE lower(name) = ANY($1::text[])",
    [names.map((name) => name.toLowerCase())],
  );
  const existingNames = new Set(existing.rows.map((row) => row.name.toLowerCase()));
  for (const [name, muscleGroup] of Object.entries(EXERCISE_MUSCLE_GROUPS)) {
    if (!existingNames.has(name.toLowerCase())) {
      await db.query("INSERT INTO exercises (name, muscle_group) VALUES ($1, $2)", [name, muscleGroup]);
    }
  }

  let program = (await db.query<{ id: number }>("SELECT id FROM programs ORDER BY id LIMIT 1")).rows[0];
  if (!program) {
    program = (
      await db.query<{ id: number }>("INSERT INTO programs (name) VALUES ('Full Body IV') RETURNING id")
    ).rows[0];
  }
  const workout = await db.query("SELECT id FROM workouts WHERE program_id = $1 LIMIT 1", [program.id]);
  if (!workout.rows.length) {
    await db.query(
      "INSERT INTO workouts (program_id, name, day_label) VALUES ($1, 'Week 1 Day 1', 'W1D1')",
      [program.id],
    );
  }
}
