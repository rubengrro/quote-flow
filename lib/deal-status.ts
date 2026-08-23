/**
 * SOT: deal status, deal lifecycle, open, won, lost, pipeline status, loss reason
 *
 * WHAT:
 * The canonical set of deal statuses and their display labels, the reasons a deal may be lost, and
 * the rules for transitioning into either outcome.
 *
 * WHY:
 * PRODUCT.md establishes the deal lifecycle as open, ultimately won or lost, and makes the
 * deal the unit of pipeline reporting. Keeping the values here means the stored column type,
 * the validation, and the labels all derive from one definition instead of parallel unions.
 *
 * WHERE:
 * `lib/db/schema.ts` types the `deals.status` column from it; `lib/data/quote-shares.ts` reads
 * `dealStatusOnQuoteAcceptance` when a client accepts a quote and `lib/data/contract-shares.ts`
 * reads `dealStatusOnContractSigned` when one signs a contract; deal views render labels from it.
 *
 * `won` is produced two ways, one per branch of the contract requirement: quote acceptance on a
 * deal that needs no contract, and contract signing on a deal that does.
 *
 * `lost` is produced one way only: the freelancer says so. PRODUCT.md §20 asked whether client
 * actions should close a deal unsuccessfully and left it open; a rejected quote therefore still
 * does not close anything, because a client declining one proposal is not the same as the
 * opportunity being over. Someone has to decide that, and only the freelancer can.
 */

export const DEAL_STATUSES = {
  open: { label: "Open" },
  won: { label: "Won" },
  lost: { label: "Lost" },
} as const;

export type DealStatus = keyof typeof DEAL_STATUSES;

/** The status every deal starts in. */
export const INITIAL_DEAL_STATUS: DealStatus = "open";

/**
 * The deal's status after its quote is accepted, or null when acceptance changes nothing.
 *
 * This is the whole of PRODUCT.md §21's two decisions about winning a deal:
 *
 *   - "A Deal without a required Contract may become Won when its Quote is accepted";
 *   - "A Deal requiring a Contract becomes Won after successful contract completion" — which is
 *     not acceptance, so a contract-requiring deal stays open and waits for that flow.
 *
 * It takes the deal's own recorded decision and nothing else. A client cannot supply, imply, or
 * influence `contractRequired`: the caller reads it from the stored deal behind the accepted
 * version. Null rather than `"open"` because the answer is "do not write a status", which is not
 * the same as writing the one it already has over a deal that may since have been closed.
 */
export function dealStatusOnQuoteAcceptance(contractRequired: boolean): DealStatus | null {
  return contractRequired ? null : "won";
}

/**
 * The deal's status once its contract has been signed.
 *
 * The other half of PRODUCT.md §21: "A Deal requiring a Contract becomes Won after successful
 * contract completion." A contract only exists on a deal that requires one — `canStartContract`
 * in lib/contract-status.ts is what guarantees that — so reaching a signature *is* completion,
 * and there is no second condition to weigh here.
 *
 * Unconditional, and therefore not a mirror of `dealStatusOnQuoteAcceptance`: that function has a
 * decision to make, this one records one already made. It exists so that both ways of winning a
 * deal are stated in this file rather than one of them living in a query.
 */
export function dealStatusOnContractSigned(): DealStatus {
  return "won";
}

/**
 * Whether the commercial process is still running, and so whether a client may still act on it.
 *
 * A closed deal is finished: PRODUCT.md §12 has nothing following won or lost, so accepting a
 * quote, signing a contract, or returning a document on a deal that has already ended would create
 * an outcome the deal cannot hold.
 *
 * This is *only* about acting. Document access is a separate question with its own answer — a
 * share stays readable under its own revocation and expiry rules, and losing a deal deliberately
 * revokes nothing. The two are composed at each client boundary rather than merged: the document
 * says whether *it* can be acted on, and this says whether the opportunity is still live.
 */
export function acceptsClientAction(status: DealStatus): boolean {
  return status === "open";
}

/**
 * Why a deal was lost.
 *
 * A small closed set, because the point of recording a reason is to be able to compare across
 * deals later — free text cannot be counted. It lives here rather than in its own module because
 * it is one facet of the same canonical concept: how a deal ended.
 *
 * Every reason is optional on the deal itself: a freelancer who does not know why should not be
 * made to guess, and a wrong reason is worse than none.
 */
export const LOSS_REASONS = {
  price: { label: "Price" },
  timing: { label: "Timing" },
  other_provider: { label: "Chose another provider" },
  no_response: { label: "No response" },
  no_longer_needed: { label: "No longer needed" },
  other: { label: "Other" },
} as const;

export type LossReason = keyof typeof LOSS_REASONS;

export const LOSS_REASON_CODES = Object.keys(LOSS_REASONS) as LossReason[];

export function isLossReason(value: unknown): value is LossReason {
  return typeof value === "string" && value in LOSS_REASONS;
}

/**
 * Whether a deal may still be marked lost.
 *
 * Only an open one. A won deal has an outcome that a client acted to produce, and re-closing an
 * already-lost deal would move a `closedAt` that is meant to record when it actually ended.
 */
export function acceptsLoss(status: DealStatus): boolean {
  return status === "open";
}
