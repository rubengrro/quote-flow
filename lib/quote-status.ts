/**
 * SOT: quote status, quote lifecycle, draft, sent, viewed, accepted, rejected, expired, validity,
 * quote expiration, client decision, accept, reject, request changes
 *
 * WHAT:
 * The canonical set of quote statuses and their display labels, which decisions a client may
 * take, and when one is still allowed. A status describes one *version* of a quote — the unit
 * that is drafted, sent, decided on, and never rewritten — not the quote process.
 *
 * WHY:
 * PRODUCT.md §12 fixes this lifecycle. Defining it once means the stored column type, the
 * mutability rule, the labels, and the rule that governs a client's decision all derive from one
 * place. The client-facing boundary and the workspace read the same functions, so neither can
 * hold an opinion about the lifecycle the other does not share.
 *
 * WHERE:
 * `lib/db/schema.ts` types `quoteVersions.status` and `quote_decisions.decision`;
 * `lib/data/quotes.ts` decides from it whether a version may still be edited;
 * `lib/data/quote-shares.ts` decides from it whether a client decision is still allowed; both
 * quote views render the labels.
 *
 * `viewed` is not produced yet — tracking a client opening a quote is not implemented. The rest
 * of the lifecycle is reachable.
 */

export const QUOTE_STATUSES = {
  draft: { label: "Draft" },
  sent: { label: "Sent" },
  viewed: { label: "Viewed" },
  changes_requested: { label: "Changes requested" },
  accepted: { label: "Accepted" },
  rejected: { label: "Rejected" },
  expired: { label: "Expired" },
} as const;

export type QuoteStatus = keyof typeof QUOTE_STATUSES;

/** Every quote version starts here, and only here is it safe to mutate in place. */
export const INITIAL_QUOTE_STATUS: QuoteStatus = "draft";

/**
 * A draft version has never been shown to a client, so editing it in place loses nothing. Every
 * other status means the client has been given that version, which PRODUCT.md requires stay
 * unaltered: changing those creates a new version instead — see `acceptsRevision`.
 */
export function isEditableStatus(status: QuoteStatus): boolean {
  return status === "draft";
}

/**
 * What a client may do with an active proposal. Each decision *is* the status the version then
 * carries, so the two cannot drift: `satisfies` fails to compile if one of these ever stops
 * being a real status.
 */
export const CLIENT_DECISIONS = [
  "accepted",
  "rejected",
  "changes_requested",
] as const satisfies readonly QuoteStatus[];

export type ClientDecision = (typeof CLIENT_DECISIONS)[number];

/** Statuses that record a final outcome. A validity date no longer describes those. */
const OUTCOME_STATUSES: ReadonlySet<QuoteStatus> = new Set(["accepted", "rejected"]);

/** A decided quote is finished: PRODUCT.md §11 has nothing following acceptance or rejection. */
export function isOutcomeStatus(status: QuoteStatus): boolean {
  return OUTCOME_STATUSES.has(status);
}

/**
 * Whether a validity period has passed. Expiry is a fact about the stored date and the current
 * time, never a column: writing an "expired" status onto a sent version would be modifying
 * history, and would need a clock to run against every quote in the database.
 */
export function isExpiredAt(validUntil: Date | null, now: Date): boolean {
  return validUntil !== null && validUntil.getTime() < now.getTime();
}

/**
 * The status to present for a version, which is its stored status unless its validity has run
 * out. PRODUCT.md §11 keeps an expired quote viewable while it stops being an active proposal,
 * so this is a display and permission input — not something written back.
 */
export function presentedStatus(
  status: QuoteStatus,
  validUntil: Date | null,
  now: Date,
): QuoteStatus {
  if (status === "draft" || isOutcomeStatus(status)) return status;
  return isExpiredAt(validUntil, now) ? "expired" : status;
}

/**
 * Whether a version is still an active proposal a client may decide on. Takes the *presented*
 * status, so the three refusals PRODUCT.md requires fall out of one rule:
 *
 *   - a draft was never sent, so there is nothing to decide;
 *   - an expired quote stays viewable but can no longer be accepted or negotiated (§11);
 *   - an accepted or rejected version has its outcome and does not take a second one.
 *
 * A version whose client asked for changes is still active: the freelancer owes a revision, and
 * until one exists the client may still accept, reject, or say more.
 */
export function acceptsClientDecision(presented: QuoteStatus): boolean {
  return presented === "sent" || presented === "viewed" || presented === "changes_requested";
}

/**
 * Whether a version may be revised into the next one. Takes the *presented* status, so the
 * lifecycle in PRODUCT.md §12 decides this rather than the caller:
 *
 *   - `sent` and `viewed` — the freelancer may improve a live proposal without waiting to be
 *     asked; the version the client holds stays exactly as it was;
 *   - `changes_requested` — the client asked, and a revision is the answer;
 *   - `expired` — §11 requires a new version to change the validity of a sent quote, which is
 *     the only way an expired proposal can be put back in front of the client.
 *
 * Refused for `draft` (still editable in place — a second draft would fork nothing but confusion)
 * and for `accepted` / `rejected`, which are outcomes: §11 has nothing following either. Whether
 * the version is still the *current* one is a separate check, made where the history is known.
 */
export function acceptsRevision(presented: QuoteStatus): boolean {
  return (
    presented === "sent" ||
    presented === "viewed" ||
    presented === "changes_requested" ||
    presented === "expired"
  );
}
