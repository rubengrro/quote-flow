import "server-only";

import { randomUUID } from "node:crypto";

import { and, desc, eq } from "drizzle-orm";

import { isCurrencyCode, type CurrencyCode } from "../currency";
import { db } from "../db";
import { clients, deals, type Deal } from "../db/schema";
import { acceptsLoss, isLossReason, INITIAL_DEAL_STATUS, type LossReason } from "../deal-status";
import { readField, type Parsed } from "../form-state";
import { getClient } from "./clients";

const MAX_TITLE = 160;
const MAX_DESCRIPTION = 2000;
/** A note is a reminder to the freelancer, not a document. */
const MAX_LOSS_NOTE = 500;

export type DealInput = {
  clientId: string;
  title: string;
  description: string | null;
  currency: CurrencyCode;
  contractRequired: boolean;
};

/**
 * The two answers the contract question accepts, as they travel in a form.
 *
 * A radio group of explicit values rather than a checkbox: an unchecked box is absent from the
 * submission, so "no answer" and "no contract" would be the same wire shape, and PRODUCT.md §19
 * asks consequential choices to be explicit. Neither value is a default here — the parser refuses
 * anything else, so a malformed or missing answer is a field error, not a silent false.
 */
const CONTRACT_REQUIRED_VALUES = { yes: true, no: false } as const;

function readContractRequired(formData: FormData): boolean | null {
  const raw = readField(formData, "contractRequired");
  return raw in CONTRACT_REQUIRED_VALUES
    ? CONTRACT_REQUIRED_VALUES[raw as keyof typeof CONTRACT_REQUIRED_VALUES]
    : null;
}

/** A deal in a list, with just enough of its client to be recognisable. */
export type DealSummary = Pick<
  Deal,
  "id" | "title" | "currency" | "status" | "closedAt" | "contractRequired" | "createdAt"
> & {
  clientId: string;
  clientName: string;
};

export type DealDetail = Deal & {
  clientName: string;
  clientCompany: string | null;
  clientContactEmail: string | null;
};

/**
 * Validates an untrusted submission.
 *
 * `clientId` is only checked for presence here — whether that client exists *and belongs to
 * this workspace* is decided in `createDeal`, where the workspace is known.
 */
export function parseDealInput(formData: FormData): Parsed<DealInput> {
  const clientId = readField(formData, "clientId");
  const title = readField(formData, "title");
  const description = readField(formData, "description");
  const currencyRaw = readField(formData, "currency");
  // Narrowed against the currency Source of Truth, so an unsupported code never reaches the row.
  const currency = isCurrencyCode(currencyRaw) ? currencyRaw : null;
  const contractRequired = readContractRequired(formData);

  const fieldErrors: Record<string, string> = {};

  if (!clientId) fieldErrors.clientId = "Choose a client.";

  if (!title) fieldErrors.title = "Title is required.";
  else if (title.length > MAX_TITLE) {
    fieldErrors.title = `Title must be ${MAX_TITLE} characters or fewer.`;
  }

  if (description.length > MAX_DESCRIPTION) {
    fieldErrors.description = `Description must be ${MAX_DESCRIPTION} characters or fewer.`;
  }

  if (!currencyRaw) fieldErrors.currency = "Choose a currency.";
  else if (!currency) fieldErrors.currency = "Unsupported currency.";

  if (contractRequired === null) {
    fieldErrors.contractRequired = "Say whether this deal needs a contract.";
  }

  if (!currency || contractRequired === null || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    value: {
      clientId,
      title,
      description: description || null,
      currency,
      contractRequired,
    },
  };
}

export async function listDeals(workspaceId: string): Promise<DealSummary[]> {
  return db
    .select({
      id: deals.id,
      title: deals.title,
      currency: deals.currency,
      status: deals.status,
      closedAt: deals.closedAt,
      contractRequired: deals.contractRequired,
      createdAt: deals.createdAt,
      clientId: clients.id,
      clientName: clients.name,
    })
    .from(deals)
    .innerJoin(clients, eq(clients.id, deals.clientId))
    .where(eq(deals.workspaceId, workspaceId))
    .orderBy(desc(deals.createdAt));
}

