import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, isNull } from "drizzle-orm";

import { isAdjustmentKind } from "../adjustment";
import { isChargeCategory, type ChargeCategory } from "../charge-category";
import type { CurrencyCode } from "../currency";
import { db, isUniqueViolation } from "../db";
import {
  deals,
  quoteCharges,
  quoteItems,
  quoteVersions,
  quotes,
  type Quote,
  type QuoteCharge,
  type QuoteItem,
  type QuoteVersion,
} from "../db/schema";
import { readField, type Parsed } from "../form-state";
import { parseMoneyToMinor, parsePercentToBasisPoints, parseQuantityToThousandths } from "../money";
import { endOfLocalDay, parseCalendarDate } from "../timezone";
import {
  INITIAL_QUOTE_STATUS,
  acceptsRevision,
  isEditableStatus,
  presentedStatus,
} from "../quote-status";
import {
  calculateQuoteTotals,
  type QuoteAdjustmentInput,
  type QuoteLineInput,
  type QuoteTotals,
} from "../quote-totals";
import { getBranding } from "./branding";
import { getDeal } from "./deals";
import { getQuoteTemplate, templateAppliesToCurrency } from "./quote-templates";
import { getService } from "./services";
import { appliesToCurrency, getTaxPreset } from "./tax-presets";

/**
 * Bounds on submitted amounts. They are not only cosmetic: `lib/quote-totals.ts` multiplies a
 * base by a percentage, and these limits keep every intermediate product inside
 * `Number.MAX_SAFE_INTEGER` even at their simultaneous worst case
 * (50 lines x 1,000 units x 100,000.00 x 100% ≈ 5e15).
 */
const MAX_DESCRIPTION = 300;
/** The detail under a line's label, and the label a quantity is counted in. */
const MAX_ITEM_DESCRIPTION = 500;
const MAX_UNIT = 24;
const MAX_TITLE = 160;
/** Room for real scope, timing, and terms — bounded because it is stored and re-rendered. */
const MAX_CONTENT = 4000;
const MAX_LABEL = 80;
const MAX_ITEMS = 50;
const MAX_CHARGES = 20;
const MAX_AMOUNT_MINOR = 10_000_000;
const MAX_QUANTITY_THOUSANDTHS = 1_000_000;
const MAX_PERCENT_BASIS_POINTS = 10_000;

export type QuoteContentInput = {
  title: string;
  summary: string | null;
  timeline: string | null;
  terms: string | null;
};

export type QuoteItemInput = {
  /** The label the client reads first. Stored in the legacy `description` column. */
  name: string;
  /** Optional detail under the label, and optional label for the quantity. */
  description: string | null;
  unit: string | null;
  quantityThousandths: number;
  unitPriceMinor: number;
};

export type QuoteChargeInput = {
  /** What it is commercially. Required on every charge, however it was created. */
  category: ChargeCategory;
  label: string;
} & QuoteAdjustmentInput;

/**
 * Everything the quote view needs about one version of a quote, including the totals — computed
 * once, in one place. `version` is the current (highest-numbered) one; the quote process itself
 * carries no commercial data.
 */
export type QuoteDetail = {
  quote: Quote;
  version: QuoteVersion;
  items: QuoteItem[];
  charges: QuoteCharge[];
  totals: QuoteTotals;
};

export type QuoteRefusal =
  | "unknown-deal"
  | "already-exists"
  | "unknown-quote"
  | "unknown-version"
  | "unknown-item"
  | "unknown-charge"
  | "unknown-service"
  | "unknown-preset"
  | "unknown-template"
  | "not-initializable"
  | "currency-mismatch"
  | "not-editable"
  | "too-many-items"
  | "too-many-charges"
  | "nothing-to-send"
  | "not-revisable"
  | "not-current"
  | "already-revised";

export type QuoteMutation = { ok: true } | { ok: false; reason: QuoteRefusal };

// ---------------------------------------------------------------------------
// Parsing untrusted input
// ---------------------------------------------------------------------------

/**
 * The currency is a parameter, not a form field: it comes from the stored quote version, so a
 * submitter cannot change how their amounts are interpreted.
 */
export function parseQuoteItemInput(
  formData: FormData,
  currency: CurrencyCode,
): Parsed<QuoteItemInput> {
  const name = readField(formData, "name");
  const description = readField(formData, "description");
  const unit = readField(formData, "unit");
  const quantityRaw = readField(formData, "quantity");
  const unitPriceRaw = readField(formData, "unitPrice");

  const quantityThousandths = parseQuantityToThousandths(quantityRaw);
  const unitPriceMinor = parseMoneyToMinor(unitPriceRaw, currency);

  const fieldErrors: Record<string, string> = {};

  if (!name) fieldErrors.name = "Description is required.";
  else if (name.length > MAX_DESCRIPTION) {
    fieldErrors.name = `Description must be ${MAX_DESCRIPTION} characters or fewer.`;
  }

  if (description.length > MAX_ITEM_DESCRIPTION) {
    fieldErrors.description = `Details must be ${MAX_ITEM_DESCRIPTION} characters or fewer.`;
  }

  if (unit.length > MAX_UNIT) fieldErrors.unit = `Unit must be ${MAX_UNIT} characters or fewer.`;

  if (!quantityRaw) fieldErrors.quantity = "Quantity is required.";
  else if (quantityThousandths === null) {
    fieldErrors.quantity = "Enter a number with up to 3 decimals.";
  } else if (quantityThousandths === 0) {
    fieldErrors.quantity = "Quantity must be greater than zero.";
  } else if (quantityThousandths > MAX_QUANTITY_THOUSANDTHS) {
    fieldErrors.quantity = "Quantity is too large.";
  }

  if (!unitPriceRaw) fieldErrors.unitPrice = "Unit price is required.";
  else if (unitPriceMinor === null) {
    fieldErrors.unitPrice = `Enter an amount in ${currency}.`;
  } else if (unitPriceMinor > MAX_AMOUNT_MINOR) {
    fieldErrors.unitPrice = "Unit price is too large.";
  }

  if (
    quantityThousandths === null ||
    unitPriceMinor === null ||
    Object.keys(fieldErrors).length > 0
  ) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    value: {
      name,
      description: description || null,
      unit: unit || null,
      quantityThousandths,
      unitPriceMinor,
    },
  };
}

