"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";

import {
  decideSharedQuote,
  quoteUnlockCookieName,
  unlockQuoteShare,
  parseChangeRequestInput,
  type DecisionRefusal,
} from "@/lib/data/quote-shares";
import { readField, type ActionState } from "@/lib/form-state";

import { readUnlockProof } from "../../share-unlock";

/**
 * The client half of the quote flow. These are the only Server Actions reachable without a
 * session, and they deliberately do almost nothing themselves:
 *
 * - the share token is the whole credential, and it is verified server-side on every call —
 *   holding a page open does not keep a revoked, expired, or re-keyed link alive;
 * - where a link is access-key protected, the unlock proof is re-checked here too: a consequential
 *   action can never be taken on a link this browser has not actually unlocked;
 * - which decision is being taken is a constant in each action, not a form field, so there is no
 *   decision, id, status, amount, or workspace for a submission to influence;
 * - `decideSharedQuote` re-derives the version and whether it may still be decided.
 *
 * `requireWorkspace()` must never appear in this file.
 */
const REFUSAL_MESSAGES: Record<DecisionRefusal, string> = {
  "not-found": "This link is no longer available.",
  "not-decidable": "This quote is no longer awaiting your decision.",
};

async function decide(
  formData: FormData,
  decision: "accepted" | "rejected",
): Promise<ActionState> {
  const token = readField(formData, "token");
  const result = await decideSharedQuote(
    token,
    decision,
    null,
    new Date(),
    await readUnlockProof(await quoteUnlockCookieName(token)),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

export async function acceptQuoteAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return decide(formData, "accepted");
}

export async function rejectQuoteAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return decide(formData, "rejected");
}

export async function requestQuoteChangesAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseChangeRequestInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const token = readField(formData, "token");
  const result = await decideSharedQuote(
    token,
    "changes_requested",
    parsed.value,
    new Date(),
    await readUnlockProof(await quoteUnlockCookieName(token)),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Exchanges an access key for the unlock proof this browser carries afterwards.
 *
 * The cookie is httpOnly and sameSite=lax so it cannot be read by script or sent from another
 * site, and it names one share: unlocking one link never unlocks another. It proves only that the
 * key was right at that moment — revocation, expiry, and a regenerated key are all re-checked on
 * every later request.
 *
 * One message for every failure. Telling a visitor whether the link exists would defeat the point.
 */
export async function unlockQuoteShareAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const result = await unlockQuoteShare(
    readField(formData, "token"),
    readField(formData, "accessKey"),
  );

  if (!result.ok) return { fieldErrors: { accessKey: "That key does not open this link." } };

  const store = await cookies();
  store.set(result.cookie.name, result.cookie.value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: result.cookie.maxAgeSeconds,
  });

  refresh();
  return {};
}
