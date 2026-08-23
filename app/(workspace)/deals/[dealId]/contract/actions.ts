"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import {
  parseContractShareAccessInput,
  regenerateContractShareKey,
  revokeContractShare,
  shareContractVersion,
  type ContractShareRefusal,
} from "@/lib/data/contract-shares";
import {
  applyContractTemplate,
  confirmContractSubmission,
  createContractForDeal,
  createContractRevision,
  getContractForDeal,
  parseContractDraftInput,
  sendContractVersion,
  updateContractDraft,
  type ContractRefusal,
} from "@/lib/data/contracts";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

const REFUSAL_MESSAGES: Record<ContractRefusal | ContractShareRefusal, string> = {
  "not-sent": "Send the contract before sharing it with the client.",
  "unknown-share": "That link no longer exists.",
  "nothing-to-send": "Write the agreement before sending it.",
  "unknown-deal": "That deal is no longer available.",
  "unknown-contract": "That contract is no longer available.",
  "unknown-version": "That version of the contract is no longer available.",
  "already-exists": "This deal already has a contract.",
  "contract-not-required": "This deal does not require a contract.",
  "quote-not-accepted": "A contract follows an accepted quote. This deal's quote has not been accepted.",
  "deal-not-open": "This deal is closed.",
  "not-editable": "This contract has been sent and can no longer be edited.",
  "not-revisable": "A revision starts from a version the client asked to change.",
  "not-current": "That is not the current version of this contract.",
  "already-revised": "A newer version of this contract already exists.",
  "unknown-submission": "That signed copy is no longer available.",
  "not-confirmable": "This contract has already been completed.",
  "unknown-template": "That template is no longer in your catalog.",
  "not-initializable":
    "A template starts a contract off. This draft already has text, so clear it first if you want to start again.",
};

/**
 * Starts the deal's contract.
 *
 * The form carries a deal id and nothing else: whether that deal may have a contract at all is
 * re-derived in `createContractForDeal` from the stored deal and its accepted quote, inside the
 * workspace the session owns. A submitted id for another workspace's deal is `unknown-deal`.
 */
export async function createContractAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();
  const dealId = readField(formData, "dealId");

  const result = await createContractForDeal(workspace.id, dealId);
  if (!result.ok) {
    if (result.reason === "unknown-deal") redirect("/deals");
    return { formError: REFUSAL_MESSAGES[result.reason] };
  }

  redirect(`/deals/${dealId}/contract`);
}

/**
 * Saves the draft. The version being written is resolved from the submitted deal id through the
 * workspace's own contract, so the form never names a version — and `updateContractDraft` still
 * re-reads that version and refuses anything but a draft.
 */
export async function saveContractDraftAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const contract = await getContractForDeal(workspace.id, readField(formData, "dealId"));
  if (!contract) return { formError: REFUSAL_MESSAGES["unknown-contract"] };

  const parsed = parseContractDraftInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await updateContractDraft(workspace.id, contract.version.id, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  // The form redisplays what was just saved, so without this a save looks the same as no save.
  return { notice: "Draft saved." };
}

/**
 * Prepares this draft from a contract template.
 *
 * The form carries a deal id and a template id, and neither is authority: the version comes from
 * the workspace's own contract and must still be a draft, and the template is re-read inside the
 * workspace. What is copied is copied once, and the accepted quote the contract formalizes is
 * untouched.
 */
export async function applyContractTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const contract = await getContractForDeal(workspace.id, readField(formData, "dealId"));
  if (!contract) return { formError: REFUSAL_MESSAGES["unknown-contract"] };

  const result = await applyContractTemplate(
    workspace.id,
    contract.version.id,
    readField(formData, "templateId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Sends the deal's current contract version.
 *
 * The form carries a deal id; the version is resolved from the workspace's own contract, and
 * `sendContractVersion` still refuses anything that is not a draft — which is what makes a
 * version sendable exactly once.
 */
export async function sendContractAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const contract = await getContractForDeal(workspace.id, readField(formData, "dealId"));
  if (!contract) return { formError: REFUSAL_MESSAGES["unknown-contract"] };

  const result = await sendContractVersion(workspace.id, contract.version.id);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Answers a change request with a new draft. The version being revised is the deal's current one,
 * resolved from the workspace — the form carries only the deal id.
 *
 * On success the new draft *is* the current version, so the page shows it without being told
 * which version to open, and the previous one keeps its own links and change requests.
 */
export async function createContractRevisionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const contract = await getContractForDeal(workspace.id, readField(formData, "dealId"));
  if (!contract) return { formError: REFUSAL_MESSAGES["unknown-contract"] };

  const result = await createContractRevision(workspace.id, contract.version.id);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Opens a client link on the deal's current contract version, with the access controls chosen.
 *
 * A generated key is returned once — only its hash is stored — so this response is the single
 * opportunity to show it. It is never logged and cannot be read back.
 */
export async function createContractShareAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const contract = await getContractForDeal(workspace.id, readField(formData, "dealId"));
  if (!contract) return { formError: REFUSAL_MESSAGES["unknown-contract"] };

  const parsed = parseContractShareAccessInput(formData, new Date(), workspace.timezone);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await shareContractVersion(workspace.id, contract.version.id, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return result.accessKey
    ? { notice: `Access key: ${result.accessKey} — copy it now, it cannot be shown again.` }
    : {};
}

/**
 * Replaces a contract link's access key.
 *
 * The share id is untrusted and re-read inside the workspace. The old key, and every unlock issued
 * under it, stops working immediately; the contract version is not touched.
 */
export async function regenerateContractShareKeyAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const result = await regenerateContractShareKey(workspace.id, readField(formData, "shareId"));
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {
    notice: `New access key: ${result.accessKey} — copy it now. The previous key no longer works.`,
  };
}

/** The share id is untrusted; `revokeContractShare` re-reads it inside the workspace. */
export async function revokeContractShareAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await revokeContractShare(workspace.id, readField(formData, "shareId"));
  refresh();
}

/**
 * Accepts a returned signed contract as genuine, which is what completes the manual path.
 *
 * The submission id comes from the form, so it is nothing but input: `confirmContractSubmission`
 * re-reads the submission, its version, its contract, and the deal inside the workspace this
 * session owns, and one belonging to anyone else is simply not found. Uploading returned a
 * document; this is the freelancer's own act of agreeing that it is the signed contract.
 */
export async function confirmSignedDocumentAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const result = await confirmContractSubmission(
    workspace.id,
    readField(formData, "submissionId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}