/**
 * Reads a kind/value pair. `field` names the value input so the same logic serves the discount
 * and a charge without either growing its own copy of the rules.
 */
function parseAdjustment(
  formData: FormData,
  currency: CurrencyCode,
  field: string,
  fieldErrors: Record<string, string>,
): QuoteAdjustmentInput | null {
  const kindRaw = readField(formData, `${field}Kind`);
  const valueRaw = readField(formData, field);
  const kind = isAdjustmentKind(kindRaw) ? kindRaw : null;

  if (!kind) {
    fieldErrors[`${field}Kind`] = "Choose percentage or fixed amount.";
    return null;
  }

  if (!valueRaw) {
    fieldErrors[field] = "Enter a value.";
    return null;
  }

  if (kind === "percentage") {
    const basisPoints = parsePercentToBasisPoints(valueRaw);
    if (basisPoints === null) {
      fieldErrors[field] = "Enter a percentage with up to 2 decimals.";
      return null;
    }
    if (basisPoints > MAX_PERCENT_BASIS_POINTS) {
      fieldErrors[field] = "Percentage cannot exceed 100%.";
      return null;
    }
    return { kind, value: basisPoints };
  }

  const minor = parseMoneyToMinor(valueRaw, currency);
  if (minor === null) {
    fieldErrors[field] = `Enter an amount in ${currency}.`;
    return null;
  }
  if (minor > MAX_AMOUNT_MINOR) {
    fieldErrors[field] = "Amount is too large.";
    return null;
  }
  return { kind, value: minor };
}

