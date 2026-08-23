"use client";

import { useActionState } from "react";

import { FormError, SelectField, SubmitButton, TextField } from "@/components/form";
import { LOSS_REASONS, LOSS_REASON_CODES } from "@/lib/deal-status";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { markDealLostAction } from "../actions";

const REASON_OPTIONS = LOSS_REASON_CODES.map((code) => ({
  value: code,
  label: LOSS_REASONS[code].label,
}));

/**
 * Closing a deal that did not come off.
 *
 * Deliberately explicit: a client declining a quote does not do this, because one refused proposal
 * is not the same as the opportunity ending. Both fields are optional — a freelancer who does not
 * know why should not have to guess.
 */
export function LoseDealForm({ dealId }: { dealId: string }) {
  const [state, action] = useActionState(markDealLostAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-3 space-y-4">
      <FormError state={state} />
      <input type="hidden" name="dealId" value={dealId} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[14rem_1fr]">
        <SelectField
          name="reason"
          label="Reason"
          placeholder="Not recorded"
          options={REASON_OPTIONS}
          error={state.fieldErrors?.reason}
        />
        <TextField
          name="note"
          label="Note"
          hint="Optional, for you only."
          error={state.fieldErrors?.note}
        />
      </div>

      <SubmitButton>Mark as lost</SubmitButton>
      <p className="text-xs text-zinc-500">
        Closes the opportunity. The quote, the contract, and everything the client did stay exactly
        as they are, and their links keep working until you revoke them.
      </p>
    </form>
  );
}
