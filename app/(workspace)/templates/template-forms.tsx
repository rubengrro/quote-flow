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
import { ADJUSTMENT_KINDS, ADJUSTMENT_KIND_CODES } from "@/lib/adjustment";
import { CHARGE_CATEGORIES, CHARGE_CATEGORY_CODES } from "@/lib/charge-category";
import { CURRENCIES, CURRENCY_CODES, type CurrencyCode } from "@/lib/currency";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import {
  addTemplateChargeAction,
  addTemplateChargeFromPresetAction,
  addTemplateItemAction,
  addTemplateItemFromServiceAction,
  createQuoteTemplateAction,
  updateQuoteTemplateAction,
} from "./actions";

const CARD = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900";

const CURRENCY_OPTIONS = CURRENCY_CODES.map((code) => ({
  value: code,
  label: `${code} — ${CURRENCIES[code].label}`,
}));

const KIND_OPTIONS = ADJUSTMENT_KIND_CODES.map((code) => ({
  value: code,
  label: ADJUSTMENT_KINDS[code].label,
}));

const CATEGORY_OPTIONS = CHARGE_CATEGORY_CODES.map((code) => ({
  value: code,
  label: CHARGE_CATEGORIES[code].label,
}));

/** One catalog entry as a picker offers it — already priced for display by the server. */
export type PickerOption = { id: string; label: string };

export type TemplateFormValues = {
  id: string;
  name: string;
  title: string;
  summary: string;
  timeline: string;
  terms: string;
  currency: string;
};

/** Name, client-facing title, and the currency the content is priced in. */
export function QuoteTemplateForm({
  template,
  defaultCurrency,
}: {
  template?: TemplateFormValues;
  /** Preselected on a new template; an existing one keeps the currency its content is priced in. */
  defaultCurrency?: string;
}) {
  const [state, action] = useActionState(
    template ? updateQuoteTemplateAction : createQuoteTemplateAction,
    EMPTY_ACTION_STATE,
  );

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      {template ? <input type="hidden" name="templateId" value={template.id} /> : null}

      <TextField
        name="name"
        label="Template name"
        defaultValue={template?.name}
        hint="For you — clients never see this."
        error={state.fieldErrors?.name}
      />

      <TextField
        name="title"
        label="Quote title"
        defaultValue={template?.title}
        hint="What the client will see the quote called."
        error={state.fieldErrors?.title}
      />

      <TextAreaField
        name="summary"
        label="Summary and scope"
        defaultValue={template?.summary}
        rows={4}
        hint="Optional. Copied onto the quote."
        error={state.fieldErrors?.summary}
      />

      <TextAreaField
        name="timeline"
        label="Timeline"
        defaultValue={template?.timeline}
        rows={3}
        hint="Optional. Copied onto the quote."
        error={state.fieldErrors?.timeline}
      />

      <TextAreaField
        name="terms"
        label="Commercial terms"
        defaultValue={template?.terms}
        rows={4}
        hint="Optional. Copied onto the quote."
        error={state.fieldErrors?.terms}
      />

      <SelectField
        name="currency"
        label="Currency"
        defaultValue={template?.currency ?? defaultCurrency}
        options={CURRENCY_OPTIONS}
        hint="A template can only be applied to a quote in the same currency."
        error={state.fieldErrors?.currency}
      />

      <div className="flex items-center gap-3">
        <SubmitButton>{template ? "Save" : "Create template"}</SubmitButton>
        <Link href="/templates" className="text-sm text-zinc-500 hover:text-zinc-900">
          Cancel
        </Link>
      </div>
    </form>
  );
}

/** A hand-written line, validated by the quote's own parser with the template's currency. */
export function AddTemplateItemForm({
  templateId,
  currency,
}: {
  templateId: string;
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addTemplateItemAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add line</h2>
      <input type="hidden" name="templateId" value={templateId} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem_10rem]">
        <TextField name="name" label="Description" error={state.fieldErrors?.name} />
        <TextField
          name="quantity"
          label="Quantity"
          inputMode="decimal"
          error={state.fieldErrors?.quantity}
        />
        <TextField
          name="unitPrice"
          label={`Unit price (${currency})`}
          inputMode="decimal"
          error={state.fieldErrors?.unitPrice}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
        <TextField
          name="description"
          label="Details"
          hint="Optional."
          error={state.fieldErrors?.description}
        />
        <TextField name="unit" label="Unit" hint="Optional." error={state.fieldErrors?.unit} />
      </div>

      <SubmitButton>Add line</SubmitButton>
    </form>
  );
}

/** A line copied from the services catalog — the first of the two snapshots on that path. */
export function AddTemplateItemFromServiceForm({
  templateId,
  services,
  currency,
}: {
  templateId: string;
  services: PickerOption[];
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addTemplateItemFromServiceAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add from services</h2>
      <input type="hidden" name="templateId" value={templateId} />
      <FormError state={state} />

      {services.length === 0 ? (
        <p className="text-sm text-zinc-500">
          No services priced in {currency} yet.{" "}
          <Link href="/services/new" className="font-medium text-zinc-900 underline dark:text-zinc-100">
            Add one
          </Link>
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <SelectField
            name="serviceId"
            label="Service"
            placeholder="Select a service"
            options={services.map((service) => ({ value: service.id, label: service.label }))}
            hint="Copied onto the template now, and onto the quote when the template is applied."
            error={state.fieldErrors?.serviceId}
          />
          <SubmitButton>Add</SubmitButton>
        </div>
      )}
    </form>
  );
}

/** A hand-written tax or fee, with the commercial category a preset would have carried. */
export function AddTemplateChargeForm({
  templateId,
  currency,
}: {
  templateId: string;
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addTemplateChargeAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add tax or fee</h2>
      <input type="hidden" name="templateId" value={templateId} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem_9rem_9rem]">
        <TextField name="label" label="Name" error={state.fieldErrors?.label} />
        <SelectField
          name="category"
          label="Category"
          placeholder="Select"
          options={CATEGORY_OPTIONS}
          error={state.fieldErrors?.category}
        />
        <SelectField
          name="valueKind"
          label="Kind"
          placeholder="Select"
          options={KIND_OPTIONS}
          error={state.fieldErrors?.valueKind}
        />
        <TextField
          name="value"
          label={`Value (% or ${currency})`}
          inputMode="decimal"
          error={state.fieldErrors?.value}
        />
      </div>

      <SubmitButton>Add</SubmitButton>
    </form>
  );
}

/** A tax or fee copied from the catalog, category and all. */
export function AddTemplateChargeFromPresetForm({
  templateId,
  presets,
  currency,
}: {
  templateId: string;
  presets: PickerOption[];
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addTemplateChargeFromPresetAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
        Add from taxes and fees
      </h2>
      <input type="hidden" name="templateId" value={templateId} />
      <FormError state={state} />

      {presets.length === 0 ? (
        <p className="text-sm text-zinc-500">
          Nothing reusable that applies to {currency} yet.{" "}
          <Link href="/taxes/new" className="font-medium text-zinc-900 underline dark:text-zinc-100">
            Add one
          </Link>
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <SelectField
            name="presetId"
            label="Tax or fee"
            placeholder="Select"
            options={presets.map((preset) => ({ value: preset.id, label: preset.label }))}
            error={state.fieldErrors?.presetId}
          />
          <SubmitButton>Add</SubmitButton>
        </div>
      )}
    </form>
  );
}
