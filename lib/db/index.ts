import "server-only";

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import { databasePath } from "../persistence-paths";
import * as schema from "./schema";

function createDb() {
  // Resolved here rather than at module scope so the production path rule is evaluated when a
  // connection is actually opened, and reported as this module's failure when it refuses.
  const sqlite = new Database(databasePath());
  sqlite.pragma("journal_mode = WAL");
  // SQLite ignores foreign keys unless this is enabled per connection. The workspace and
  // client references in the schema are only real constraints with it on.
  sqlite.pragma("foreign_keys = ON");
  return drizzle(sqlite, { schema });
}

// `next dev` re-evaluates modules on change; without this each reload would open another
// connection to the same file.
const globalForDb = globalThis as unknown as { db?: ReturnType<typeof createDb> };

export const db = globalForDb.db ?? createDb();

if (process.env.NODE_ENV !== "production") {
  globalForDb.db = db;
}

/**
 * True when a write lost a race against a unique index. Lives here because the error shape is a
 * detail of this driver, not of any feature.
 */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return Reflect.get(error, "code") === "SQLITE_CONSTRAINT_UNIQUE";
}
