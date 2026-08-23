import "server-only";

import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { cache } from "react";

import { auth } from "../../auth";
import { hashPassword } from "../auth/password";
import { db, isUniqueViolation } from "../db";
import { DEFAULT_TIMEZONE } from "../timezone";
import { DEFAULT_WORKSPACE_CURRENCY } from "./workspace-settings";
import { users, workspaces, type Workspace } from "../db/schema";

/**
 * The only place workspace identity is established.
 *
 * The session supplies a user id and nothing else; the workspace is read from the database on
 * every request. No route parameter, form field, cookie, or client prop can influence which
 * workspace a request operates on.
 *
 * `cache` deduplicates the lookup within a single request, so a layout and its pages share one
 * resolution instead of querying per component.
 */
export const getCurrentWorkspace = cache(async (): Promise<Workspace | null> => {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;

  const workspace = (
    await db.select().from(workspaces).where(eq(workspaces.ownerUserId, userId)).limit(1)
  ).at(0);

  return workspace ?? null;
});

/**
 * Fail-closed entry point for everything inside the workspace. Every read and write of owned
 * data must start from the id this returns.
 */
export async function requireWorkspace(): Promise<Workspace> {
  const workspace = await getCurrentWorkspace();
  if (!workspace) redirect("/sign-in");
  return workspace;
}

export type RegisterInput = {
  name: string;
  email: string;
  password: string;
};

/**
 * Creates the account and its workspace together. A user without a workspace could sign in but
 * own nothing, so both rows are written in one transaction.
 */
export async function registerUserWithWorkspace(
  input: RegisterInput,
): Promise<{ ok: true; userId: string } | { ok: false; reason: "email-taken" }> {
  // Hashing is async and the better-sqlite3 transaction callback is synchronous.
  const passwordHash = await hashPassword(input.password);
  const userId = randomUUID();
  const now = new Date();

  try {
    db.transaction((tx) => {
      tx.insert(users)
        .values({
          id: userId,
          email: input.email,
          name: input.name,
          passwordHash,
          createdAt: now,
        })
        .run();

      tx.insert(workspaces)
        .values({
          id: randomUUID(),
          ownerUserId: userId,
          name: input.name,
          // Deliberate starting points, not guesses: UTC is exactly how dates behaved before a
          // workspace could have a timezone, and the first supported currency is a neutral
          // default the freelancer changes in settings.
          timezone: DEFAULT_TIMEZONE,
          defaultCurrency: DEFAULT_WORKSPACE_CURRENCY,
          createdAt: now,
        })
        .run();
    });
  } catch (error) {
    // The unique index on users.email is the authority, so a lost race lands here too.
    if (isUniqueViolation(error)) return { ok: false, reason: "email-taken" };
    throw error;
  }

  return { ok: true, userId };
}
