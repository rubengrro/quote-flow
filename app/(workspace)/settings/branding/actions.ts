"use server";

import { revalidatePath } from "next/cache";

import {
  clearBrandLogo,
  parseBrandingInput,
  readUploadedLogo,
  setBranding,
  setBrandLogo,
} from "@/lib/data/branding";
import { requireWorkspace } from "@/lib/data/workspace";
import type { ActionState } from "@/lib/form-state";

/**
 * The branding settings writes.
 *
 * Each resolves the workspace itself, and every value is validated against `lib/branding.ts` or
 * `lib/brand-logo.ts` before it is stored — these end up in a stylesheet and an `<img>` on a page
 * shown to someone else's client.
 *
 * None of this can reach a document already sent: a sent version carries its own snapshot.
 */
export async function saveBrandingAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseBrandingInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  await setBranding(workspace.id, parsed.value);

  revalidatePath("/settings/branding");
  return { notice: "Branding saved. It applies to documents you send from now on." };
}

export async function uploadBrandLogoAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = await readUploadedLogo(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  await setBrandLogo(workspace.id, parsed.value);

  revalidatePath("/settings/branding");
  return { notice: "Logo saved." };
}

export async function clearBrandLogoAction(): Promise<void> {
  const workspace = await requireWorkspace();

  await clearBrandLogo(workspace.id);
  revalidatePath("/settings/branding");
}
