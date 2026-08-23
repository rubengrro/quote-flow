import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { isCurrencyCode, type CurrencyCode } from "../currency";
import { db } from "../db";
import {
  quoteTemplateCharges,
  quoteTemplateItems,
  quoteTemplates,
  type QuoteTemplate,
  type QuoteTemplateCharge,
  type QuoteTemplateItem,
} from "../db/schema";
import { readField, type Parsed } from "../form-state";
import { parseQuoteContentInput, type QuoteChargeInput, type QuoteContentInput, type QuoteItemInput } from "./quotes";
import { getService } from "./services";
import { appliesToCurrency, getTaxPreset } from "./tax-presets";

const MAX_NAME = 120;
/** The same ceilings a quote has, since a template's content is copied straight onto one. */
const MAX_ITEMS = 50;
const MAX_CHARGES = 20;

export type QuoteTemplateInput = {
  name: string;
  /** The client-facing commercial content this template proposes, in a quote's own shape. */
  content: QuoteContentInput;
  currency: CurrencyCode;
};

/** A template with everything it would contribute to a draft. */
export type QuoteTemplateDetail = {
  template: QuoteTemplate;
  items: QuoteTemplateItem[];
  charges: QuoteTemplateCharge[];
};

export type QuoteTemplateRefusal =
  | "unknown-template"
  | "unknown-item"
  | "unknown-charge"
  | "unknown-service"
  | "unknown-preset"
  | "currency-mismatch"
  | "too-many-items"
  | "too-many-charges";

export type QuoteTemplateMutation = { ok: true } | { ok: false; reason: QuoteTemplateRefusal };

// ---------------------------------------------------------------------------
// Parsing untrusted input
// ---------------------------------------------------------------------------

/**
 * Validates an untrusted submission.
 *
 * A template declares the currency its content is priced in, the way a service does and for the
 * same reason: it belongs to no deal, so it has none to inherit. Ownership is never a field — the
 * workspace comes from `requireWorkspace()`.
 */
