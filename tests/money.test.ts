/**
 * Every amount a freelancer types crosses this module on the way into the database. A parsing
 * bug here does not throw — it silently stores the wrong price.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatMinorAsDecimal,
  formatPercent,
  formatQuantity,
  parseMoneyToMinor,
  parsePercentToBasisPoints,
  parseQuantityToThousandths,
} from "../lib/money.ts";

describe("parsing money", () => {
  it("reads decimals into minor units", () => {
    assert.equal(parseMoneyToMinor("1234.56", "EUR"), 123456);
    assert.equal(parseMoneyToMinor("0.07", "EUR"), 7);
    assert.equal(parseMoneyToMinor("40", "EUR"), 4000);
  });

  it("accepts a comma as the decimal separator", () => {
    assert.equal(parseMoneyToMinor("1234,56", "EUR"), 123456);
    assert.equal(parseMoneyToMinor(" 12,50 ", "EUR"), 1250);
  });

  it("respects each currency's minor units", () => {
    // JPY has none, so a decimal is not a rounding problem — it is invalid input.
    assert.equal(parseMoneyToMinor("500", "JPY"), 500);
    assert.equal(parseMoneyToMinor("500.5", "JPY"), null);
  });

  it("rejects more precision than the currency has, rather than rounding it away", () => {
    assert.equal(parseMoneyToMinor("1.005", "EUR"), null);
  });

  it("rejects anything that is not a plain non-negative number", () => {
    for (const raw of ["", "-5", "abc", "1.2.3", "1e3", "$10", "10-", "."]) {
      assert.equal(parseMoneyToMinor(raw, "EUR"), null, `raw: ${raw}`);
    }
  });

  it("round-trips through the editable decimal form", () => {
    for (const minor of [0, 7, 1250, 123456]) {
      assert.equal(parseMoneyToMinor(formatMinorAsDecimal(minor, "EUR"), "EUR"), minor);
    }
    assert.equal(formatMinorAsDecimal(500, "JPY"), "500");
    assert.equal(formatMinorAsDecimal(7, "EUR"), "0.07");
  });
});

describe("parsing quantities", () => {
  it("reads up to three decimals into thousandths", () => {
    assert.equal(parseQuantityToThousandths("2.5"), 2500);
    assert.equal(parseQuantityToThousandths("1"), 1000);
    assert.equal(parseQuantityToThousandths("0.125"), 125);
  });

  it("rejects a fourth decimal and non-numbers", () => {
    assert.equal(parseQuantityToThousandths("1.0005"), null);
    assert.equal(parseQuantityToThousandths("-1"), null);
    assert.equal(parseQuantityToThousandths("two"), null);
  });

  it("displays without trailing zeros", () => {
    assert.equal(formatQuantity(1000), "1");
    assert.equal(formatQuantity(2500), "2.5");
    assert.equal(formatQuantity(125), "0.125");
    assert.equal(formatQuantity(10000), "10");
  });
});

describe("parsing percentages", () => {
  it("reads up to two decimals into basis points", () => {
    assert.equal(parsePercentToBasisPoints("21"), 2100);
    assert.equal(parsePercentToBasisPoints("8.25"), 825);
    assert.equal(parsePercentToBasisPoints("100"), 10000);
  });

  it("rejects a third decimal", () => {
    assert.equal(parsePercentToBasisPoints("8.255"), null);
  });

  it("displays without trailing zeros", () => {
    assert.equal(formatPercent(2100), "21%");
    assert.equal(formatPercent(825), "8.25%");
    assert.equal(formatPercent(2050), "20.5%");
    assert.equal(formatPercent(0), "0%");
  });
});
