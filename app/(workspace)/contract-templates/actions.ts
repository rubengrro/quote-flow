"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  createContractTemplate,
  deleteContractTemplate,
  parseContractTemplateInput,
  updateContractTemplate,
} from "@/lib/data/contract-templates";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

/**
 * The contract template catalog's three writes.
 *
 * Each resolves the workspace itself, and a submitted template id is re-read inside that workspace
 * before anything is written. None can reach a contract: applying a template copies its text, and
 * the contract version owns the copy from that moment.
 */
export async function createContractTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseContractTemplateInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const template = await createContractTemplate(workspace.id, parsed.value);

  revalidatePath("/contract-templates");
  redirect(`/contract-templates/${template.id}`);
}

export async function updateContractTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseContractTemplateInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await updateContractTemplate(
    workspace.id,
    readField(formData, "templateId"),
    parsed.value,
  );
  if (!result.ok) return { formError: "That template is no longer available." };

  revalidatePath("/contract-templates");
  return {};
}

export async function deleteContractTemplateAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await deleteContractTemplate(workspace.id, readField(formData, "templateId"));

  revalidatePath("/contract-templates");
  redirect("/contract-templates");
}