export function parseQuoteChargeInput(
  formData: FormData,
  currency: CurrencyCode,
): Parsed<QuoteChargeInput> {
  const label = readField(formData, "label");
  const categoryRaw = readField(formData, "category");
  const category = isChargeCategory(categoryRaw) ? categoryRaw : null;
  const fieldErrors: Record<string, string> = {};

  if (!label) fieldErrors.label = "Name is required.";
  else if (label.length > MAX_LABEL) {
    fieldErrors.label = `Name must be ${MAX_LABEL} characters or fewer.`;
  }

  // Two axes, two Sources of Truth: what it is (lib/charge-category.ts) and how it is expressed
  // (lib/adjustment.ts). Neither is optional and neither is guessed.
  if (!category) fieldErrors.category = "Choose tax or fee.";

  const adjustment = parseAdjustment(formData, currency, "value", fieldErrors);

  if (!category || !adjustment || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return { ok: true, value: { label, category, ...adjustment } };
}

/** An empty kind means "no discount", which is a valid submission rather than an error. */
export function parseQuoteDiscountInput(
  formData: FormData,
  currency: CurrencyCode,
): Parsed<QuoteAdjustmentInput | null> {
  if (!readField(formData, "discountKind")) return { ok: true, value: null };

  const fieldErrors: Record<string, string> = {};
  const adjustment = parseAdjustment(formData, currency, "discount", fieldErrors);

  if (!adjustment || Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, value: adjustment };
}

/** The title the client will see. The deal's own title and description stay internal. */
/**
 * The client-facing commercial content of a quote version: what it is called, what is being
 * proposed, when, and on what terms.
 *
 * Only the title is required — a quote must be called something. The rest are optional because a
 * short quote may not need them, and an empty field is stored as null rather than as "".
 *
 * The deal's own title and description are deliberately absent: PRODUCT.md keeps those internal,
 * and these fields are what replaces them for the client.
 */
export function parseQuoteContentInput(formData: FormData): Parsed<QuoteContentInput> {
  const title = readField(formData, "title");
  const summary = readField(formData, "summary");
  const timeline = readField(formData, "timeline");
  const terms = readField(formData, "terms");

  const fieldErrors: Record<string, string> = {};

  if (!title) fieldErrors.title = "Title is required.";
  else if (title.length > MAX_TITLE) {
    fieldErrors.title = `Title must be ${MAX_TITLE} characters or fewer.`;
  }

  for (const [field, value] of [
    ["summary", summary],
    ["timeline", timeline],
    ["terms", terms],
  ] as const) {
    if (value.length > MAX_CONTENT) {
      fieldErrors[field] = `Please keep this under ${MAX_CONTENT} characters.`;
    }
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return {
    ok: true,
    value: {
      title,
      summary: summary || null,
      timeline: timeline || null,
      terms: terms || null,
    },
  };
}

/**
 * What the freelancer confirms when sending: an optional validity period.
 *
 * `<input type="date">` submits `YYYY-MM-DD` with no timezone, and the freelancer means "valid
 * through that day". It is stored as the last millisecond of that day in UTC, which is the one
 * interpretation this file makes — see `sendQuoteVersion`, which is where it becomes history.
 */
export function parseQuoteSendInput(
  formData: FormData,
  now: Date,
  timezone: string,
): Parsed<Date | null> {
  const raw = readField(formData, "validUntil");
  if (!raw) return { ok: true, value: null };

  const date = parseCalendarDate(raw);
  if (!date) {
    return { ok: false, fieldErrors: { validUntil: "Enter a real date as YYYY-MM-DD." } };
  }

  // "Valid until the 31st" means the whole of the 31st where the freelancer is. The stored value
  // is the absolute instant that resolves to, so expiry stays a plain comparison everywhere else.
  const validUntil = endOfLocalDay(date, timezone);

  if (validUntil.getTime() < now.getTime()) {
    return { ok: false, fieldErrors: { validUntil: "Choose a date that has not passed." } };
  }

  return { ok: true, value: validUntil };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Returns null for a deal in another workspace, or one that has no quote yet.
 *
 * A quote always has at least version 1 — `createQuoteForDeal` writes both in one transaction —
 * so a quote row without a version is a corrupt database, not a state to render.
 */
export async function getQuoteForDeal(
  workspaceId: string,
  dealId: string,
): Promise<QuoteDetail | null> {
  const quote = await findQuoteForDeal(workspaceId, dealId);
  if (!quote) return null;

  const version = await getCurrentVersion(workspaceId, quote.id);
  if (!version) return null;

  return loadVersionDetail(quote, version);
}

/**
 * One named version of a deal's quote, for reading history. Returns null for a version number
 * that does not exist — a superseded version is still readable, never editable.
 */
export async function getQuoteVersionForDeal(
  workspaceId: string,
  dealId: string,
  versionNumber: number,
): Promise<QuoteDetail | null> {
  const quote = await findQuoteForDeal(workspaceId, dealId);
  if (!quote) return null;

  const version = (
    await db
      .select()
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.workspaceId, workspaceId),
          eq(quoteVersions.quoteId, quote.id),
          eq(quoteVersions.versionNumber, versionNumber),
        ),
      )
      .limit(1)
  ).at(0);

  if (!version) return null;
  return loadVersionDetail(quote, version);
}

/** The version history of one quote, newest first. `current` marks the highest-numbered one. */
export type QuoteVersionSummary = Pick<
  QuoteVersion,
  "versionNumber" | "status" | "sentAt" | "validUntil" | "totalMinor" | "currency"
> & { current: boolean };

/**
 * Every version of a quote, newest first.
 *
 * `current` is decided here, from the same ordering `getCurrentVersion` uses, so no view has to
 * work out which version is the live proposal and no column has to record it.
 */
export async function listQuoteVersions(
  workspaceId: string,
  quoteId: string,
): Promise<QuoteVersionSummary[]> {
  const rows = await db
    .select({
      versionNumber: quoteVersions.versionNumber,
      status: quoteVersions.status,
      sentAt: quoteVersions.sentAt,
      validUntil: quoteVersions.validUntil,
      totalMinor: quoteVersions.totalMinor,
      currency: quoteVersions.currency,
    })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.quoteId, quoteId)))
    .orderBy(desc(quoteVersions.versionNumber));

  return rows.map((row, index) => ({ ...row, current: index === 0 }));
}

/**
 * Whether a version is still the quote's current proposal.
 *
 * Derived from the same highest-number rule as everything else, so the client-facing boundary
 * can ask the question without a second notion of "current" existing anywhere.
 */
export async function isCurrentVersion(version: QuoteVersion): Promise<boolean> {
  const current = await getCurrentVersion(version.workspaceId, version.quoteId);
  return current?.id === version.id;
}

async function findQuoteForDeal(workspaceId: string, dealId: string): Promise<Quote | undefined> {
  return (
    await db
      .select()
      .from(quotes)
      .where(and(eq(quotes.workspaceId, workspaceId), eq(quotes.dealId, dealId)))
      .limit(1)
  ).at(0);
}

/**
 * The current proposal is the highest-numbered version. Deriving it from the history means there
 * is no second place where "current" is recorded, and so no way for the two to disagree once
 * revisions exist.
 */
async function getCurrentVersion(
  workspaceId: string,
  quoteId: string,
): Promise<QuoteVersion | undefined> {
  return (
    await db
      .select()
      .from(quoteVersions)
      .where(
        and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.quoteId, quoteId)),
      )
      .orderBy(desc(quoteVersions.versionNumber))
      .limit(1)
  ).at(0);
}

async function loadVersionDetail(quote: Quote, version: QuoteVersion): Promise<QuoteDetail> {
  return { quote, ...(await loadVersionContent(version)) };
}

