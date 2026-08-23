import "server-only";

import { cookies } from "next/headers";

/**
 * Reads the unlock proof this browser holds for one share, given the cookie name its boundary
 * resolved from the token.
 *
 * Lives here rather than in `lib/data/*` because it is the one part of the flow that belongs to the
 * request: the data layer must stay callable without a request context, and it already refuses to
 * open anything when the proof it is handed is missing or wrong.
 */
export async function readUnlockProof(cookieName: string | null): Promise<string | undefined> {
  if (!cookieName) return undefined;

  const store = await cookies();
  return store.get(cookieName)?.value;
}
