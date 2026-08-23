"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import {
  parseShareAccessInput,
  regenerateQuoteShareKey,
  revokeQuoteShare,
  shareQuoteVersion,
  type ShareRefusal,
} from "@/lib/data/quote-shares";
import {
  addQuoteCharge,
  addQuoteChargeFromPreset,
  applyQuoteTemplate,
  addQuoteItem,
  addQuoteItemFromService,
  createQuoteForDeal,
  createQuoteRevision,
  getQuoteForDeal,
  parseQuoteChargeInput,
  parseQuoteDiscountInput,
  parseQuoteItemInput,
  parseQuoteSendInput,
  parseQuoteContentInput,
  removeQuoteCharge,
  removeQuoteItem,
  sendQuoteVersion,
  setQuoteDiscount,
  setQuoteContent,
  updateQuoteItem,
  type QuoteDetail,
  type QuoteRefusal,
} from "@/lib/data/quotes";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

const REFUSAL_MESSAGES: Record<QuoteRefusal | ShareRefusal, string> = {
  "unknown-deal": "That deal is no longer available.",
  "already-exists": "This deal already has a quote.",
  "unknown-quote": "That quote is no longer available.",
  "unknown-version": "That version of the quote is no longer available.",
  "unknown-item": "That line item is no longer on the quote.",
  "unknown-charge": "That tax or fee is no longer on the quote.",
  "unknown-service": "That service is no longer in your catalog.",
  "unknown-preset": "That tax or fee is no longer in your catalog.",
  "unknown-template": "That template is no longer in your catalog.",
  "not-initializable":
    "A template starts a quote off. This draft already has content, so apply it to an empty draft or clear this one first.",
  "currency-mismatch": "That service is priced in another currency. This quote cannot convert it.",
  "unknown-share": "That link no longer exists.",
  "not-editable": "This quote has been sent and can no longer be edited.",
  "not-revisable": "This version cannot be revised: a draft is edited directly, and an accepted or rejected quote is final.",
  "not-current": "That is not the current version of this quote.",
  "already-revised": "A newer version of this quote already exists.",
  "not-sent": "Send the quote before sharing it with the client.",
  "too-many-items": "This quote already has the maximum number of line items.",
  "too-many-charges": "This quote already has the maximum number of taxes and fees.",
  "nothing-to-send": "Add at least one line item before sending this quote.",
};

/**
 * Resolves the quote version a submission is talking about, from the submitted deal id, scoped to
 * the workspace the session actually owns. Every mutation below therefore names an exact version
 * the server resolved, and parses amounts with that version's own currency — the form never gets
 * to say which version or which currency it is using.
 */
async function loadQuote(
  dealId: string,
): Promise<{ workspaceId: string; timezone: string; detail: QuoteDetail } | null> {
  const workspace = await requireWorkspace();
  if (!dealId) return null;

  const detail = await getQuoteForDeal(workspace.id, dealId);
  // The timezone travels with the workspace, so a date a freelancer picked means the day they meant.
  return detail
    ? { workspaceId: workspace.id, timezone: workspace.timezone, detail }
    : null;
}

export async function createQuoteAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();
  const dealId = readField(formData, "dealId");

  const result = await createQuoteForDeal(workspace.id, dealId);
  if (!result.ok && result.reason === "unknown-deal") redirect("/deals");

  redirect(`/deals/${dealId}/quote`);
}

