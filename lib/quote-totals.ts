/**
 * SOT: quote totals, subtotal, discount, taxes, fees, client total, quote calculation
 *
 * WHAT:
 * The one implementation of a quote's arithmetic: line totals, subtotal, discount, taxes and
 * fees, and the final amount the client is asked to pay.
 *
 * WHY:
 * The same numbers appear in the editor, in what gets persisted with a sent version later, and
 * in commercial metrics. A second implementation anywhere would eventually disagree with this
 * one, and a quote that shows the client a different total than it records is the worst kind of
 * bug this product can have. Pure and dependency-free so it runs on the server, in tests, and in
 * a client component identically.
 *
 * WHERE:
 * `lib/data/quotes.ts` calls it when reading a quote; the quote view renders its result.
 *
 * The rules, which PRODUCT.md constrains and which nothing else may re-decide:
 *
 *   line total  = round(unit price x quantity)
 *   subtotal    = sum of line totals
 *   discount    = percentage of subtotal, or a fixed amount, capped at the subtotal
 *   net         = subtotal - discount            <- the service revenue; metrics count this
 *   each charge = percentage of net, or a fixed amount
 *   total       = net + charges                  <- what the client pays
 *
 * Taxes and fees are never folded into `net`: PRODUCT.md requires they stay distinguishable
 * from the underlying value of the freelancer's services.
 *
 * Every value in and out is an integer in minor units (see lib/money.ts). Percentages arrive as
 * basis points and quantities as thousandths; the two divisions below are the only places those
 * scales are undone, and each result is rounded straight back to an integer.
 */
import type { AdjustmentKind } from "./adjustment";
import { PERCENT_SCALE, QUANTITY_SCALE } from "./money";

export type QuoteLineInput = {
  quantityThousandths: number;
  unitPriceMinor: number;
};

export type QuoteAdjustmentInput = {
  kind: AdjustmentKind;
  /** Basis points when `kind` is percentage, minor units when it is fixed. */
  value: number;
};

export type QuoteTotalsInput = {
  lines: QuoteLineInput[];
  discount: QuoteAdjustmentInput | null;
  charges: QuoteAdjustmentInput[];
};

export type QuoteTotals = {
  subtotalMinor: number;
  discountMinor: number;
  /** Subtotal after the discount: the underlying service value, excluding taxes and fees. */
  netMinor: number;
  chargesTotalMinor: number;
  totalMinor: number;
};

/**
 * All inputs are non-negative by validation, which makes `Math.round` a half-up rounding of the
 * magnitude. Kept as a named function so the rounding rule is one decision, not many.
 */
function round(value: number): number {
  return Math.round(value);
}

export function lineTotalMinor(line: QuoteLineInput): number {
  return round((line.unitPriceMinor * line.quantityThousandths) / QUANTITY_SCALE);
}

/**
 * What one discount, tax, or fee comes to against a base. Exported so a view can label an
 * individual charge with its own amount using this same rule instead of re-deriving it.
 */
export function adjustmentAmountMinor(
  adjustment: QuoteAdjustmentInput,
  baseMinor: number,
): number {
  return adjustment.kind === "percentage"
    ? round((baseMinor * adjustment.value) / PERCENT_SCALE)
    : adjustment.value;
}

export function calculateQuoteTotals(input: QuoteTotalsInput): QuoteTotals {
  const subtotalMinor = input.lines
    .map(lineTotalMinor)
    .reduce((sum, amount) => sum + amount, 0);

  // Capped at the subtotal: a fixed discount larger than the work must not invent a negative
  // net, which would corrupt every metric that later reads it.
  const discountMinor = input.discount
    ? Math.min(adjustmentAmountMinor(input.discount, subtotalMinor), subtotalMinor)
    : 0;

  const netMinor = subtotalMinor - discountMinor;

  // Percentage charges apply to the discounted amount, not the gross subtotal: the client is
  // taxed on what they are actually being charged for.
  const chargesTotalMinor = input.charges
    .map((charge) => adjustmentAmountMinor(charge, netMinor))
    .reduce((sum, amount) => sum + amount, 0);

  return {
    subtotalMinor,
    discountMinor,
    netMinor,
    chargesTotalMinor,
    totalMinor: netMinor + chargesTotalMinor,
  };
}
