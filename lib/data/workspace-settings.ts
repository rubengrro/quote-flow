import "server-only";

import { eq } from "drizzle-orm";

import { CURRENCY_CODES, isCurrencyCode, type CurrencyCode } from "../currency";
import { db } from "../db";
import { workspaces } from "../db/schema";
import { readField, type Parsed } from "../form-state";
import { isTimezone } from "../timezone";

/**
 * The workspace's own preferences, kept apart from `lib/data/workspace.ts`.
 *
 * That module establishes *identity* — it reads the session and redirects — and this one is
 * ordinary owned data: what a date means here, and what a new record starts in. Splitting them
 * keeps the identity boundary free of anything a form can write to.
 */

/** The currency a brand-new workspace starts in, taken from the currency Source of Truth. */
export const DEFAULT_WORKSPACE_CURRENCY: CurrencyCode = CURRENCY_CODES[0] ?? "EUR";

export type WorkspaceSettingsInput = {
  timezone: string;
  defaultCurrency: CurrencyCode;
};

/**
 * Validates a settings submission.
 *
 * The timezone is checked against the runtime through `isTimezone` — the platform already knows
 * every IANA identifier, and a hand-kept list would be wrong the first time the tz database moved.
 * The currency is narrowed against the currency Source of Truth, exactly as a deal's is.
 */
export function parseWorkspaceSettingsInput(
  formData: FormData,
): Parsed<WorkspaceSettingsInput> {
  const timezone = readField(formData, "timezone");
  const currencyRaw = readField(formData, "defaultCurrency");

  const fieldErrors: Record<string, string> = {};

  if (!timezone) fieldErrors.timezone = "Choose a timezone.";
  else if (!isTimezone(timezone)) fieldErrors.timezone = "That is not a timezone we recognise.";

  if (!currencyRaw) fieldErrors.defaultCurrency = "Choose a currency.";
  else if (!isCurrencyCode(currencyRaw)) fieldErrors.defaultCurrency = "Unsupported currency.";

  if (!isCurrencyCode(currencyRaw) || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return { ok: true, value: { timezone, defaultCurrency: currencyRaw } };
}

/**
 * Saves the workspace's own preferences.
 *
 * Both are forward-looking. The timezone changes what a date *means* from now on and never
 * rewrites a stored instant; the currency is a creation default and cannot reach a deal, quote,
 * contract, service, template, or preset that already exists.
 */
export async function setWorkspaceSettings(
  workspaceId: string,
  input: WorkspaceSettingsInput,
): Promise<{ ok: true }> {
  await db
    .update(workspaces)
    .set({ timezone: input.timezone, defaultCurrency: input.defaultCurrency })
    .where(eq(workspaces.id, workspaceId));

  return { ok: true };
}