/**
 * A version's lines, charges, and totals.
 *
 * Exported because the client-facing share reads the same content through a different trust
 * boundary (`lib/data/quote-shares.ts`), and that view must show exactly what the workspace
 * shows — not a second assembly of it.
 */
export async function loadVersionContent(version: QuoteVersion): Promise<{
  version: QuoteVersion;
  items: QuoteItem[];
  charges: QuoteCharge[];
  totals: QuoteTotals;
}> {
  const [items, charges] = await Promise.all([
    db
      .select()
      .from(quoteItems)
      .where(
        and(
          eq(quoteItems.workspaceId, version.workspaceId),
          eq(quoteItems.quoteVersionId, version.id),
        ),
      )
      .orderBy(asc(quoteItems.position)),
    db
      .select()
      .from(quoteCharges)
      .where(
        and(
          eq(quoteCharges.workspaceId, version.workspaceId),
          eq(quoteCharges.quoteVersionId, version.id),
        ),
      )
      .orderBy(asc(quoteCharges.position)),
  ]);

  return { version, items, charges, totals: readVersionTotals(version, items, charges) };
}

/**
 * A sent version answers with the totals it presented; a draft is calculated as it is edited.
 * Either way the numbers came from `calculateQuoteTotals` — the snapshot was written by it at
 * send time — so there is still one implementation of the arithmetic.
 */
function readVersionTotals(
  version: QuoteVersion,
  items: QuoteLineInput[],
  charges: QuoteAdjustmentInput[],
): QuoteTotals {
  return (
    readSentTotals(version) ??
    calculateQuoteTotals({ lines: items, discount: readDiscount(version), charges })
  );
}

/** The five totals columns are written together when a version is sent, or not at all. */
function readSentTotals(version: QuoteVersion): QuoteTotals | null {
  const { subtotalMinor, discountMinor, netMinor, chargesTotalMinor, totalMinor } = version;

  if (
    subtotalMinor === null ||
    discountMinor === null ||
    netMinor === null ||
    chargesTotalMinor === null ||
    totalMinor === null
  ) {
    return null;
  }

  return { subtotalMinor, discountMinor, netMinor, chargesTotalMinor, totalMinor };
}

/** The discount is stored as two nullable columns; only a complete pair counts as a discount. */
export function readDiscount(version: QuoteVersion): QuoteAdjustmentInput | null {
  if (!version.discountKind || version.discountValue === null) return null;
  return { kind: version.discountKind, value: version.discountValue };
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * Resolves a quote version from an untrusted id and refuses if it may no longer be edited.
 *
 * Today only draft version 1 exists so the status check cannot fail, but it is the single point
 * that will stop a sent version being mutated once sending exists. Placing it here means each
 * mutation inherits it rather than remembering to repeat it.
 */
async function findEditableVersion(
  workspaceId: string,
  versionId: string,
): Promise<{ ok: true; version: QuoteVersion } | { ok: false; reason: QuoteRefusal }> {
  const version = (
    await db
      .select()
      .from(quoteVersions)
      .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)))
      .limit(1)
  ).at(0);

  if (!version) return { ok: false, reason: "unknown-version" };
  if (!isEditableStatus(version.status)) return { ok: false, reason: "not-editable" };
  return { ok: true, version };
}

async function findEditableItem(
  workspaceId: string,
  itemId: string,
): Promise<
  { ok: true; item: QuoteItem; version: QuoteVersion } | { ok: false; reason: QuoteRefusal }
> {
  const item = (
    await db
      .select()
      .from(quoteItems)
      .where(and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.id, itemId)))
      .limit(1)
  ).at(0);

  if (!item) return { ok: false, reason: "unknown-item" };

  const guard = await findEditableVersion(workspaceId, item.quoteVersionId);
  if (!guard.ok) return guard;

  return { ok: true, item, version: guard.version };
}

