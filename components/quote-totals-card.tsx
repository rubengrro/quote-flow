import type { AdjustmentKind } from "@/lib/adjustment";
import type { CurrencyCode } from "@/lib/currency";
import { formatMoney, formatPercent } from "@/lib/money";
import type { QuoteTotals } from "@/lib/quote-totals";

/**
 * A discount, tax, or fee ready to display: how it was expressed, and what it came to.
 *
 * The amount is passed in rather than derived here. Both callers get it from
 * `lib/quote-totals.ts` — the editor by calculation, the client-facing view from the totals the
 * version was sent with — and this component never does arithmetic of its own.
 */
export type AdjustmentLine = {
  label: string;
  kind: AdjustmentKind;
  value: number;
  amountMinor: number;
};

/** How an adjustment is described next to its amount: "21%" or a fixed sum. */
export function describeAdjustment(
  adjustment: Pick<AdjustmentLine, "kind" | "value">,
  currency: CurrencyCode,
): string {
  return adjustment.kind === "percentage"
    ? formatPercent(adjustment.value)
    : formatMoney(adjustment.value, currency);
}

export function TotalRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className="text-zinc-600 dark:text-zinc-400">{label}</dt>
      <dd className="text-zinc-900 tabular-nums dark:text-zinc-100">{value}</dd>
    </div>
  );
}

/**
 * The summary at the foot of a quote. Shared by the workspace editor and the client-facing view
 * so a client can never be shown a differently-shaped breakdown than the freelancer approved.
 */
export function QuoteTotalsCard({
  currency,
  discount,
  charges,
  totals,
  className = "",
}: {
  currency: CurrencyCode;
  discount: AdjustmentLine | null;
  charges: ReadonlyArray<AdjustmentLine>;
  totals: QuoteTotals;
  className?: string;
}) {
  const money = (minor: number) => formatMoney(minor, currency);

  return (
    <section
      className={`rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 ${className}`}
    >
      <h2 className="mb-3 text-xs font-medium tracking-wide text-zinc-500 uppercase">Totals</h2>
      <dl className="space-y-2 text-sm">
        <TotalRow label="Subtotal" value={money(totals.subtotalMinor)} />

        {discount ? (
          <>
            <TotalRow
              label={`Discount (${describeAdjustment(discount, currency)})`}
              value={`− ${money(totals.discountMinor)}`}
            />
            <TotalRow label="Services after discount" value={money(totals.netMinor)} />
          </>
        ) : null}

        {charges.length > 0 ? (
          <TotalRow label="Taxes and fees" value={money(totals.chargesTotalMinor)} />
        ) : null}

        <div className="flex items-baseline justify-between border-t border-zinc-200 pt-2 dark:border-zinc-800">
          <dt className="font-medium text-zinc-900 dark:text-zinc-100">Client total</dt>
          <dd className="text-base font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {money(totals.totalMinor)}
          </dd>
        </div>
      </dl>
    </section>
  );
}
