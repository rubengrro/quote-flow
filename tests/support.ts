import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { db } from "../lib/db/index.ts";
import { users, workspaces } from "../lib/db/schema.ts";

// The generated migrations are the schema under test — not a hand-written copy of it.
migrate(db, { migrationsFolder: join(import.meta.dirname, "../drizzle") });

export { db };

/** Creates a freelancer account and returns the id of the workspace it owns. */
export function createWorkspace(name: string): string {
  const userId = randomUUID();
  const workspaceId = randomUUID();
  const now = new Date();

  db.insert(users)
    .values({
      id: userId,
      email: `${userId}@example.test`,
      name,
      passwordHash: "not-a-real-hash",
      createdAt: now,
    })
    .run();

  db.insert(workspaces)
    .values({ id: workspaceId, ownerUserId: userId, name, createdAt: now })
    .run();

  return workspaceId;
}
