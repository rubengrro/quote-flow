"use client";

import Link from "next/link";
import { useActionState } from "react";

import { createDealAction } from "@/app/(workspace)/deals/actions";
import {
  FormError,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from "@/components/form";
import { CURRENCIES, CURRENCY_CODES } from "@/lib/currency";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

/** Only the two fields the picker needs — the full client rows stay on the server. */
type ClientOption = { id: string; name: string };

const CURRENCY_OPTIONS = CURRENCY_CODES.map((code) => ({
  value: code,
  label: `${code} — ${CURRENCIES[code].label}`,
}));

export function NewDealForm({
  clients,
  defaultCurrency,
}: {
  clients: ClientOption[];
  /** The workspace's own default. A creation convenience — the deal still fixes its own. */
  defaultCurrency: string;
}) {
  const [state, action] = useActionState(createDealAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />

      <TextField name="title" label="Title" error={state.fieldErrors?.title} />

      <SelectField
        name="clientId"
        label="Client"
        placeholder="Select a client"
        options={clients.map((client) => ({ value: client.id, label: client.name }))}
        error={state.fieldErrors?.clientId}
      />

      <SelectField
        name="currency"
        label="Currency"
        defaultValue={defaultCurrency}
        options={CURRENCY_OPTIONS}
        hint="Fixed for the life of the deal. QuoteFlow does not convert currencies."
        error={state.fieldErrors?.currency}
      />

      <SelectField
        name="contractRequired"
        label="Contract required"
        placeholder="Select"
        options={[
          { value: "no", label: "No — accepting the quote wins the deal" },
          { value: "yes", label: "Yes — a contract must be signed first" },
        ]}
        hint="Decides what happens when the client accepts. Fixed for the life of the deal."
        error={state.fieldErrors?.contractRequired}
      />

      <TextAreaField
        name="description"
        label="Description"
        hint="Optional."
        error={state.fieldErrors?.description}
      />

      <div className="flex items-center gap-3">
        <SubmitButton>Create deal</SubmitButton>
        <Link href="/deals" className="text-sm text-zinc-500 hover:text-zinc-900">
          Cancel
        </Link>
      </div>
    </form>
  );
}
