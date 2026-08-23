"use client";

import Link from "next/link";
import { useActionState } from "react";

import {
  FormError,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from "@/components/form";
import { CURRENCIES, CURRENCY_CODES } from "@/lib/currency";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { createServiceAction, updateServiceAction } from "./actions";

const CURRENCY_OPTIONS = CURRENCY_CODES.map((code) => ({
  value: code,
  label: `${code} — ${CURRENCIES[code].label}`,
}));

/** What an existing service fills the form with. Amounts arrive already formatted for display. */
export type ServiceFormValues = {
  id: string;
  name: string;
  description: string;
  unitPrice: string;
  currency: string;
  unit: string;
};

/**
 * One form for both writes: creating a catalog entry and editing one.
 *
 * The service id travels as a hidden field on the edit form and is re-read inside the workspace
 * before anything is written — it names a row, it does not authorize the write.
 */
export function ServiceForm({
  service,
  defaultCurrency,
}: {
  service?: ServiceFormValues;
  /** Preselected on a new service; an existing one keeps whatever it was priced in. */
  defaultCurrency?: string;
}) {
  const [state, action] = useActionState(
    service ? updateServiceAction : createServiceAction,
    EMPTY_ACTION_STATE,
  );

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      {service ? <input type="hidden" name="serviceId" value={service.id} /> : null}

      <TextField
        name="name"
        label="Name"
        defaultValue={service?.name}
        hint="What the client will see on the quote line."
        error={state.fieldErrors?.name}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr_8rem]">
        <SelectField
          name="currency"
          label="Currency"
          defaultValue={service?.currency ?? defaultCurrency}
          options={CURRENCY_OPTIONS}
          error={state.fieldErrors?.currency}
        />
        <TextField
          name="unitPrice"
          label="Default price"
          inputMode="decimal"
          defaultValue={service?.unitPrice}
          error={state.fieldErrors?.unitPrice}
        />
        <TextField
          name="unit"
          label="Unit"
          defaultValue={service?.unit}
          hint="Optional — hour, day, page."
          error={state.fieldErrors?.unit}
        />
      </div>

      <TextAreaField
        name="description"
        label="Notes"
        defaultValue={service?.description}
        hint="Optional, and for you only — this is not copied onto a quote."
        error={state.fieldErrors?.description}
      />

      <div className="flex items-center gap-3">
        <SubmitButton>{service ? "Save service" : "Create service"}</SubmitButton>
        <Link href="/services" className="text-sm text-zinc-500 hover:text-zinc-900">
          Cancel
        </Link>
      </div>
    </form>
  );
}
