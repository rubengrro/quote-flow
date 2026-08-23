/**
 * SOT: contract status, contract lifecycle, contract draft, contract eligibility, when a contract
 * may exist, formalize accepted quote
 *
 * WHAT:
 * The canonical set of contract statuses and their display labels, when a contract version may
 * still be edited, signed, sent back for changes, or revised into the next one, and the one rule
 * that decides whether a deal may start a contract at all.
 *
 * WHY:
 * PRODUCT.md §12 fixes the contract lifecycle, and §11 makes a contract something that *follows*
 * an accepted quote on a deal that requires one. Those are two different kinds of rule and both
 * are canonical, so they live here rather than being re-decided in a route, a form, or a query:
 *
 *   - a status describes one *version* — the unit that is drafted, sent, and thereafter kept as
 *     history — exactly as it does for a quote version;
 *   - eligibility spans three stored facts (the deal's contract requirement, its status, and the
 *     quote's status) and no fewer. Expressing it as one function is what stops a caller from
 *     checking two of the three.
 *
 * This is deliberately *not* shared code with `lib/quote-status.ts`. The two lifecycles agree
 * today by coincidence of vocabulary, not by rule: a quote ends at accepted or rejected, while a
 * contract ends at signed and has a manual-return path a quote has nothing like. Merging them
 * into one "document status" abstraction would make a later divergence a refactor of both.
 *
 * WHERE:
 * `lib/db/schema.ts` types `contractVersions.status`; `lib/data/contracts.ts` decides from
 * `canStartContract` whether a deal may create one and from `isEditableContractStatus` whether a
 * version may still be written to; the contract view renders the labels.
 *
 * Every status except `viewed` is produced. `viewed` is not: PRODUCT.md §12 has it, but opening a
 * contract is an activity concern in this iteration, not a lifecycle transition, so nothing writes
 * it. It is accepted wherever `sent` is, because it describes the same live document.
 *
 * Not enumerated: the manual-return path (§12's downloaded → uploaded → confirmed → completed).
 * Whether those are statuses of a version or events beside one is not settled by PRODUCT.md, and
 * guessing here would be inventing product.
 */
import type { DealStatus } from "./deal-status";
import type { QuoteStatus } from "./quote-status";

export const CONTRACT_STATUSES = {
  draft: { label: "Draft" },
  sent: { label: "Sent" },
  viewed: { label: "Viewed" },
  changes_requested: { label: "Changes requested" },
  signed: { label: "Signed" },
} as const;

export type ContractStatus = keyof typeof CONTRACT_STATUSES;

/** Every contract version starts here, and only here is it safe to mutate in place. */
export const INITIAL_CONTRACT_STATUS: ContractStatus = "draft";

/**
 * A draft has been shown to nobody, so editing it in place loses nothing. Every other status
 * means the client has been given that version, which PRODUCT.md §11 requires stay unaltered —
 * and permanently so once signed. Changing those creates a new version — see
 * `acceptsContractRevision` — rather than loosening this.
 */
export function isEditableContractStatus(status: ContractStatus): boolean {
  return status === "draft";
}

/**
 * Whether a version may still be signed — in the product, or by returning a signed copy of it.
 * Takes the version's stored status, so the lifecycle decides rather than the caller:
 *
 *   - a draft has been shown to nobody, so there is nothing to sign;
 *   - a signed version has its outcome; PRODUCT.md §11 makes a signed version permanent, and a
 *     second signature would be a second agreement to the same document;
 *   - `changes_requested` *is* signable. A client who asked for a change may decide the contract
 *     was acceptable after all, and asking did not take the document away from them. The
 *     freelancer's answer to that request is a new version, and creating one makes this version
 *     non-current — which is the separate check that then closes this door.
 *
 * `viewed` is included because it is the same live document as `sent`; nothing produces it yet.
 * Whether the version is still the *current* one is decided where the history is known. Contracts
 * do not expire in this version, so no clock is involved.
 */
export function acceptsSignature(status: ContractStatus): boolean {
  return status === "sent" || status === "viewed" || status === "changes_requested";
}

/**
 * Whether the client may still ask for changes to a version. Takes the version's stored status:
 *
 *   - a draft has been shown to nobody;
 *   - a signed version is terminal — PRODUCT.md §11 makes it permanent, and there is nothing to
 *     renegotiate about a document already agreed to;
 *   - a version that already carries a change request is not asked again through this path: the
 *     freelancer owes a revision, and until one exists the request stands.
 *
 * Whether the version is still the *current* one is a separate check, made where the history is
 * known — an old link keeps showing what its holder was sent but can no longer act on it.
 */
export function acceptsChangeRequest(status: ContractStatus): boolean {
  return status === "sent" || status === "viewed";
}

/**
 * Whether a version may be revised into the next one.
 *
 * PRODUCT.md §12 gives a contract exactly one revision path: the client asks for changes, and the
 * freelancer answers with a new version. Deliberately narrower than a quote's — a quote may be
 * revised from any live or expired state (`lib/quote-status.ts`) — because the two lifecycles are
 * not the same and are not kept in step. In particular a `signed` version is terminal: ordinary
 * revision can never supersede an agreement that was already made.
 */
export function acceptsContractRevision(status: ContractStatus): boolean {
  return status === "changes_requested";
}

/**
 * Whether a deal may start its contract, from the three stored facts that decide it.
 *
 * PRODUCT.md §11 and §21 together: a contract belongs to a deal, follows an accepted quote, and
 * exists only where the deal requires one. The deal must also still be open — a deal that was
 * already won or lost has finished, and a contract formalizes something still in progress.
 *
 * Taking the facts as arguments rather than reading them means the caller must have loaded each
 * one from the database, scoped to the workspace. Nothing submitted can stand in for them.
 */
export function canStartContract(deal: {
  contractRequired: boolean;
  status: DealStatus;
  currentQuoteStatus: QuoteStatus | null;
}): boolean {
  return (
    deal.contractRequired && deal.status === "open" && deal.currentQuoteStatus === "accepted"
  );
}