export async function addQuoteItemAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseQuoteItemInput(formData, loaded.detail.version.currency);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await addQuoteItem(loaded.workspaceId, loaded.detail.version.id, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Copies a service onto the quote as a new line.
 *
 * The form carries a deal id and a service id, and neither is authority: the version is resolved
 * from the workspace's own quote and must still be a draft, and the service is re-read inside the
 * workspace. What is copied is copied once — the line does not remember where it came from.
 */
export async function addQuoteItemFromServiceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const result = await addQuoteItemFromService(
    loaded.workspaceId,
    loaded.detail.version.id,
    readField(formData, "serviceId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Copies a reusable tax or fee onto the quote.
 *
 * The same shape as adding a service: the version comes from the workspace's own quote and must
 * still be a draft, the preset id is re-read inside the workspace, and what is copied is copied
 * once — the charge does not remember where it came from.
 */
export async function addQuoteChargeFromPresetAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const result = await addQuoteChargeFromPreset(
    loaded.workspaceId,
    loaded.detail.version.id,
    readField(formData, "presetId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/**
 * Prepares this draft from a template.
 *
 * The form carries a deal id and a template id, and neither is authority: the version comes from
 * the workspace's own quote and must still be a draft, and the template is re-read inside the
 * workspace. What is copied is copied once — the quote does not remember the template.
 */
export async function applyQuoteTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const result = await applyQuoteTemplate(
    loaded.workspaceId,
    loaded.detail.version.id,
    readField(formData, "templateId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

export async function updateQuoteItemAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseQuoteItemInput(formData, loaded.detail.version.currency);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await updateQuoteItem(
    loaded.workspaceId,
    readField(formData, "itemId"),
    parsed.value,
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

export async function removeQuoteItemAction(formData: FormData): Promise<void> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return;

  await removeQuoteItem(loaded.workspaceId, readField(formData, "itemId"));
  refresh();
}

export async function addQuoteChargeAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseQuoteChargeInput(formData, loaded.detail.version.currency);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await addQuoteCharge(loaded.workspaceId, loaded.detail.version.id, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

export async function removeQuoteChargeAction(formData: FormData): Promise<void> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return;

  await removeQuoteCharge(loaded.workspaceId, readField(formData, "chargeId"));
  refresh();
}

/**
 * Sends the current version, then opens the first client link for it.
 *
 * Both steps re-resolve the version from the workspace the session owns; the form only ever
 * carries the deal id and the validity date. If the link fails to be created the version is
 * still sent — and the quote page offers to create one — rather than the send being lost.
 */
export async function sendQuoteAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseQuoteSendInput(formData, new Date(), loaded.timezone);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const versionId = loaded.detail.version.id;
  const sent = await sendQuoteVersion(loaded.workspaceId, versionId, parsed.value);
  if (!sent.ok) return { formError: REFUSAL_MESSAGES[sent.reason] };

  const shared = await shareQuoteVersion(loaded.workspaceId, versionId);
  if (!shared.ok) return { formError: REFUSAL_MESSAGES[shared.reason] };

  refresh();
  return {};
}

/** Opens a further link, which is how a revoked one is replaced. */
/**
 * Opens a client link on the deal's current version, with the access controls the freelancer chose.
 *
 * When a key is generated it is returned here *once*: only its hash is stored, so this response is
 * the single opportunity to show it. It is never logged, and no later read can recover it.
 */
export async function createQuoteShareAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseShareAccessInput(formData, new Date(), loaded.timezone);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await shareQuoteVersion(
    loaded.workspaceId,
    loaded.detail.version.id,
    parsed.value,
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  // Shown once, as a notice rather than an error: there is nothing wrong, and there is no second
  // chance to read it.
  return result.accessKey
    ? { notice: `Access key: ${result.accessKey} — copy it now, it cannot be shown again.` }
    : {};
}

/**
 * Replaces a link's access key.
 *
 * The share id is untrusted and re-read inside the workspace. The old key — and every unlock a
 * client already holds — stops working immediately, and the document is not touched at all.
 */
export async function regenerateQuoteShareKeyAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const result = await regenerateQuoteShareKey(workspace.id, readField(formData, "shareId"));
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {
    notice: `New access key: ${result.accessKey} — copy it now. The previous key no longer works.`,
  };
}

export async function revokeQuoteShareAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await revokeQuoteShare(workspace.id, readField(formData, "shareId"));
  refresh();
}

/**
 * Answers a change request with a new draft. The version being revised is the deal's current
 * one, resolved from the workspace — the form carries only the deal id.
 *
 * On success the new draft *is* the current version, so the quote page shows it without needing
 * to be told which version to open.
 */
export async function createQuoteRevisionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const result = await createQuoteRevision(loaded.workspaceId, loaded.detail.version.id);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return {};
}

/** What the client reads: the title, and the scope, timing, and terms beside it. */
export async function setQuoteContentAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseQuoteContentInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await setQuoteContent(loaded.workspaceId, loaded.detail.version.id, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  // A save that changes text the freelancer is already looking at is otherwise indistinguishable
  // from one that silently failed, so it says so.
  return { notice: "Quote content saved." };
}

export async function setQuoteDiscountAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadQuote(readField(formData, "dealId"));
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-quote"] };

  const parsed = parseQuoteDiscountInput(formData, loaded.detail.version.currency);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await setQuoteDiscount(loaded.workspaceId, loaded.detail.version.id, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  refresh();
  return { notice: parsed.value === null ? "Discount removed." : "Discount saved." };
}