export function parseQuoteTemplateInput(formData: FormData): Parsed<QuoteTemplateInput> {
  const name = readField(formData, "name");
  const currencyRaw = readField(formData, "currency");
  const currency = isCurrencyCode(currencyRaw) ? currencyRaw : null;

  // The client-facing half is parsed by the quote's own parser, so a template's title, summary,
  // timeline, and terms are validated by exactly the rules that will govern them on the quote.
  const content = parseQuoteContentInput(formData);

  const fieldErrors: Record<string, string> = content.ok ? {} : { ...content.fieldErrors };

  if (!name) fieldErrors.name = "Name is required.";
  else if (name.length > MAX_NAME) fieldErrors.name = `Name must be ${MAX_NAME} characters or fewer.`;

  if (!currencyRaw) fieldErrors.currency = "Choose a currency.";
  else if (!currency) fieldErrors.currency = "Unsupported currency.";

  if (!content.ok || !currency || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return { ok: true, value: { name, content: content.value, currency } };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listQuoteTemplates(workspaceId: string): Promise<QuoteTemplate[]> {
  return db
    .select()
    .from(quoteTemplates)
    .where(eq(quoteTemplates.workspaceId, workspaceId))
    .orderBy(asc(quoteTemplates.name));
}

/** Returns null for a template in another workspace — indistinguishable from one that is gone. */
export async function getQuoteTemplate(
  workspaceId: string,
  templateId: string,
): Promise<QuoteTemplateDetail | null> {
  const template = (
    await db
      .select()
      .from(quoteTemplates)
      .where(and(eq(quoteTemplates.workspaceId, workspaceId), eq(quoteTemplates.id, templateId)))
      .limit(1)
  ).at(0);

  if (!template) return null;

  const [items, charges] = await Promise.all([
    db
      .select()
      .from(quoteTemplateItems)
      .where(
        and(
          eq(quoteTemplateItems.workspaceId, workspaceId),
          eq(quoteTemplateItems.templateId, template.id),
        ),
      )
      .orderBy(asc(quoteTemplateItems.position)),
    db
      .select()
      .from(quoteTemplateCharges)
      .where(
        and(
          eq(quoteTemplateCharges.workspaceId, workspaceId),
          eq(quoteTemplateCharges.templateId, template.id),
        ),
      )
      .orderBy(asc(quoteTemplateCharges.position)),
  ]);

  return { template, items, charges };
}

function nextPosition(rows: ReadonlyArray<{ position: number }>): number {
  return rows.reduce((highest, row) => Math.max(highest, row.position), -1) + 1;
}

// ---------------------------------------------------------------------------
// Writes: the template itself
// ---------------------------------------------------------------------------

export async function createQuoteTemplate(
  workspaceId: string,
  input: QuoteTemplateInput,
): Promise<QuoteTemplate> {
  const template: QuoteTemplate = {
    id: randomUUID(),
    workspaceId,
    name: input.name,
    title: input.content.title,
    summary: input.content.summary,
    timeline: input.content.timeline,
    terms: input.content.terms,
    currency: input.currency,
    createdAt: new Date(),
  };

  await db.insert(quoteTemplates).values(template);
  return template;
}

/**
 * Edits the template, and only that.
 *
 * Quotes prepared from it hold their own title, lines, and charges, so nothing written here can
 * reach one — sent, historical, or still in draft.
 *
 * The currency is editable while it still means something: existing rows keep the amounts they
 * were written with, so changing it changes only which quotes the template may be applied to.
 */
export async function updateQuoteTemplate(
  workspaceId: string,
  templateId: string,
  input: QuoteTemplateInput,
): Promise<QuoteTemplateMutation> {
  const existing = await getQuoteTemplate(workspaceId, templateId);
  if (!existing) return { ok: false, reason: "unknown-template" };

  await db
    .update(quoteTemplates)
    .set({
      name: input.name,
      title: input.content.title,
      summary: input.content.summary,
      timeline: input.content.timeline,
      terms: input.content.terms,
      currency: input.currency,
    })
    .where(and(eq(quoteTemplates.workspaceId, workspaceId), eq(quoteTemplates.id, templateId)));

  return { ok: true };
}

/**
 * Removes the template and its content.
 *
 * A real delete: no quote refers to a template, so there is nothing to leave dangling and no quote
 * to invalidate. The rows go together in one transaction so a template's content cannot outlive it.
 */
export async function deleteQuoteTemplate(
  workspaceId: string,
  templateId: string,
): Promise<QuoteTemplateMutation> {
  const existing = await getQuoteTemplate(workspaceId, templateId);
  if (!existing) return { ok: false, reason: "unknown-template" };

  db.transaction((tx) => {
    tx.delete(quoteTemplateItems)
      .where(
        and(
          eq(quoteTemplateItems.workspaceId, workspaceId),
          eq(quoteTemplateItems.templateId, templateId),
        ),
      )
      .run();
    tx.delete(quoteTemplateCharges)
      .where(
        and(
          eq(quoteTemplateCharges.workspaceId, workspaceId),
          eq(quoteTemplateCharges.templateId, templateId),
        ),
      )
      .run();
    tx.delete(quoteTemplates)
      .where(and(eq(quoteTemplates.workspaceId, workspaceId), eq(quoteTemplates.id, templateId)))
      .run();
  });

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Writes: the template's content
// ---------------------------------------------------------------------------

/** One of whatever the service is sold by, which the freelancer can then edit on the quote. */
const DEFAULT_SERVICE_QUANTITY_THOUSANDTHS = 1000;

/**
 * Adds a line to a template by copying a service into it.
 *
 * The first of the two snapshots on this path: the service's values are copied here, and applying
 * the template copies them again onto the quote. Neither hop leaves a reference behind, so a quote
 * prepared from a template depends on no live catalog record at all.
 *
 * The currencies must match — a template is priced in one currency and nothing converts.
 */
export async function addTemplateItemFromService(
  workspaceId: string,
  templateId: string,
  serviceId: string,
): Promise<QuoteTemplateMutation> {
  const template = await getQuoteTemplate(workspaceId, templateId);
  if (!template) return { ok: false, reason: "unknown-template" };
  if (template.items.length >= MAX_ITEMS) return { ok: false, reason: "too-many-items" };

  const service = await getService(workspaceId, serviceId);
  if (!service) return { ok: false, reason: "unknown-service" };
  if (service.currency !== template.template.currency) {
    return { ok: false, reason: "currency-mismatch" };
  }

  await db.insert(quoteTemplateItems).values({
    id: randomUUID(),
    workspaceId,
    templateId,
    position: nextPosition(template.items),
    name: service.name,
    // The catalog's own text is a private note — the services form calls it "Notes" and promises
    // it is "for you only". It must not travel onto a line a client reads, and a sent version is
    // immutable, so copying it here would put it permanently in a document they hold. The line's
    // own detail is written on the line.
    description: null,
    unit: service.unit,
    quantityThousandths: DEFAULT_SERVICE_QUANTITY_THOUSANDTHS,
    unitPriceMinor: service.unitPriceMinor,
    createdAt: new Date(),
  });

  return { ok: true };
}

/**
 * Adds a tax or fee to a template by copying a preset into it.
 *
 * `appliesToCurrency` is the same compatibility rule the quote uses: a percentage applies to any
 * currency, a fixed amount only to its own.
 */
export async function addTemplateChargeFromPreset(
  workspaceId: string,
  templateId: string,
  presetId: string,
): Promise<QuoteTemplateMutation> {
  const template = await getQuoteTemplate(workspaceId, templateId);
  if (!template) return { ok: false, reason: "unknown-template" };
  if (template.charges.length >= MAX_CHARGES) return { ok: false, reason: "too-many-charges" };

  const preset = await getTaxPreset(workspaceId, presetId);
  if (!preset) return { ok: false, reason: "unknown-preset" };
  if (!appliesToCurrency(preset, template.template.currency)) {
    return { ok: false, reason: "currency-mismatch" };
  }

  await db.insert(quoteTemplateCharges).values({
    id: randomUUID(),
    workspaceId,
    templateId,
    position: nextPosition(template.charges),
    label: preset.label,
    category: preset.category,
    kind: preset.kind,
    value: preset.value,
    createdAt: new Date(),
  });

  return { ok: true };
}

export async function removeTemplateItem(
  workspaceId: string,
  itemId: string,
): Promise<QuoteTemplateMutation> {
  const deleted = await db
    .delete(quoteTemplateItems)
    .where(
      and(eq(quoteTemplateItems.workspaceId, workspaceId), eq(quoteTemplateItems.id, itemId)),
    )
    .returning({ id: quoteTemplateItems.id });

  return deleted.length > 0 ? { ok: true } : { ok: false, reason: "unknown-item" };
}

export async function removeTemplateCharge(
  workspaceId: string,
  chargeId: string,
): Promise<QuoteTemplateMutation> {
  const deleted = await db
    .delete(quoteTemplateCharges)
    .where(
      and(eq(quoteTemplateCharges.workspaceId, workspaceId), eq(quoteTemplateCharges.id, chargeId)),
    )
    .returning({ id: quoteTemplateCharges.id });

  return deleted.length > 0 ? { ok: true } : { ok: false, reason: "unknown-charge" };
}

/** Whether a template can be applied to a quote written in this currency. Nothing converts. */
export function templateAppliesToCurrency(
  template: QuoteTemplate,
  currency: CurrencyCode,
): boolean {
  return template.currency === currency;
}


/**
 * Adds a hand-written line to a template.
 *
 * The input is parsed by the quote's own `parseQuoteItemInput` with the *template's* currency, so
 * a template line and a quote line are validated by one set of rules and read their amounts the
 * same way. Nothing here re-implements money parsing or bounds.
 */
export async function addTemplateItem(
  workspaceId: string,
  templateId: string,
  input: QuoteItemInput,
): Promise<QuoteTemplateMutation> {
  const template = await getQuoteTemplate(workspaceId, templateId);
  if (!template) return { ok: false, reason: "unknown-template" };
  if (template.items.length >= MAX_ITEMS) return { ok: false, reason: "too-many-items" };

  await db.insert(quoteTemplateItems).values({
    id: randomUUID(),
    workspaceId,
    templateId,
    position: nextPosition(template.items),
    name: input.name,
    description: input.description,
    unit: input.unit,
    quantityThousandths: input.quantityThousandths,
    unitPriceMinor: input.unitPriceMinor,
    createdAt: new Date(),
  });

  return { ok: true };
}

/** Adds a hand-written tax or fee to a template. Its category is part of the input, as on a quote. */
export async function addTemplateCharge(
  workspaceId: string,
  templateId: string,
  input: QuoteChargeInput,
): Promise<QuoteTemplateMutation> {
  const template = await getQuoteTemplate(workspaceId, templateId);
  if (!template) return { ok: false, reason: "unknown-template" };
  if (template.charges.length >= MAX_CHARGES) return { ok: false, reason: "too-many-charges" };

  await db.insert(quoteTemplateCharges).values({
    id: randomUUID(),
    workspaceId,
    templateId,
    position: nextPosition(template.charges),
    label: input.label,
    category: input.category,
    kind: input.kind,
    value: input.value,
    createdAt: new Date(),
  });

  return { ok: true };
}
