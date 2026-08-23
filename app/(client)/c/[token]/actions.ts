"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";

import {
  contractUnlockCookieName,
  parseContractChangeRequestInput,
  unlockContractShare,
  parseSignatureInput,
  readUploadedDocument,
  requestContractChanges,
  signSharedContract,
  submitSignedDocument,
  type ChangeRequestRefusal,
  type SigningRefusal,
  type UploadRefusal,
} from "@/lib/data/contract-shares";
import { readField, type ActionState } from "@/lib/form-state";

import { readUnlockProof } from "../../share-unlock";

/**
 * The client half of the contract flow — three actions, reachable without a session.
 *
 * It deliberately does almost nothing itself:
 *
 * - the share token is the whole credential, and it is verified server-side on every call, so
 *   holding a page open does not keep a revoked, expired, or re-keyed link alive;
 * - where a link is access-key protected, the unlock proof is re-checked here too: signing,
 *   asking for changes, and returning a document all require a link this browser has unlocked;
 * - nothing identifies the contract, its version, the deal, or the workspace: all of that is
 *   re-derived from the share inside `signSharedContract`;
 * - the only submitted values are the signer's own stated details, validated at the boundary.
 *
 * `requireWorkspace()` must never appear in this file.
 */
const REFUSAL_MESSAGES: Record<SigningRefusal, string> = {
  "not-found": "This link is no longer available.",
  "not-signable": "This contract is no longer awaiting your signature.",
};

const CHANGE_REQUEST_MESSAGES: Record<ChangeRequestRefusal, string> = {
  "not-found": "This link is no longer available.",
  "not-actionable": "This version of the contract can no longer be changed.",
};

const UPLOAD_MESSAGES: Record<UploadRefusal, string> = {
  "not-found": "This link is no longer available.",
  "not-uploadable": "This version of the contract is no longer awaiting a signed copy.",
  "too-many-submissions":
    "Several signed copies have already been sent for this contract. Please contact the sender directly.",
};

export async function signContractAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseSignatureInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const token = readField(formData, "token");
  const result = await signSharedContract(
    token,
    parsed.value,
    new Date(),
    await readUnlockProof(await contractUnlockCookieName(token)),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Asks for a change to the contract this token opens.
 *
 * The message is the only thing submitted that matters: `requestContractChanges` re-resolves the
 * share, the version, and everything behind it, so nothing here names a contract, a version, a
 * deal, or a workspace. The client never edits the document — the freelancer answers with a new
 * version.
 */
export async function requestContractChangesAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseContractChangeRequestInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const token = readField(formData, "token");
  const result = await requestContractChanges(
    token,
    parsed.value,
    new Date(),
    await readUnlockProof(await contractUnlockCookieName(token)),
  );
  if (!result.ok) return { formError: CHANGE_REQUEST_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Returns a contract the client signed outside QuoteFlow.
 *
 * The file is the only thing submitted, and it is validated before a byte is stored. Uploading
 * completes nothing: the freelancer reviews and confirms the document, which is what wins the
 * deal, so this action neither transitions the contract nor mentions the deal.
 */
export async function submitSignedContractAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = await readUploadedDocument(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const token = readField(formData, "token");
  const result = await submitSignedDocument(
    token,
    parsed.value,
    new Date(),
    await readUnlockProof(await contractUnlockCookieName(token)),
  );
  if (!result.ok) return { formError: UPLOAD_MESSAGES[result.reason] };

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
export async function unlockContractShareAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const result = await unlockContractShare(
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