/** Returns null for a deal in another workspace — indistinguishable from one that does not exist. */
export async function getDeal(workspaceId: string, dealId: string): Promise<DealDetail | null> {
  const row = (
    await db
      .select({
        id: deals.id,
        workspaceId: deals.workspaceId,
        clientId: deals.clientId,
        title: deals.title,
        description: deals.description,
        currency: deals.currency,
        status: deals.status,
        pipelineStartedAt: deals.pipelineStartedAt,
        closedAt: deals.closedAt,
        lossReason: deals.lossReason,
        lossNote: deals.lossNote,
        contractRequired: deals.contractRequired,
        createdAt: deals.createdAt,
        clientName: clients.name,
        clientCompany: clients.company,
        clientContactEmail: clients.contactEmail,
      })
      .from(deals)
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .where(and(eq(deals.workspaceId, workspaceId), eq(deals.id, dealId)))
      .limit(1)
  ).at(0);

  return row ?? null;
}

export async function createDeal(
  workspaceId: string,
  input: DealInput,
): Promise<{ ok: true; deal: Deal } | { ok: false; reason: "unknown-client" }> {
  // The client id came from a form. Re-derive its ownership from the database rather than
  // trusting that the submitter was offered this client.
  const client = await getClient(workspaceId, input.clientId);
  if (!client) return { ok: false, reason: "unknown-client" };

  const deal: Deal = {
    id: randomUUID(),
    workspaceId,
    clientId: client.id,
    title: input.title,
    description: input.description,
    currency: input.currency,
    status: INITIAL_DEAL_STATUS,
    // Written at the first successful quote send, and never moved afterwards.
    pipelineStartedAt: null,
    // Written only when the deal closes, and never again.
    closedAt: null,
    lossReason: null,
    lossNote: null,
    // The freelancer's decision, recorded once at creation. Quote acceptance reads it back from
    // the stored row rather than from anything a client sends.
    contractRequired: input.contractRequired,
    createdAt: new Date(),
  };

  await db.insert(deals).values(deal);
  return { ok: true, deal };
}

export type DealLossInput = {
  reason: LossReason | null;
  note: string | null;
};

/**
 * Validates a loss submission.
 *
 * Both fields are optional: PRODUCT.md leaves the reason useful but not required, and a freelancer
 * who does not know why should not be pushed into guessing — a wrong reason is worse than none.
 * An unrecognised reason is a field error rather than something stored, so the set stays closed
 * and losses stay comparable.
 */
export function parseDealLossInput(formData: FormData): Parsed<DealLossInput> {
  const reasonRaw = readField(formData, "reason");
  const note = readField(formData, "note");

  const fieldErrors: Record<string, string> = {};

  if (reasonRaw && !isLossReason(reasonRaw)) {
    fieldErrors.reason = "Choose one of the listed reasons.";
  }

  if (note.length > MAX_LOSS_NOTE) {
    fieldErrors.note = `Please keep this under ${MAX_LOSS_NOTE} characters.`;
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return {
    ok: true,
    value: {
      reason: isLossReason(reasonRaw) ? reasonRaw : null,
      note: note || null,
    },
  };
}

/**
 * Marks an open deal lost.
 *
 * The freelancer's own decision, and the only way `lost` is ever produced: PRODUCT.md §20 leaves
 * client actions deliberately unable to close a deal unsuccessfully, so a rejected quote still
 * changes nothing here.
 *
 * `closedAt` is written with the status, in one statement, exactly as the winning transitions do —
 * so "when did this end" is a fact the deal records rather than something reconstructed later.
 *
 * The status guard is in the `where` clause as well as the read above, so two submissions racing
 * produce one closure: the loser updates nothing and is told the deal is no longer open.
 *
 * Nothing else is touched. The quote and its versions, the contract, every client decision, share,
 * signature, returned document, and notification stay exactly as they are — losing a deal is a
 * statement about the opportunity, not a rewrite of what happened.
 */
export async function markDealLost(
  workspaceId: string,
  dealId: string,
  input: DealLossInput,
  now: Date = new Date(),
): Promise<{ ok: true } | { ok: false; reason: "unknown-deal" | "not-open" }> {
  const deal = await getDeal(workspaceId, dealId);
  if (!deal) return { ok: false, reason: "unknown-deal" };
  if (!acceptsLoss(deal.status)) return { ok: false, reason: "not-open" };

  const updated = await db
    .update(deals)
    .set({
      status: "lost",
      closedAt: now,
      lossReason: input.reason,
      lossNote: input.note,
    })
    .where(
      and(
        eq(deals.workspaceId, workspaceId),
        eq(deals.id, dealId),
        eq(deals.status, "open"),
      ),
    )
    .returning({ id: deals.id });

  return updated.length > 0 ? { ok: true } : { ok: false, reason: "not-open" };
}