function nextPosition(rows: ReadonlyArray<{ position: number }>): number {
  return rows.reduce((highest, row) => Math.max(highest, row.position), -1) + 1;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** A quote is created together with the draft version 1 that its editor works on. */
export const FIRST_VERSION_NUMBER = 1;

/**
 * Starts the deal's one quote process and its first version in a single transaction, so a quote
 * can never exist without the version that holds its content.
 *
 * The currency is taken from the stored deal, never from the request, so a version can only ever
 * be written in the currency the deal was created with.
 */
export async function createQuoteForDeal(
  workspaceId: string,
  dealId: string,
): Promise<
  { ok: true; quote: Quote; version: QuoteVersion } | { ok: false; reason: QuoteRefusal }
> {
  const deal = await getDeal(workspaceId, dealId);
  if (!deal) return { ok: false, reason: "unknown-deal" };

  const now = new Date();

  const quote: Quote = {
    id: randomUUID(),
    workspaceId,
    dealId: deal.id,
    createdAt: now,
  };

  const version: QuoteVersion = {
    id: randomUUID(),
    workspaceId,
    quoteId: quote.id,
    versionNumber: FIRST_VERSION_NUMBER,
    // Seeded from the deal so a quote is never untitled, then owned by the version: editing the
    // deal's internal title afterwards must not change what a client was shown.
    title: deal.title,
    // The commercial content starts empty: the deal's description is internal and is not a
    // client-facing summary, so nothing is seeded from it.
    summary: null,
    timeline: null,
    terms: null,
    currency: deal.currency,
    status: INITIAL_QUOTE_STATUS,
    discountKind: null,
    discountValue: null,
    createdAt: now,
    // Written only when the version is sent, and never again. A draft has no branding snapshot:
    // it renders from the workspace's current branding until the moment it is sent.
    sentAt: null,
    validUntil: null,
    brandName: null,
    brandLogoKey: null,
    brandPrimaryColor: null,
    brandAccentColor: null,
    brandTypography: null,
    subtotalMinor: null,
    discountMinor: null,
    netMinor: null,
    chargesTotalMinor: null,
    totalMinor: null,
  };

  try {
    db.transaction((tx) => {
      tx.insert(quotes).values(quote).run();
      tx.insert(quoteVersions).values(version).run();
    });
  } catch (error) {
    // The unique index on deal_id is what actually enforces one quote per deal, so a
    // double-submit lands here rather than creating a second quote process.
    if (isUniqueViolation(error)) return { ok: false, reason: "already-exists" };
    throw error;
  }

  return { ok: true, quote, version };
}

export async function addQuoteItem(
  workspaceId: string,
  versionId: string,
  input: QuoteItemInput,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  const existing = await db
    .select({ position: quoteItems.position })
    .from(quoteItems)
    .where(
      and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.quoteVersionId, versionId)),
    );

  if (existing.length >= MAX_ITEMS) return { ok: false, reason: "too-many-items" };

  await db.insert(quoteItems).values({
    id: randomUUID(),
    workspaceId,
    quoteVersionId: versionId,
    position: nextPosition(existing),
    name: input.name,
    description: input.description,
    unit: input.unit,
    quantityThousandths: input.quantityThousandths,
    unitPriceMinor: input.unitPriceMinor,
    createdAt: new Date(),
  });

  return { ok: true };
}

/** One of whatever the service is sold by, which the freelancer can then edit like any line. */
const DEFAULT_SERVICE_QUANTITY_THOUSANDTHS = 1000;

/**
 * Adds a line by copying a service into it.
 *
 * This is PRODUCT.md §11's copy-on-use rule, and the copy is the whole of it: the service's name
 * becomes the line's description, its price becomes the line's price, its unit label comes along,
 * and the new row keeps no reference to where any of it came from. Editing or deleting the service
 * afterwards therefore cannot reach this quote — there is nothing left to follow.
 *
 * Both ids are untrusted. The version is resolved through `findEditableVersion`, so a sent version
 * refuses exactly as it does for a hand-written line, and the service is re-read inside the
 * workspace — one belonging to anyone else is `unknown-service`.
 *
 * The currencies must match. A version's currency came from its deal and cannot change, so this
 * refuses rather than converting: PRODUCT.md is explicit that QuoteFlow never converts currencies.
 */
export async function addQuoteItemFromService(
  workspaceId: string,
  versionId: string,
  serviceId: string,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  const service = await getService(workspaceId, serviceId);
  if (!service) return { ok: false, reason: "unknown-service" };
  if (service.currency !== guard.version.currency) {
    return { ok: false, reason: "currency-mismatch" };
  }

  const existing = await db
    .select({ position: quoteItems.position })
    .from(quoteItems)
    .where(
      and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.quoteVersionId, versionId)),
    );

  if (existing.length >= MAX_ITEMS) return { ok: false, reason: "too-many-items" };

  await db.insert(quoteItems).values({
    id: randomUUID(),
    workspaceId,
    quoteVersionId: versionId,
    position: nextPosition(existing),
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

export async function updateQuoteItem(
  workspaceId: string,
  itemId: string,
  input: QuoteItemInput,
): Promise<QuoteMutation> {
  const guard = await findEditableItem(workspaceId, itemId);
  if (!guard.ok) return guard;

  await db
    .update(quoteItems)
    .set({
      name: input.name,
      // Both optional fields are part of the edit, so a draft can clear either one.
      description: input.description,
      unit: input.unit,
      quantityThousandths: input.quantityThousandths,
      unitPriceMinor: input.unitPriceMinor,
    })
    .where(and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.id, itemId)));

  return { ok: true };
}

export async function removeQuoteItem(
  workspaceId: string,
  itemId: string,
): Promise<QuoteMutation> {
  const guard = await findEditableItem(workspaceId, itemId);
  if (!guard.ok) return guard;

  await db
    .delete(quoteItems)
    .where(and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.id, itemId)));

  return { ok: true };
}

export async function addQuoteCharge(
  workspaceId: string,
  versionId: string,
  input: QuoteChargeInput,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  const existing = await db
    .select({ position: quoteCharges.position })
    .from(quoteCharges)
    .where(
      and(eq(quoteCharges.workspaceId, workspaceId), eq(quoteCharges.quoteVersionId, versionId)),
    );

  if (existing.length >= MAX_CHARGES) return { ok: false, reason: "too-many-charges" };

  await db.insert(quoteCharges).values({
    id: randomUUID(),
    workspaceId,
    quoteVersionId: versionId,
    position: nextPosition(existing),
    label: input.label,
    category: input.category,
    kind: input.kind,
    value: input.value,
    createdAt: new Date(),
  });

  return { ok: true };
}

