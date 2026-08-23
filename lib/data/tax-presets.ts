import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { isAdjustmentKind, type AdjustmentKind } from "../adjustment";
import { isChargeCategory, type ChargeCategory } from "../charge-category";
import { isCurrencyCode, type CurrencyCode } from "../currency";
import { db } from "../db";
import { taxPresets, type TaxPreset } from "../db/schema";
import { readField, type Parsed } from "../form-state";
import { parseMoneyToMinor, parsePercentToBasisPoints } from "../money";

const MAX_LABEL = 80;
/** The same ceilings a quote charge has, since a preset's value is copied straight onto one. */
const MAX_AMOUNT_MINOR = 10_000_000;
const MAX_PERCENT_BASIS_POINTS = 10_000;

export type TaxPresetInput = {
  label: string;
  category: ChargeCategory;
  kind: AdjustmentKind;
  value: number;
  currency: CurrencyCode | null;
};

/**
 * Validates an untrusted submission.
 *
 * Three Sources of Truth decide the shape: `lib/charge-category.ts` for what it is commercially,
 * `lib/adjustment.ts` for how it is expressed, and `lib/money.ts` for reading the value. The kind
 * decides whether a currency means anything at all — a percentage is currency-free, so one sent
 * alongside it is *refused* rather than dropped, and a fixed amount requires one.
 *
 * The bounds are the quote's own: a preset that could not be applied is not worth saving.
 */
export function parseTaxPresetInput(formData: FormData): Parsed<TaxPresetInput> {
  const label = readField(formData, "label");
  const categoryRaw = readField(formData, "category");
  const kindRaw = readField(formData, "kind");
  const valueRaw = readField(formData, "value");
  const currencyRaw = readField(formData, "currency");
  const kind = isAdjustmentKind(kindRaw) ? kindRaw : null;
  const category = isChargeCategory(categoryRaw) ? categoryRaw : null;
  const currency = isCurrencyCode(currencyRaw) ? currencyRaw : null;

  const fieldErrors: Record<string, string> = {};

  if (!label) fieldErrors.label = "Name is required.";
  else if (label.length > MAX_LABEL) {
    fieldErrors.label = `Name must be ${MAX_LABEL} characters or fewer.`;
  }

  if (!category) fieldErrors.category = "Choose tax or fee.";
  if (!kind) fieldErrors.kind = "Choose percentage or fixed amount.";
  if (!valueRaw) fieldErrors.value = "Enter a value.";

  let value: number | null = null;

  if (kind === "percentage") {
    // A percentage is currency-free, so a currency is not quietly dropped: it is refused, and the
    // submitter is told, rather than saving something that means less than it appears to.
    if (currencyRaw) {
      fieldErrors.currency = "A percentage applies to any currency. Leave this empty.";
    }

    if (valueRaw) {
      value = parsePercentToBasisPoints(valueRaw);
      if (value === null) fieldErrors.value = "Enter a percentage with up to 2 decimals.";
      else if (value > MAX_PERCENT_BASIS_POINTS) {
        fieldErrors.value = "Percentage cannot exceed 100%.";
      }
    }
  }

  if (kind === "fixed") {
    // A fixed amount is minor units, which only mean something in one currency.
    if (!currencyRaw) fieldErrors.currency = "Choose the currency this amount is in.";
    else if (!currency) fieldErrors.currency = "Unsupported currency.";
    else if (valueRaw) {
      value = parseMoneyToMinor(valueRaw, currency);
      if (value === null) fieldErrors.value = `Enter an amount in ${currency}.`;
      else if (value > MAX_AMOUNT_MINOR) fieldErrors.value = "Amount is too large.";
    }
  }

  if (!kind || !category || value === null || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    value: { label, category, kind, value, currency: kind === "fixed" ? currency : null },
  };
}

export async function listTaxPresets(workspaceId: string): Promise<TaxPreset[]> {
  return db
    .select()
    .from(taxPresets)
    .where(eq(taxPresets.workspaceId, workspaceId))
    .orderBy(asc(taxPresets.label));
}

/** Returns null for a preset in another workspace — indistinguishable from one that is gone. */
export async function getTaxPreset(
  workspaceId: string,
  presetId: string,
): Promise<TaxPreset | null> {
  const row = (
    await db
      .select()
      .from(taxPresets)
      .where(and(eq(taxPresets.workspaceId, workspaceId), eq(taxPresets.id, presetId)))
      .limit(1)
  ).at(0);

  return row ?? null;
}

export async function createTaxPreset(
  workspaceId: string,
  input: TaxPresetInput,
): Promise<TaxPreset> {
  const preset: TaxPreset = {
    id: randomUUID(),
    workspaceId,
    label: input.label,
    category: input.category,
    kind: input.kind,
    value: input.value,
    currency: input.currency,
    createdAt: new Date(),
  };

  await db.insert(taxPresets).values(preset);
  return preset;
}

/**
 * Edits the catalog entry, and only that.
 *
 * Charges copied from this preset hold their own label, kind, and value, so nothing written here
 * can reach a quote or move a total — sent, historical, or still in draft.
 */
export async function updateTaxPreset(
  workspaceId: string,
  presetId: string,
  input: TaxPresetInput,
): Promise<{ ok: true } | { ok: false; reason: "unknown-preset" }> {
  const preset = await getTaxPreset(workspaceId, presetId);
  if (!preset) return { ok: false, reason: "unknown-preset" };

  await db
    .update(taxPresets)
    .set({
      label: input.label,
      category: input.category,
      kind: input.kind,
      value: input.value,
      currency: input.currency,
    })
    .where(and(eq(taxPresets.workspaceId, workspaceId), eq(taxPresets.id, presetId)));

  return { ok: true };
}

/**
 * Removes the catalog entry.
 *
 * A real delete: no quote charge refers to a preset, so there is nothing to leave dangling and no
 * total to invalidate.
 */
export async function deleteTaxPreset(
  workspaceId: string,
  presetId: string,
): Promise<{ ok: true } | { ok: false; reason: "unknown-preset" }> {
  const preset = await getTaxPreset(workspaceId, presetId);
  if (!preset) return { ok: false, reason: "unknown-preset" };

  await db
    .delete(taxPresets)
    .where(and(eq(taxPresets.workspaceId, workspaceId), eq(taxPresets.id, presetId)));

  return { ok: true };
}

/**
 * Whether a preset can be applied to a quote written in this currency.
 *
 * A percentage always can: it is a proportion of a net the quote already holds. A fixed amount
 * only can when the currencies match, because its value is minor units of its own currency and
 * QuoteFlow never converts.
 */
export function appliesToCurrency(preset: TaxPreset, currency: CurrencyCode): boolean {
  return preset.kind === "percentage" || preset.currency === currency;
}
