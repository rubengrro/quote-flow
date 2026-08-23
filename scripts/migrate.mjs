/**
 * Applies the committed migrations to the database `DATABASE_PATH` points at.
 *
 * This exists because `drizzle-kit` is a development dependency, and it has to be: it reads
 * `lib/db/schema.ts` to *generate* migrations, which is authoring work. A production install
 * (`npm ci --omit=dev`) does not have it, so `drizzle-kit migrate` is not a migration path a
 * deployment can use — it would ask a production host to install the toolchain that writes
 * schemas in order to run one.
 *
 * The migrator underneath is `drizzle-orm/better-sqlite3/migrator`, which is already a runtime
 * dependency, and it reads the same `drizzle/` folder and writes the same `__drizzle_migrations`
 * journal that `drizzle-kit migrate` does — a database migrated either way is the same database.
 *
 * Run as an explicit deployment step, never from the application. Nothing in `app/` or `lib/`
 * migrates: a migration that ran per request, or on boot in more than one process, would be a
 * schema change racing a live database.
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { databasePath as resolveDatabasePath } from "../lib/persistence-paths.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsFolder = join(root, "drizzle");

// Resolved through the same module the application uses, so a migration and the running server
// cannot disagree about which file is the database — and so a production run refuses a relative
// path here for exactly the reason it refuses one there.
const databasePath = resolveDatabasePath();

if (!existsSync(migrationsFolder)) {
  console.error(`No migrations found at ${migrationsFolder}.`);
  process.exit(1);
}

const sqlite = new Database(databasePath);
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

try {
  migrate(drizzle(sqlite), { migrationsFolder });
  console.log(`Migrated ${databasePath}.`);
} catch (error) {
  // The message matters more than the stack: a failed migration is read by whoever is deploying.
  console.error(`Migration failed for ${databasePath}:`, error);
  process.exitCode = 1;
} finally {
  sqlite.close();
}
