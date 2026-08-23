"use client";

import Link from "next/link";
import { useActionState } from "react";

import {
  CONTROL_CLASS,
  DANGER_BUTTON,
  FormError,
  FormNotice,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from "@/components/form";
import { ADJUSTMENT_KINDS, ADJUSTMENT_KIND_CODES } from "@/lib/adjustment";
import { CHARGE_CATEGORIES, CHARGE_CATEGORY_CODES } from "@/lib/charge-category";
import type { CurrencyCode } from "@/lib/currency";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import {
  addQuoteChargeAction,
  addQuoteChargeFromPresetAction,
  createQuoteShareAction,
  regenerateQuoteShareKeyAction,
  addQuoteItemAction,
  addQuoteItemFromServiceAction,
  applyQuoteTemplateAction,
  createQuoteRevisionAction,
  removeQuoteChargeAction,
  removeQuoteItemAction,
  sendQuoteAction,
  setQuoteDiscountAction,
  setQuoteContentAction,
  updateQuoteItemAction,
} from "./actions";

const KIND_OPTIONS = ADJUSTMENT_KIND_CODES.map((code) => ({
  value: code,
  label: ADJUSTMENT_KINDS[code].label,
}));

const GHOST_BUTTON =
  "rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 " +
  "hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800";

const CARD = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900";

function valueHint(currency: CurrencyCode): string {
  return `A percentage like 21, or an amount in ${currency}.`;
}

/**
 * One editable line. All monetary values arrive pre-formatted from the server so this component
 * never does arithmetic — `lib/quote-totals.ts` is the only thing that calculates.
 */
export function QuoteItemRow({
  dealId,
  itemId,
  name,
  description,
  unit,
  quantity,
  unitPrice,
  lineTotal,
}: {
  dealId: string;
  itemId: string;
  name: string;
  /** Both optional fields are submitted with the row, so clearing one really clears it. */
  description: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
}) {
  const [state, action] = useActionState(updateQuoteItemAction, EMPTY_ACTION_STATE);
  const fieldErrors = state.fieldErrors;

  return (
    <form action={action} className="border-t border-zinc-200 p-3 dark:border-zinc-800">
      <input type="hidden" name="dealId" value={dealId} />
      <input type="hidden" name="itemId" value={itemId} />

      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[1fr_5rem_7rem_auto]">
        <input
          name="name"
          defaultValue={name}
          aria-label="Item name"
          className={CONTROL_CLASS}
        />
        <input
          name="quantity"
          defaultValue={quantity}
          inputMode="decimal"
          aria-label="Quantity"
          className={CONTROL_CLASS}
        />
        <input
          name="unitPrice"
          defaultValue={unitPrice}
          inputMode="decimal"
          aria-label="Unit price"
          className={CONTROL_CLASS}
        />

        <div className="flex items-center gap-2">
          <span className="min-w-24 text-right text-sm font-medium text-zinc-900 tabular-nums dark:text-zinc-100">
            {lineTotal}
          </span>
          <button type="submit" className={GHOST_BUTTON}>
            Save
          </button>
          <button type="submit" formAction={removeQuoteItemAction} className={DANGER_BUTTON}>
            Remove
          </button>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_7rem]">
        <input
          name="description"
          defaultValue={description}
          placeholder="Details (optional)"
          aria-label="Item details"
          className={CONTROL_CLASS}
        />
        <input
          name="unit"
          defaultValue={unit}
          placeholder="Unit"
          aria-label="Unit"
          className={CONTROL_CLASS}
        />
      </div>

      {fieldErrors || state.formError ? (
        <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
          {state.formError ??
            [
              fieldErrors?.name,
              fieldErrors?.description,
              fieldErrors?.unit,
              fieldErrors?.quantity,
              fieldErrors?.unitPrice,
            ]
              .filter(Boolean)
              .join(" ")}
        </p>
      ) : null}
    </form>
  );
}

export function AddQuoteItemForm({
  dealId,
  currency,
}: {
  dealId: string;
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addQuoteItemAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add line item</h2>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem_10rem]">
        <TextField
          name="name"
          label="Name"
          hint="What the client reads on this line."
          error={state.fieldErrors?.name}
        />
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
          hint="Optional — shown under the name."
          error={state.fieldErrors?.description}
        />
        <TextField
          name="unit"
          label="Unit"
          hint="Optional — hour, day."
          error={state.fieldErrors?.unit}
        />
      </div>

      <SubmitButton>Add item</SubmitButton>
    </form>
  );
}

/** One catalog entry as the picker offers it — already priced for display by the server. */
export type ServiceOption = { id: string; label: string };

/**
 * Starts this draft from a template.
 *
 * Only templates priced in this quote's currency are offered, because only those can be applied.
 * The copy lands as ordinary lines and charges the freelancer can then edit, and the template is
 * not consulted again — not now, not when the quote is sent, not ever.
 */
