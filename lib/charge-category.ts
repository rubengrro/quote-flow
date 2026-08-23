/**
 * SOT: charge category, tax, fee, commercial category
 *
 * WHAT:
 * What a quote charge *is* commercially — a tax or a fee — as distinct from how it is expressed.
 *
 * WHY:
 * PRODUCT.md §5 names "Tax or Fee" as one concept with two commercial meanings, and they are not
 * interchangeable to a client reading a quote: a tax is levied, a fee is charged. That is a
 * different axis from `lib/adjustment.ts`, which says whether the amount is a percentage or a
 * fixed sum. Keeping them apart means a 21% tax and a 21% fee stay distinguishable without either
 * definition growing a case for the other.
 *
 * Neither axis touches the arithmetic: `lib/quote-totals.ts` reads the kind and the value, and a
 * category never changes a number.
 *
 * WHERE:
 * `lib/db/schema.ts` types `tax_presets.category` and `quote_charges.category`; the catalog and
 * the quote views render the labels.
 */

export const CHARGE_CATEGORIES = {
  tax: { label: "Tax" },
  fee: { label: "Fee" },
} as const;

export type ChargeCategory = keyof typeof CHARGE_CATEGORIES;

export const CHARGE_CATEGORY_CODES = Object.keys(CHARGE_CATEGORIES) as ChargeCategory[];

export function isChargeCategory(value: unknown): value is ChargeCategory {
  return typeof value === "string" && value in CHARGE_CATEGORIES;
}
