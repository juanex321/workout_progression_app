// npm run migrate: bring the database at DATABASE_URL up to date.
import { Client } from "pg";

import { databaseUrl } from "../src/server/db";
import { runMigrations } from "../src/server/migrate";

async function main() {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  try {
    const applied = await runMigrations(client as never);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Schema already up to date.");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
