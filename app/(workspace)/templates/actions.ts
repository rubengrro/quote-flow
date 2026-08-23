"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  addTemplateCharge,
  addTemplateChargeFromPreset,
  addTemplateItem,
  addTemplateItemFromService,
  createQuoteTemplate,
  deleteQuoteTemplate,
  getQuoteTemplate,
  parseQuoteTemplateInput,
  removeTemplateCharge,
  removeTemplateItem,
  updateQuoteTemplate,
  type QuoteTemplateRefusal,
} from "@/lib/data/quote-templates";
import { parseQuoteChargeInput, parseQuoteItemInput } from "@/lib/data/quotes";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

const REFUSAL_MESSAGES: Record<QuoteTemplateRefusal, string> = {
  "unknown-template": "That template is no longer available.",
  "unknown-item": "That line is no longer on the template.",
  "unknown-charge": "That tax or fee is no longer on the template.",
  "unknown-service": "That service is no longer in your catalog.",
  "unknown-preset": "That tax or fee is no longer in your catalog.",
  "currency-mismatch": "That is priced in another currency. This template cannot convert it.",
  "too-many-items": "This template already has the maximum number of lines.",
  "too-many-charges": "This template already has the maximum number of taxes and fees.",
};

/**
 * The template editor's writes.
 *
 * Every one resolves the workspace itself, and a submitted template, service, preset, line, or
 * charge id is re-read inside that workspace before anything is written. The template's own stored
 * currency — never a form field — is what amounts are parsed with, so a submission cannot change
 * how its own numbers are read.
 *
 * None of these can reach a quote: applying a template copies its content, and the copy is owned
 * by the quote version from that moment.
 */
export async function createQuoteTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseQuoteTemplateInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const template = await createQuoteTemplate(workspace.id, parsed.value);

  revalidatePath("/templates");
  redirect(`/templates/${template.id}`);
}

export async function updateQuoteTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseQuoteTemplateInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await updateQuoteTemplate(
    workspace.id,
    readField(formData, "templateId"),
    parsed.value,
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  revalidatePath("/templates");
  return {};
}

export async function deleteQuoteTemplateAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await deleteQuoteTemplate(workspace.id, readField(formData, "templateId"));

  revalidatePath("/templates");
  redirect("/templates");
}

/** Resolves the template a submission names, inside the workspace, or nothing. */
async function loadTemplate(formData: FormData) {
  const workspace = await requireWorkspace();
  const templateId = readField(formData, "templateId");
  if (!templateId) return null;

  const template = await getQuoteTemplate(workspace.id, templateId);
  return template ? { workspaceId: workspace.id, templateId, template } : null;
}

export async function addTemplateItemAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadTemplate(formData);
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-template"] };

  // The template's own currency decides how the amounts are read.
  const parsed = parseQuoteItemInput(formData, loaded.template.template.currency);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await addTemplateItem(loaded.workspaceId, loaded.templateId, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  revalidatePath(`/templates/${loaded.templateId}`);
  return {};
}

export async function addTemplateItemFromServiceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadTemplate(formData);
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-template"] };

  const result = await addTemplateItemFromService(
    loaded.workspaceId,
    loaded.templateId,
    readField(formData, "serviceId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  revalidatePath(`/templates/${loaded.templateId}`);
  return {};
}

export async function addTemplateChargeAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadTemplate(formData);
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-template"] };

  const parsed = parseQuoteChargeInput(formData, loaded.template.template.currency);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await addTemplateCharge(loaded.workspaceId, loaded.templateId, parsed.value);
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  revalidatePath(`/templates/${loaded.templateId}`);
  return {};
}

export async function addTemplateChargeFromPresetAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const loaded = await loadTemplate(formData);
  if (!loaded) return { formError: REFUSAL_MESSAGES["unknown-template"] };

  const result = await addTemplateChargeFromPreset(
    loaded.workspaceId,
    loaded.templateId,
    readField(formData, "presetId"),
  );
  if (!result.ok) return { formError: REFUSAL_MESSAGES[result.reason] };

  revalidatePath(`/templates/${loaded.templateId}`);
  return {};
}

export async function removeTemplateItemAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await removeTemplateItem(workspace.id, readField(formData, "itemId"));
  revalidatePath(`/templates/${readField(formData, "templateId")}`);
}

export async function removeTemplateChargeAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await removeTemplateCharge(workspace.id, readField(formData, "chargeId"));
  revalidatePath(`/templates/${readField(formData, "templateId")}`);
}
