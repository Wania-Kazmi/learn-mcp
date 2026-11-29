// npm run db:migrate
//
// Applies the SQL files in db/migrations/ to the Neon branch that
// MIGRATION_DATABASE_URL points at (see .env.example).

import { applyMigrations, readMigrations } from "./migrations.ts";
import { asOwner } from "./owner.ts";

const applied = await asOwner((db) => applyMigrations(db, readMigrations("db/migrations")));
console.log(applied.length === 0 ? "Nothing to do: every migration has already run." : `Applied: ${applied.join(", ")}`);
