import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { isCurrencyCode, type CurrencyCode } from "../currency";
import { db } from "../db";
import { services, type Service } from "../db/schema";
import { readField, type Parsed } from "../form-state";
import { parseMoneyToMinor } from "../money";

const MAX_NAME = 120;
const MAX_DESCRIPTION = 300;
const MAX_UNIT = 24;
/** The same ceiling a quote line has, since a service's price is copied straight onto one. */
const MAX_AMOUNT_MINOR = 10_000_000;

export type ServiceInput = {
  name: string;
  description: string | null;
  unitPriceMinor: number;
  currency: CurrencyCode;
  unit: string | null;
};

/**
 * Validates an untrusted submission.
 *
 * The currency is a form field here, unlike everywhere in the quote editor: a service is not part
 * of any deal, so it has no stored currency to inherit — it declares the one its price is written
 * in. It is still narrowed against the currency Source of Truth, and the amount is parsed with
 * that currency so its minor units are right for it. Ownership is never a field: the workspace
 * comes from `requireWorkspace()`.
 */
export function parseServiceInput(formData: FormData): Parsed<ServiceInput> {
  const name = readField(formData, "name");
  const description = readField(formData, "description");
  const unit = readField(formData, "unit");
  const currencyRaw = readField(formData, "currency");
  const currency = isCurrencyCode(currencyRaw) ? currencyRaw : null;
  const unitPriceRaw = readField(formData, "unitPrice");
  const unitPriceMinor = currency ? parseMoneyToMinor(unitPriceRaw, currency) : null;

  const fieldErrors: Record<string, string> = {};

  if (!name) fieldErrors.name = "Name is required.";
  else if (name.length > MAX_NAME) fieldErrors.name = `Name must be ${MAX_NAME} characters or fewer.`;

  if (description.length > MAX_DESCRIPTION) {
    fieldErrors.description = `Description must be ${MAX_DESCRIPTION} characters or fewer.`;
  }

  if (unit.length > MAX_UNIT) fieldErrors.unit = `Unit must be ${MAX_UNIT} characters or fewer.`;

  if (!currencyRaw) fieldErrors.currency = "Choose a currency.";
  else if (!currency) fieldErrors.currency = "Unsupported currency.";

  if (!unitPriceRaw) fieldErrors.unitPrice = "Default price is required.";
  else if (currency && unitPriceMinor === null) {
    fieldErrors.unitPrice = `Enter an amount in ${currency}.`;
  } else if (unitPriceMinor !== null && unitPriceMinor > MAX_AMOUNT_MINOR) {
    fieldErrors.unitPrice = "Default price is too large.";
  }

  if (!currency || unitPriceMinor === null || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    value: {
      name,
      description: description || null,
      unitPriceMinor,
      currency,
      unit: unit || null,
    },
  };
}

export async function listServices(workspaceId: string): Promise<Service[]> {
  return db
    .select()
    .from(services)
    .where(eq(services.workspaceId, workspaceId))
    .orderBy(asc(services.name));
}

/** Returns null for a service in another workspace — indistinguishable from one that is gone. */
export async function getService(
  workspaceId: string,
  serviceId: string,
): Promise<Service | null> {
  const row = (
    await db
      .select()
      .from(services)
      .where(and(eq(services.workspaceId, workspaceId), eq(services.id, serviceId)))
      .limit(1)
  ).at(0);

  return row ?? null;
}

export async function createService(
  workspaceId: string,
  input: ServiceInput,
): Promise<Service> {
  const service: Service = {
    id: randomUUID(),
    workspaceId,
    name: input.name,
    description: input.description,
    unitPriceMinor: input.unitPriceMinor,
    currency: input.currency,
    unit: input.unit,
    createdAt: new Date(),
  };

  await db.insert(services).values(service);
  return service;
}

/**
 * Edits the catalog entry, and only that.
 *
 * PRODUCT.md §11 is what makes this safe to allow freely: quote lines copied from this service
 * hold their own text and their own numbers, so nothing written here can reach a quote — past,
 * sent, or still in draft.
 */
export async function updateService(
  workspaceId: string,
  serviceId: string,
  input: ServiceInput,
): Promise<{ ok: true } | { ok: false; reason: "unknown-service" }> {
  const service = await getService(workspaceId, serviceId);
  if (!service) return { ok: false, reason: "unknown-service" };

  await db
    .update(services)
    .set({
      name: input.name,
      description: input.description,
      unitPriceMinor: input.unitPriceMinor,
      currency: input.currency,
      unit: input.unit,
    })
    .where(and(eq(services.workspaceId, workspaceId), eq(services.id, serviceId)));

  return { ok: true };
}

/**
 * Removes the catalog entry.
 *
 * A real delete, not an archive flag: no quote line refers to a service, so there is nothing to
 * leave dangling and no quote to invalidate. What a client was quoted stays exactly as it was.
 */
export async function deleteService(
  workspaceId: string,
  serviceId: string,
): Promise<{ ok: true } | { ok: false; reason: "unknown-service" }> {
  const service = await getService(workspaceId, serviceId);
  if (!service) return { ok: false, reason: "unknown-service" };

  await db
    .delete(services)
    .where(and(eq(services.workspaceId, workspaceId), eq(services.id, serviceId)));

  return { ok: true };
}