/**
 * Adds a tax or fee by copying a preset into it.
 *
 * The same copy-on-use rule as a service, on the charge side: the preset's label, kind, and value
 * become the charge's own, and the row keeps no reference to the catalog. Editing or deleting the
 * preset afterwards cannot move this quote's totals, because nothing recomputes them from it.
 *
 * Both ids are untrusted: the version is resolved through `findEditableVersion`, so a sent version
 * refuses exactly as it does for a hand-written charge, and the preset is re-read inside the
 * workspace. `appliesToCurrency` is what decides compatibility — a percentage always applies, a
 * fixed amount only in its own currency, and nothing converts.
 *
 * The arithmetic is untouched: the charge is stored in the same shape a custom one is, so
 * `calculateQuoteTotals` reads it identically and taxes stay out of the service revenue.
 */
export async function addQuoteChargeFromPreset(
  workspaceId: string,
  versionId: string,
  presetId: string,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  const preset = await getTaxPreset(workspaceId, presetId);
  if (!preset) return { ok: false, reason: "unknown-preset" };
  if (!appliesToCurrency(preset, guard.version.currency)) {
    return { ok: false, reason: "currency-mismatch" };
  }

  const existing = await db
    .select({ position: quoteCharges.position })
    .from(quoteCharges)
    .where(
      and(eq(quoteCharges.workspaceId, workspaceId), eq(quoteCharges.quoteVersionId, versionId)),
    );

  if (existing.length >= MAX_CHARGES) return { ok: false, reason: "too-many-charges" };

  await db.insert(quoteCharges).values({
    id: randomUUID(),
    workspaceId,
    quoteVersionId: versionId,
    position: nextPosition(existing),
    label: preset.label,
    category: preset.category,
    kind: preset.kind,
    value: preset.value,
    createdAt: new Date(),
  });

  return { ok: true };
}

export async function removeQuoteCharge(
  workspaceId: string,
  chargeId: string,
): Promise<QuoteMutation> {
  const charge = (
    await db
      .select()
      .from(quoteCharges)
      .where(and(eq(quoteCharges.workspaceId, workspaceId), eq(quoteCharges.id, chargeId)))
      .limit(1)
  ).at(0);

  if (!charge) return { ok: false, reason: "unknown-charge" };

  const guard = await findEditableVersion(workspaceId, charge.quoteVersionId);
  if (!guard.ok) return guard;

  await db
    .delete(quoteCharges)
    .where(and(eq(quoteCharges.workspaceId, workspaceId), eq(quoteCharges.id, chargeId)));

  return { ok: true };
}

/**
 * Sends the draft: the moment the version stops being editable and becomes history.
 *
 * `findEditableVersion` is the same guard every edit passes through, so a version can only be
 * sent once — a second attempt is refused as not-editable, exactly like an edit would be. The
 * totals are computed here by `calculateQuoteTotals` and stored on the version, because
 * PRODUCT.md §11 requires a sent version preserve the financial calculation presented.
 *
 * Client access is deliberately not created here: a share is a separate, revocable credential
 * (`lib/data/quote-shares.ts`), and sending must not be the only moment one can exist.
 */
export async function sendQuoteVersion(
  workspaceId: string,
  versionId: string,
  validUntil: Date | null,
  now: Date = new Date(),
): Promise<{ ok: true; version: QuoteVersion } | { ok: false; reason: QuoteRefusal }> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  const { items, totals } = await loadVersionContent(guard.version);
  // A quote with no lines proposes nothing; sending it would freeze an empty document forever.
  if (items.length === 0) return { ok: false, reason: "nothing-to-send" };

  // The presentation is snapshotted for the same reason the totals are: PRODUCT.md §11 requires a
  // sent version keep what it presented, and branding is part of what a client was shown.
  const branding = await getBranding(workspaceId);

  const sent: QuoteVersion = {
    ...guard.version,
    status: "sent",
    sentAt: now,
    validUntil,
    brandName: branding.name,
    brandLogoKey: branding.logoKey,
    brandPrimaryColor: branding.primaryColor,
    brandAccentColor: branding.accentColor,
    brandTypography: branding.typography,
    ...totals,
  };

  // The deal this version belongs to, read through its own quote — never from a request.
  const quote = (
    await db
      .select({ dealId: quotes.dealId })
      .from(quotes)
      .where(and(eq(quotes.workspaceId, workspaceId), eq(quotes.id, guard.version.quoteId)))
      .limit(1)
  ).at(0);

  if (!quote) return { ok: false, reason: "unknown-quote" };

  // The version and the deal's pipeline start move together: sending the first quote *is* the
  // moment the opportunity entered the pipeline, so a send that fails records neither.
  db.transaction((tx) => {
    tx.update(quoteVersions)
      .set({
        status: sent.status,
        sentAt: sent.sentAt,
        validUntil: sent.validUntil,
        brandName: sent.brandName,
        brandLogoKey: sent.brandLogoKey,
        brandPrimaryColor: sent.brandPrimaryColor,
        brandAccentColor: sent.brandAccentColor,
        brandTypography: sent.brandTypography,
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        netMinor: totals.netMinor,
        chargesTotalMinor: totals.chargesTotalMinor,
        totalMinor: totals.totalMinor,
      })
      .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)))
      .run();

    // `IS NULL` is what makes this write-once: a revision, or any later send, matches nothing and
    // leaves the original moment alone. No read-then-write, so two sends racing cannot both set it.
    tx.update(deals)
      .set({ pipelineStartedAt: now })
      .where(
        and(
          eq(deals.workspaceId, workspaceId),
          eq(deals.id, quote.dealId),
          isNull(deals.pipelineStartedAt),
        ),
      )
      .run();
  });

  return { ok: true, version: sent };
}

