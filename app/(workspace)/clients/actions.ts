"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createClient, parseClientInput } from "@/lib/data/clients";
import { requireWorkspace } from "@/lib/data/workspace";
import type { ActionState } from "@/lib/form-state";

export async function createClientAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // Server Actions are reachable by direct POST, so the workspace is resolved here rather than
  // relying on the layout that rendered the form.
  const workspace = await requireWorkspace();

  const parsed = parseClientInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  await createClient(workspace.id, parsed.value);

  revalidatePath("/clients");
  redirect("/clients");
}
