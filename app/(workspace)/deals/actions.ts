"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createDeal, markDealLost, parseDealInput, parseDealLossInput } from "@/lib/data/deals";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField, type ActionState } from "@/lib/form-state";

export async function createDealAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseDealInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const result = await createDeal(workspace.id, parsed.value);
  if (!result.ok) {
    // The submitted client id is not in this workspace. Say no more than that.
    return { fieldErrors: { clientId: "Choose a client from your workspace." } };
  }

  revalidatePath("/deals");
  redirect(`/deals/${result.deal.id}`);
}

/**
 * Marks a deal lost — the freelancer's own decision, and the only way a deal ever becomes `lost`.
 *
 * The deal id came from a form, so `markDealLost` re-reads it inside the workspace this session
 * owns and refuses anything that is not still open. Nothing about the quote, the contract, or any
 * client's record changes: this says the opportunity is over, not that history was different.
 */
export async function markDealLostAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspace = await requireWorkspace();

  const parsed = parseDealLossInput(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };

  const dealId = readField(formData, "dealId");
  const result = await markDealLost(workspace.id, dealId, parsed.value);

  if (!result.ok) {
    return {
      formError:
        result.reason === "not-open"
          ? "This deal is already closed."
          : "That deal is no longer available.",
    };
  }

  revalidatePath("/deals");
  revalidatePath(`/deals/${dealId}`);
  return {};
}