/**
 * Revises the quote's current version into the next draft.
 *
 * This is the only way a sent version is ever "changed", and it changes nothing: the previous
 * version keeps its status, its sent timestamps, its stored totals, its lines, its share links,
 * and every decision the client recorded against it. What is copied is the commercial content
 * the freelancer is about to edit — title, currency, discount, lines, charges — as fresh rows.
 *
 * Deliberately not copied: `sentAt`, `validUntil`, the totals snapshot, share credentials, and
 * the decision history. A draft has been shown to nobody, so none of those describe it.
 *
 * Refusals, all derived from stored state rather than the request:
 *
 *   - `unknown-version` — not this workspace's version;
 *   - `not-current`     — an older version; a revision continues the history, never forks it;
 *   - `not-revisable`   — the version's effective state does not take a revision: a draft is
 *                         still edited in place, and an accepted or rejected version is an
 *                         outcome. `acceptsRevision` in lib/quote-status.ts is that rule;
 *   - `already-revised` — the next number was taken between the check and the insert.
 *
 * The state tested is the *presented* one, so an expired version is revisable — PRODUCT.md §11
 * requires a new version to change the validity of a sent quote, and this is that path.
 *
 * The currency is copied from the version being revised, which copied it from the deal: every
 * version of a quote is written in the deal's one currency, and nothing here can change that.
 */
export async function createQuoteRevision(
  workspaceId: string,
  versionId: string,
  now: Date = new Date(),
): Promise<{ ok: true; version: QuoteVersion } | { ok: false; reason: QuoteRefusal }> {
  const source = (
    await db
      .select()
      .from(quoteVersions)
      .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)))
      .limit(1)
  ).at(0);

  if (!source) return { ok: false, reason: "unknown-version" };

  const current = await getCurrentVersion(workspaceId, source.quoteId);
  if (!current || current.id !== source.id) return { ok: false, reason: "not-current" };

  // The lifecycle decides, not this function: a sent or viewed proposal may be improved, a
  // change request answered, and an expired one re-issued, while a draft and a decided version
  // may not. Expiry is derived here rather than stored, so the presented status is what is tested.
  if (!acceptsRevision(presentedStatus(source.status, source.validUntil, now))) {
    return { ok: false, reason: "not-revisable" };
  }

  const [items, charges] = await Promise.all([
    db
      .select()
      .from(quoteItems)
      .where(
        and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.quoteVersionId, source.id)),
      )
      .orderBy(asc(quoteItems.position)),
    db
      .select()
      .from(quoteCharges)
      .where(
        and(eq(quoteCharges.workspaceId, workspaceId), eq(quoteCharges.quoteVersionId, source.id)),
      )
      .orderBy(asc(quoteCharges.position)),
  ]);

  const revision: QuoteVersion = {
    id: randomUUID(),
    workspaceId,
    quoteId: source.quoteId,
    versionNumber: source.versionNumber + 1,
    title: source.title,
    // A revision continues the same proposal, so its commercial content comes across with it.
    summary: source.summary,
    timeline: source.timeline,
    terms: source.terms,
    currency: source.currency,
    status: INITIAL_QUOTE_STATUS,
    discountKind: source.discountKind,
    discountValue: source.discountValue,
    createdAt: now,
    sentAt: null,
    validUntil: null,
    // A revision is a new draft, so it takes today's branding when *it* is sent — never the
    // snapshot of the version it was copied from.
    brandName: null,
    brandLogoKey: null,
    brandPrimaryColor: null,
    brandAccentColor: null,
    brandTypography: null,
    subtotalMinor: null,
    discountMinor: null,
    netMinor: null,
    chargesTotalMinor: null,
    totalMinor: null,
  };

  try {
    db.transaction((tx) => {
      tx.insert(quoteVersions).values(revision).run();

      for (const item of items) {
        tx.insert(quoteItems)
          .values({
            id: randomUUID(),
            workspaceId,
            quoteVersionId: revision.id,
            position: item.position,
            name: item.name,
            description: item.description,
            unit: item.unit,
            quantityThousandths: item.quantityThousandths,
            unitPriceMinor: item.unitPriceMinor,
            createdAt: now,
          })
          .run();
      }

      for (const charge of charges) {
        tx.insert(quoteCharges)
          .values({
            id: randomUUID(),
            workspaceId,
            quoteVersionId: revision.id,
            position: charge.position,
            label: charge.label,
            category: charge.category,
            kind: charge.kind,
            value: charge.value,
            createdAt: now,
          })
          .run();
      }
    });
  } catch (error) {
    // The unique index on (quote_id, version_number) is what actually stops two revisions of the
    // same version, so a double-submit lands here rather than forking the history.
    if (isUniqueViolation(error)) return { ok: false, reason: "already-revised" };
    throw error;
  }

  return { ok: true, version: revision };
}