export function ApplyQuoteTemplateForm({
  dealId,
  templates,
  currency,
}: {
  dealId: string;
  templates: ServiceOption[];
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(applyQuoteTemplateAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Start from a template</h2>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />

      {templates.length === 0 ? (
        <p className="text-sm text-zinc-500">
          No templates priced in {currency} yet.{" "}
          <Link href="/templates/new" className="font-medium text-zinc-900 underline dark:text-zinc-100">
            Create one
          </Link>
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <SelectField
            name="templateId"
            label="Template"
            placeholder="Select a template"
            options={templates.map((template) => ({
              value: template.id,
              label: template.label,
            }))}
            hint="Sets the quote title and adds the template's lines and taxes. Everything stays editable."
            error={state.fieldErrors?.templateId}
          />
          <SubmitButton>Apply</SubmitButton>
        </div>
      )}
    </form>
  );
}

/**
 * Adds a line from the catalog.
 *
 * Only services priced in this quote's currency are offered, because only those can be added:
 * QuoteFlow does not convert. The copy lands as an ordinary line the freelancer can then edit.
 */
export function AddQuoteItemFromServiceForm({
  dealId,
  services,
  currency,
}: {
  dealId: string;
  services: ServiceOption[];
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addQuoteItemFromServiceAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add from services</h2>
      <input type="hidden" name="dealId" value={dealId} />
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
            hint="Copied onto a new line you can edit. Changing the service later will not change this quote."
            error={state.fieldErrors?.serviceId}
          />
          <SubmitButton>Add to quote</SubmitButton>
        </div>
      )}
    </form>
  );
}

/** One preset as the picker offers it — already described for display by the server. */
export type TaxPresetOption = { id: string; label: string };

/**
 * Adds a tax or fee from the catalog.
 *
 * Only presets that can actually apply are offered: a percentage always can, a fixed amount only
 * in this quote's own currency. The copy lands as an ordinary charge.
 */
export function AddQuoteChargeFromPresetForm({
  dealId,
  presets,
  currency,
}: {
  dealId: string;
  presets: TaxPresetOption[];
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addQuoteChargeFromPresetAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
        Add from taxes and fees
      </h2>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />

      {presets.length === 0 ? (
        <p className="text-sm text-zinc-500">
          No reusable taxes or fees that apply to {currency} yet.{" "}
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
            hint="Copied onto the quote. Changing the preset later will not change this quote."
            error={state.fieldErrors?.presetId}
          />
          <SubmitButton>Add to quote</SubmitButton>
        </div>
      )}
    </form>
  );
}

export function AddQuoteChargeForm({
  dealId,
  currency,
}: {
  dealId: string;
  currency: CurrencyCode;
}) {
  const [state, action] = useActionState(addQuoteChargeAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add tax or fee</h2>
      <p className="text-xs text-zinc-500">
        Shown separately from the value of your services, and never counted as revenue.
      </p>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem_9rem_9rem]">
        <TextField name="label" label="Name" error={state.fieldErrors?.label} />
        <SelectField
          name="category"
          label="Category"
          placeholder="Select"
          options={CHARGE_CATEGORY_CODES.map((code) => ({
            value: code,
            label: CHARGE_CATEGORIES[code].label,
          }))}
          error={state.fieldErrors?.category}
        />
        <SelectField
          name="valueKind"
          label="Kind"
          options={KIND_OPTIONS}
          defaultValue="percentage"
          error={state.fieldErrors?.valueKind}
        />
        <TextField
          name="value"
          label="Value"
          inputMode="decimal"
          hint={valueHint(currency)}
          error={state.fieldErrors?.value}
        />
      </div>

      <SubmitButton>Add tax or fee</SubmitButton>
    </form>
  );
}

export function QuoteChargeRow({
  dealId,
  chargeId,
  label,
  rate,
  amount,
}: {
  dealId: string;
  chargeId: string;
  label: string;
  rate: string;
  amount: string;
}) {
  return (
    <form
      action={removeQuoteChargeAction}
      className="flex items-center gap-3 border-t border-zinc-200 px-3 py-2.5 dark:border-zinc-800"
    >
      <input type="hidden" name="dealId" value={dealId} />
      <input type="hidden" name="chargeId" value={chargeId} />

      <span className="text-sm text-zinc-900 dark:text-zinc-100">{label}</span>
      <span className="text-xs text-zinc-500">{rate}</span>
      <span className="ml-auto text-sm text-zinc-900 tabular-nums dark:text-zinc-100">
        {amount}
      </span>
      <button type="submit" className={DANGER_BUTTON}>
        Remove
      </button>
    </form>
  );
}

/**
 * The one way to act on a change request: start the next version. The current version is left
 * exactly as the client saw it, which is why this creates rather than edits.
 */
export function CreateRevisionForm({
  dealId,
  nextVersionNumber,
}: {
  dealId: string;
  nextVersionNumber: number;
}) {
  const [state, action] = useActionState(createQuoteRevisionAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-3 space-y-3">
      <FormError state={state} />
      <input type="hidden" name="dealId" value={dealId} />
      <SubmitButton>Start version {nextVersionNumber}</SubmitButton>
      <p className="text-xs text-zinc-500">
        Copies this version&rsquo;s title, lines, discount, and taxes into a new draft you can
        edit. This version stays exactly as the client saw it.
      </p>
    </form>
  );
}

