"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  createService,
  deleteService,
  parseServiceInput,
  updateService,
} from "@/lib/data/services";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

/**
 * The catalog's three writes.
 *
 * Each resolves the workspace itself — Server Actions are reachable by direct POST, so the layout
 * that rendered the form guarantees nothing — and a submitted service id is re-read inside that
 * workspace before anything is written to it.
 *
 * None of these can reach a quote. A quote line copied from a service keeps its own text and its
 * own numbers, so editing or removing the catalog entry changes only the catalog.
 */
export async function createServiceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseServiceInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  await createService(workspace.id, parsed.value);

  revalidatePath("/services");
  redirect("/services");
}

export async function updateServiceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseServiceInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await updateService(
    workspace.id,
    readField(formData, "serviceId"),
    parsed.value,
  );
  if (!result.ok) return { formError: "That service is no longer available." };

  revalidatePath("/services");
  redirect("/services");
}

export async function deleteServiceAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await deleteService(workspace.id, readField(formData, "serviceId"));

  revalidatePath("/services");
  redirect("/services");
}
