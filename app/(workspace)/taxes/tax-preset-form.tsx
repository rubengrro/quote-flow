"use client";

import Link from "next/link";
import { useActionState } from "react";

import { FormError, SelectField, SubmitButton, TextField } from "@/components/form";
import { ADJUSTMENT_KINDS, ADJUSTMENT_KIND_CODES } from "@/lib/adjustment";
import { CURRENCIES, CURRENCY_CODES } from "@/lib/currency";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { createTaxPresetAction, updateTaxPresetAction } from "./actions";

const KIND_OPTIONS = ADJUSTMENT_KIND_CODES.map((code) => ({
  value: code,
  label: ADJUSTMENT_KINDS[code].label,
}));

const CURRENCY_OPTIONS = CURRENCY_CODES.map((code) => ({
  value: code,
  label: `${code} — ${CURRENCIES[code].label}`,
}));

/** What an existing preset fills the form with. Values arrive already formatted for display. */
export type TaxPresetFormValues = {
  id: string;
  label: string;
  kind: string;
  value: string;
  currency: string;
};

/**
 * One form for both writes.
 *
 * The currency only means something for a fixed amount — a percentage is currency-free — so it is
 * offered here and simply ignored by the parser when the kind is a percentage.
 */
export function TaxPresetForm({
  preset,
  defaultCurrency,
}: {
  preset?: TaxPresetFormValues;
  /** Preselected for a new fixed amount. A percentage refuses a currency outright. */
  defaultCurrency?: string;
}) {
  const [state, action] = useActionState(
    preset ? updateTaxPresetAction : createTaxPresetAction,
    EMPTY_ACTION_STATE,
  );

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      {preset ? <input type="hidden" name="presetId" value={preset.id} /> : null}

      <TextField
        name="label"
        label="Name"
        defaultValue={preset?.label}
        hint="What the client will see beside the amount — VAT, rush fee."
        error={state.fieldErrors?.label}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr]">
        <SelectField
          name="kind"
          label="Kind"
          placeholder="Select"
          defaultValue={preset?.kind}
          options={KIND_OPTIONS}
          error={state.fieldErrors?.kind}
        />
        <TextField
          name="value"
          label="Value"
          inputMode="decimal"
          defaultValue={preset?.value}
          hint="A percentage of the discounted total, or a fixed amount."
          error={state.fieldErrors?.value}
        />
      </div>

      <SelectField
        name="currency"
        label="Currency"
        placeholder="Not needed for a percentage"
        defaultValue={preset ? preset.currency : (defaultCurrency ?? "")}
        options={CURRENCY_OPTIONS}
        hint="Only needed for a fixed amount. A percentage applies to any quote."
        error={state.fieldErrors?.currency}
      />

      <div className="flex items-center gap-3">
        <SubmitButton>{preset ? "Save" : "Create"}</SubmitButton>
        <Link href="/taxes" className="text-sm text-zinc-500 hover:text-zinc-900">
          Cancel
        </Link>
      </div>
    </form>
  );
}