/**
 * Everything the client reads about the proposal itself.
 *
 * The title starts as the deal's so a quote is never untitled, and is the version's own from that
 * moment. The deal's description stays internal and is never seeded here. Because the title *is*
 * shown to the client, the hint says so rather than implying the deal's wording cannot reach them:
 * it can, if the freelancer leaves it, and this is the field where they decide.
 */
export function QuoteContentForm({
  dealId,
  content,
}: {
  dealId: string;
  content: { title: string; summary: string; timeline: string; terms: string };
}) {
  const [state, action] = useActionState(setQuoteContentAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Quote content</h2>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />
      <FormNotice state={state} />

      <TextField
        name="title"
        label="Title"
        defaultValue={content.title}
        hint="This is what the client reads. It starts as the deal's title — change it if that was only ever for you. The deal's description is never shown."
        error={state.fieldErrors?.title}
      />

      <TextAreaField
        name="summary"
        label="Summary and scope"
        defaultValue={content.summary}
        rows={4}
        hint="Optional. What you are proposing."
        error={state.fieldErrors?.summary}
      />

      <TextAreaField
        name="timeline"
        label="Timeline"
        defaultValue={content.timeline}
        rows={3}
        hint="Optional. When it would happen."
        error={state.fieldErrors?.timeline}
      />

      <TextAreaField
        name="terms"
        label="Commercial terms"
        defaultValue={content.terms}
        rows={4}
        hint="Optional. Payment terms, conditions, anything the client should read."
        error={state.fieldErrors?.terms}
      />

      <SubmitButton>Save content</SubmitButton>
    </form>
  );
}

/**
 * Sending is the point of no return for this version, so the form says so before it is
 * submitted. The validity date is optional and, once sent, is part of the frozen version.
 *
 * It does *not* mint a client link — PRODUCT.md §7 keeps access and lifecycle apart, and nothing
 * in v1 delivers anything to a client. Saying otherwise would leave a freelancer waiting for a
 * reply to a quote nobody was given.
 */
export function SendQuoteForm({ dealId }: { dealId: string }) {
  const [state, action] = useActionState(sendQuoteAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Send to client</h2>
      <p className="text-xs text-zinc-500">
        Sending records this version as it stands. It can no longer be edited afterwards, and you
        open a private link and send it to the client separately.
      </p>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[14rem]">
        <TextField
          name="validUntil"
          label="Valid until"
          type="date"
          hint="Optional. The quote stays viewable after this date, but is no longer active."
          error={state.fieldErrors?.validUntil}
        />
      </div>

      <SubmitButton>Send quote</SubmitButton>
    </form>
  );
}

export function QuoteDiscountForm({
  dealId,
  currency,
  discountKind,
  discountValue,
}: {
  dealId: string;
  currency: CurrencyCode;
  discountKind: string;
  discountValue: string;
}) {
  const [state, action] = useActionState(setQuoteDiscountAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Discount</h2>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />
      <FormNotice state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_10rem]">
        <SelectField
          name="discountKind"
          label="Kind"
          options={[{ value: "", label: "No discount" }, ...KIND_OPTIONS]}
          defaultValue={discountKind}
          error={state.fieldErrors?.discountKind}
        />
        <TextField
          name="discount"
          label="Value"
          defaultValue={discountValue}
          inputMode="decimal"
          hint={valueHint(currency)}
          error={state.fieldErrors?.discount}
        />
      </div>

      <SubmitButton>Save discount</SubmitButton>
    </form>
  );
}

/**
 * Opens a client link, with the two optional controls on it.
 *
 * A generated key is shown once, in the notice this form renders: only its hash is stored, so
 * there is no later screen that can reveal it.
 */
export function CreateQuoteShareForm({ dealId }: { dealId: string }) {
  const [state, action] = useActionState(createQuoteShareAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-3 space-y-3">
      <FormError state={state} />
      <FormNotice state={state} />
      <input type="hidden" name="dealId" value={dealId} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_auto_auto] sm:items-end">
        <TextField
          name="expiresAt"
          label="Link expires"
          type="date"
          hint="Optional. Separate from the quote's own validity."
          error={state.fieldErrors?.expiresAt}
        />

        <label className="flex items-center gap-2 pb-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            name="protect"
            value="yes"
            className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
          />
          <span>Require an access key</span>
        </label>

        <div className="pb-1">
          <SubmitButton>Create link</SubmitButton>
        </div>
      </div>
    </form>
  );
}

/** Replaces a link's access key. The old key, and every unlock issued under it, stops working. */
export function RegenerateQuoteShareKeyForm({ shareId }: { shareId: string }) {
  const [state, action] = useActionState(regenerateQuoteShareKeyAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-2">
      <FormError state={state} />
      <FormNotice state={state} />
      <input type="hidden" name="shareId" value={shareId} />
      <button type="submit" className={GHOST_BUTTON}>
        New key
      </button>
    </form>
  );
}
