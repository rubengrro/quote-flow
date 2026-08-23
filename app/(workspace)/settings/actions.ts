"use server";

import { revalidatePath } from "next/cache";

import { requireWorkspace } from "@/lib/data/workspace";
import {
  parseWorkspaceSettingsInput,
  setWorkspaceSettings,
} from "@/lib/data/workspace-settings";
import type { ActionState } from "@/lib/form-state";

/**
 * The workspace's own preferences.
 *
 * The workspace comes from the session, never from the form. Both values are forward-looking: the
 * timezone changes what a *date* means from now on and rewrites no stored instant, and the currency
 * is a creation default that cannot reach anything that already exists.
 */
export async function saveWorkspaceSettingsAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseWorkspaceSettingsInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  await setWorkspaceSettings(workspace.id, parsed.value);

  revalidatePath("/settings");
  revalidatePath("/dashboard");
  return { notice: "Settings saved." };
}
