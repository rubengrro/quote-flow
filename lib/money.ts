/**
 * SOT: money, minor units, amount parsing, amount formatting, quantity, basis points, percentage
 *
 * WHAT:
 * How QuoteFlow represents money, quantities, and percentages as integers, and the only
 * conversions between those integers and the strings a human types or reads.
 *
 * WHY:
 * CLAUDE.md requires integer minor units and forbids floats for money. That guarantee is only
 * worth anything if every boundary converts the same way, so parsing and formatting live here
 * rather than being re-derived per form. Arithmetic on these values belongs in
 * `lib/quote-totals.ts`; this file only converts.
 *
 * WHERE:
 * `lib/data/quotes.ts` parses submitted amounts with it; the quote views format with it.
 *
 * Representations:
 *   money    -> minor units of a currency  (see minorUnits in lib/currency.ts; JPY has 0)
 *   quantity -> thousandths                (2500 = 2.5)
 *   percent  -> basis points               (2100 = 21%)
 */
import { CURRENCIES, type CurrencyCode } from "./currency";

/** 100% expressed in basis points. */
export const PERCENT_SCALE = 10_000;

/** One whole unit of quantity, expressed in thousandths. */
export const QUANTITY_SCALE = 1_000;

const QUANTITY_DECIMALS = 3;
const PERCENT_DECIMALS = 2;

/**
 * Parses a non-negative decimal string into a scaled integer, exactly — the digits are moved by
 * string manipulation, so no float ever holds the value.
 *
 * Accepts a comma as the decimal separator, which is what most of the supported currencies'
 * locales type. Rejects (rather than silently rounds) more decimals than the scale allows, so a
 * freelancer is told their input was too precise instead of quietly losing money to rounding.
 */
function parseScaled(raw: string, decimals: number): number | null {
  const normalized = raw.replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;

  const [whole = "", fraction = ""] = normalized.split(".");
  if (fraction.length > decimals) return null;

  const value = Number(`${whole}${fraction.padEnd(decimals, "0")}`);
  return Number.isSafeInteger(value) ? value : null;
}

function formatScaled(value: number, decimals: number): string {
  if (decimals === 0) return String(value);
  const digits = String(value).padStart(decimals + 1, "0");
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

/** `"1.234,50"`-style input is not supported; only a single separator, as typed in one field. */
export function parseMoneyToMinor(raw: string, currency: CurrencyCode): number | null {
  return parseScaled(raw, CURRENCIES[currency].minorUnits);
}

/** The plain decimal form used to pre-fill an editable input — no symbol, no grouping. */
export function formatMinorAsDecimal(minor: number, currency: CurrencyCode): string {
  return formatScaled(minor, CURRENCIES[currency].minorUnits);
}

/**
 * Display form, with the currency symbol. The division to a float happens here and nowhere
 * else: this value is read, never calculated with.
 */
export function formatMoney(minor: number, currency: CurrencyCode): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(
    Number(formatMinorAsDecimal(minor, currency)),
  );
}

export function parseQuantityToThousandths(raw: string): number | null {
  return parseScaled(raw, QUANTITY_DECIMALS);
}

/** Trims trailing zeros so a quantity of 2 reads as "2" rather than "2.000". */
export function formatQuantity(thousandths: number): string {
  const formatted = formatScaled(thousandths, QUANTITY_DECIMALS);
  return formatted.replace(/\.?0+$/, "");
}

export function parsePercentToBasisPoints(raw: string): number | null {
  return parseScaled(raw, PERCENT_DECIMALS);
}

/** The bare number, for pre-filling an input: 2100 -> "21". */
export function formatPercentValue(basisPoints: number): string {
  return formatScaled(basisPoints, PERCENT_DECIMALS).replace(/\.?0+$/, "");
}

/** Display form: 2100 -> "21%". */
export function formatPercent(basisPoints: number): string {
  return `${formatPercentValue(basisPoints)}%`;
}
