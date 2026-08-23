/**
 * SOT: adjustment kind, percentage, fixed amount, discount kind, tax kind, fee kind
 *
 * WHAT:
 * The two ways a monetary adjustment can be expressed on a quote — a percentage or a fixed
 * amount — and how the accompanying integer value is to be read in each case.
 *
 * WHY:
 * PRODUCT.md gives taxes and fees exactly these two forms, and a quote-level discount takes the
 * same two forms. One definition keeps the stored column type, the validation, the calculation,
 * and the labels from drifting into three near-identical unions.
 *
 * WHERE:
 * `lib/db/schema.ts` types `quotes.discountKind` and `quote_charges.kind`; `lib/quote-totals.ts`
 * branches on it; the quote editor renders the labels.
 *
 * The paired value is always an integer, never a float, and its unit depends on the kind:
 *
 *   percentage -> basis points   (2100 = 21%, 825 = 8.25%) — see PERCENT_SCALE in lib/money.ts
 *   fixed      -> minor units    (2100 = €21.00)           — of the quote's currency
 */

export const ADJUSTMENT_KINDS = {
  percentage: { label: "Percentage" },
  fixed: { label: "Fixed amount" },
} as const;

export type AdjustmentKind = keyof typeof ADJUSTMENT_KINDS;

export const ADJUSTMENT_KIND_CODES = Object.keys(ADJUSTMENT_KINDS) as AdjustmentKind[];

export function isAdjustmentKind(value: unknown): value is AdjustmentKind {
  return typeof value === "string" && value in ADJUSTMENT_KINDS;
}
