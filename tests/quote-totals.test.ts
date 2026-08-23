/**
 * The arithmetic a client is asked to pay against. These assert the rules PRODUCT.md fixes —
 * taxes and fees stay out of service revenue, a discount cannot drive the net below zero — plus
 * the ordering decisions the calculation makes, so a later change has to face them deliberately.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { adjustmentAmountMinor, calculateQuoteTotals, lineTotalMinor } from "../lib/quote-totals.ts";

const empty = { lines: [], discount: null, charges: [] };

describe("line totals", () => {
  it("multiplies unit price by quantity", () => {
    assert.equal(lineTotalMinor({ quantityThousandths: 3000, unitPriceMinor: 5000 }), 15000);
  });

  it("handles fractional quantities", () => {
    // 2.5 hours at 40.00
    assert.equal(lineTotalMinor({ quantityThousandths: 2500, unitPriceMinor: 4000 }), 10000);
  });

  it("rounds a fractional result to whole minor units, half up", () => {
    // 3.333 x 3.33 = 11.09889 -> 11.10
    assert.equal(lineTotalMinor({ quantityThousandths: 3333, unitPriceMinor: 333 }), 1110);
    // 0.5 x 0.05 = 0.025 -> 0.03
    assert.equal(lineTotalMinor({ quantityThousandths: 500, unitPriceMinor: 5 }), 3);
  });
});

describe("quote totals", () => {
  it("is all zeros for an empty quote", () => {
    assert.deepEqual(calculateQuoteTotals(empty), {
      subtotalMinor: 0,
      discountMinor: 0,
      netMinor: 0,
      chargesTotalMinor: 0,
      totalMinor: 0,
    });
  });

  it("sums line totals into the subtotal", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [
        { quantityThousandths: 1000, unitPriceMinor: 150000 },
        { quantityThousandths: 7500, unitPriceMinor: 8000 },
      ],
    });

    assert.equal(totals.subtotalMinor, 150000 + 60000);
    assert.equal(totals.totalMinor, 210000);
  });

  it("applies a percentage discount to the subtotal", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [{ quantityThousandths: 1000, unitPriceMinor: 100000 }],
      discount: { kind: "percentage", value: 1000 },
    });

    assert.equal(totals.discountMinor, 10000);
    assert.equal(totals.netMinor, 90000);
  });

  it("caps a fixed discount at the subtotal so the net never goes negative", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [{ quantityThousandths: 1000, unitPriceMinor: 5000 }],
      discount: { kind: "fixed", value: 999999 },
    });

    assert.equal(totals.discountMinor, 5000);
    assert.equal(totals.netMinor, 0);
    assert.equal(totals.totalMinor, 0);
  });

  it("keeps taxes and fees out of the service revenue", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [{ quantityThousandths: 1000, unitPriceMinor: 100000 }],
      charges: [{ kind: "percentage", value: 2100 }],
    });

    // netMinor is what commercial metrics may count; the tax is only in the client total.
    assert.equal(totals.netMinor, 100000);
    assert.equal(totals.chargesTotalMinor, 21000);
    assert.equal(totals.totalMinor, 121000);
  });

  it("charges percentages on the discounted amount, not the gross subtotal", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [{ quantityThousandths: 1000, unitPriceMinor: 100000 }],
      discount: { kind: "percentage", value: 5000 },
      charges: [{ kind: "percentage", value: 2100 }],
    });

    assert.equal(totals.netMinor, 50000);
    // 21% of 500.00, not of 1000.00
    assert.equal(totals.chargesTotalMinor, 10500);
    assert.equal(totals.totalMinor, 60500);
  });

  it("adds fixed and percentage charges together", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [{ quantityThousandths: 1000, unitPriceMinor: 200000 }],
      charges: [
        { kind: "percentage", value: 2100 },
        { kind: "fixed", value: 2500 },
      ],
    });

    assert.equal(totals.chargesTotalMinor, 42000 + 2500);
    assert.equal(totals.totalMinor, 200000 + 44500);
  });

  it("rounds each charge independently to whole minor units", () => {
    // 8.25% of 33.33 = 2.7497... -> 2.75
    assert.equal(adjustmentAmountMinor({ kind: "percentage", value: 825 }, 3333), 275);
  });

  it("a 100% discount zeroes the services but still allows fixed fees", () => {
    const totals = calculateQuoteTotals({
      ...empty,
      lines: [{ quantityThousandths: 1000, unitPriceMinor: 50000 }],
      discount: { kind: "percentage", value: 10000 },
      charges: [{ kind: "fixed", value: 1500 }],
    });

    assert.equal(totals.netMinor, 0);
    assert.equal(totals.totalMinor, 1500);
  });

  it("stays exact at the validated upper bounds", () => {
    // The worst case the parser admits: 50 lines x 1,000 units x 100,000.00, taxed at 100%.
    const totals = calculateQuoteTotals({
      lines: Array.from({ length: 50 }, () => ({
        quantityThousandths: 1_000_000,
        unitPriceMinor: 10_000_000,
      })),
      discount: null,
      charges: [{ kind: "percentage", value: 10_000 }],
    });

    assert.equal(totals.subtotalMinor, 500_000_000_000);
    assert.equal(totals.totalMinor, 1_000_000_000_000);
    assert.ok(Number.isSafeInteger(totals.totalMinor));
  });
});
