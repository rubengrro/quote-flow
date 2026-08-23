"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  createTaxPreset,
  deleteTaxPreset,
  parseTaxPresetInput,
  updateTaxPreset,
} from "@/lib/data/tax-presets";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

/**
 * The tax and fee catalog's three writes.
 *
 * Each resolves the workspace itself, and a submitted preset id is re-read inside that workspace
 * before anything is written to it. None of these can reach a quote: a charge copied from a preset
 * holds its own label, kind, and value, so editing or removing the preset moves no total.
 */
export async function createTaxPresetAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseTaxPresetInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  await createTaxPreset(workspace.id, parsed.value);

  revalidatePath("/taxes");
  redirect("/taxes");
}

export async function updateTaxPresetAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseTaxPresetInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await updateTaxPreset(workspace.id, readField(formData, "presetId"), parsed.value);
  if (!result.ok) return { formError: "That tax or fee is no longer available." };

  revalidatePath("/taxes");
  redirect("/taxes");
}

export async function deleteTaxPresetAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await deleteTaxPreset(workspace.id, readField(formData, "presetId"));

  revalidatePath("/taxes");
  redirect("/taxes");
}
