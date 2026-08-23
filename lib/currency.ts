/**
 * SOT: currency, currencies, ISO 4217, currency code, minor units, deal currency
 *
 * WHAT:
 * The set of currencies QuoteFlow supports, and the number of minor units each one has.
 *
 * WHY:
 * A deal fixes its currency at creation and PRODUCT.md forbids conversion and forbids
 * aggregating across currencies. Both the runtime list (rendering a picker, validating
 * untrusted form input) and the compile-time `CurrencyCode` union must come from here so
 * they can never drift apart.
 *
 * WHERE:
 * `lib/db/schema.ts` types the `deals.currency` column from it; deal creation validates
 * against it; UI reads `CURRENCIES` to render labels and the currency picker.
 */

export const CURRENCIES = {
  EUR: { label: "Euro", minorUnits: 2 },
  USD: { label: "US Dollar", minorUnits: 2 },
  GBP: { label: "British Pound", minorUnits: 2 },
  CHF: { label: "Swiss Franc", minorUnits: 2 },
  CAD: { label: "Canadian Dollar", minorUnits: 2 },
  AUD: { label: "Australian Dollar", minorUnits: 2 },
  MXN: { label: "Mexican Peso", minorUnits: 2 },
  BRL: { label: "Brazilian Real", minorUnits: 2 },
  JPY: { label: "Japanese Yen", minorUnits: 0 },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && value in CURRENCIES;
}