/**
 * Prepares a draft from a template, by copying the template's content into it.
 *
 * A template is a starting point, never a parent: what lands here is a copy, owned by this version
 * from the moment it is written, and the quote records nothing about where it came from. Editing
 * or deleting the template afterwards cannot reach this quote — there is nothing to follow, which
 * is the same guarantee a service and a preset already give, applied to a whole document.
 *
 * What is copied: the client-facing content — title, summary, timeline, terms — and every line and
 * charge, in their template order.
 *
 * What is not: anything about the quote process. A template has no deal, no client, no status, no
 * version number, no validity, and no discount, and applying one changes none of those here.
 *
 * A template *initializes* a draft; it is not a content-insertion mechanism. `isInitializable`
 * below is that rule: a draft that already carries lines, charges, or written commercial content
 * refuses, so applying twice cannot silently duplicate a tax or overwrite something the freelancer
 * wrote. The title alone does not block it — it was seeded from the deal, not authored.
 *
 * Both ids are untrusted. The version is resolved through `findEditableVersion`, so a sent version
 * refuses exactly as it does for a single line, and the template is re-read inside the workspace.
 * The currencies must match — a template is priced in one currency, and nothing converts.
 *
 * Everything is written in one transaction, so a template cannot land half-applied.
 */
/**
 * Whether a draft is still empty enough for a template to initialize it.
 *
 * "Empty enough" means nothing the freelancer authored: no lines, no taxes or fees, and no
 * summary, timeline, or terms. The title is excluded on purpose — every version is created with
 * one, seeded from the deal, so requiring it to be blank would make a template applicable never.
 *
 * This is what stops a second application from duplicating content, without needing to know
 * whether a template was ever applied: the draft's own state answers the question, and no
 * reference to a template is kept anywhere.
 */
async function isInitializable(workspaceId: string, version: QuoteVersion): Promise<boolean> {
  if (version.summary !== null || version.timeline !== null || version.terms !== null) {
    return false;
  }

  const [items, charges] = await Promise.all([
    db
      .select({ id: quoteItems.id })
      .from(quoteItems)
      .where(
        and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.quoteVersionId, version.id)),
      )
      .limit(1),
    db
      .select({ id: quoteCharges.id })
      .from(quoteCharges)
      .where(
        and(
          eq(quoteCharges.workspaceId, workspaceId),
          eq(quoteCharges.quoteVersionId, version.id),
        ),
      )
      .limit(1),
  ]);

  return items.length === 0 && charges.length === 0;
}

export async function applyQuoteTemplate(
  workspaceId: string,
  versionId: string,
  templateId: string,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  const template = await getQuoteTemplate(workspaceId, templateId);
  if (!template) return { ok: false, reason: "unknown-template" };
  if (!templateAppliesToCurrency(template.template, guard.version.currency)) {
    return { ok: false, reason: "currency-mismatch" };
  }

  if (!(await isInitializable(workspaceId, guard.version))) {
    return { ok: false, reason: "not-initializable" };
  }

  // The quote's own ceilings still decide: a template may not put a draft past a limit a
  // freelancer could not have reached by hand.
  if (template.items.length > MAX_ITEMS) return { ok: false, reason: "too-many-items" };
  if (template.charges.length > MAX_CHARGES) return { ok: false, reason: "too-many-charges" };

  const now = new Date();

  db.transaction((tx) => {
    tx.update(quoteVersions)
      .set({
        title: template.template.title,
        summary: template.template.summary,
        timeline: template.template.timeline,
        terms: template.template.terms,
      })
      .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)))
      .run();

    template.items.forEach((item, index) => {
      tx.insert(quoteItems)
        .values({
          id: randomUUID(),
          workspaceId,
          quoteVersionId: versionId,
          position: index,
          name: item.name,
          description: item.description,
          unit: item.unit,
          quantityThousandths: item.quantityThousandths,
          unitPriceMinor: item.unitPriceMinor,
          createdAt: now,
        })
        .run();
    });

    template.charges.forEach((charge, index) => {
      tx.insert(quoteCharges)
        .values({
          id: randomUUID(),
          workspaceId,
          quoteVersionId: versionId,
          position: index,
          label: charge.label,
          category: charge.category,
          kind: charge.kind,
          value: charge.value,
          createdAt: now,
        })
        .run();
    });
  });

  return { ok: true };
}

/**
 * Edits the version's commercial content in place.
 *
 * Guarded like every other mutation: `findEditableVersion` refuses anything but a draft, which is
 * what keeps a sent version's scope, timing, and terms exactly as the client read them.
 */
export async function setQuoteContent(
  workspaceId: string,
  versionId: string,
  input: QuoteContentInput,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  await db
    .update(quoteVersions)
    .set({
      title: input.title,
      summary: input.summary,
      timeline: input.timeline,
      terms: input.terms,
    })
    .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)));

  return { ok: true };
}

export async function setQuoteDiscount(
  workspaceId: string,
  versionId: string,
  discount: QuoteAdjustmentInput | null,
): Promise<QuoteMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  await db
    .update(quoteVersions)
    .set({
      discountKind: discount?.kind ?? null,
      discountValue: discount?.value ?? null,
    })
    .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)));

  return { ok: true };
}
