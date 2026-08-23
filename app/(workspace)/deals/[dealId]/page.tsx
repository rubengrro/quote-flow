import Link from "next/link";
import { notFound } from "next/navigation";

import {
  CONTRACT_STATUSES,
  acceptsContractRevision,
  acceptsSignature,
  canStartContract,
  isEditableContractStatus,
  type ContractStatus,
} from "@/lib/contract-status";
import { CURRENCIES } from "@/lib/currency";
import { getContractForDeal } from "@/lib/data/contracts";
import { getDeal } from "@/lib/data/deals";
import { getQuoteForDeal } from "@/lib/data/quotes";
import { requireWorkspace } from "@/lib/data/workspace";
import { DEAL_STATUSES, LOSS_REASONS } from "@/lib/deal-status";
import { formatMoney } from "@/lib/money";
import {
  QUOTE_STATUSES,
  acceptsClientDecision,
  acceptsRevision,
  isEditableStatus,
  presentedStatus,
  type QuoteStatus,
} from "@/lib/quote-status";
import { formatDate } from "@/lib/timezone";

import { CreateContractForm } from "./contract/contract-forms";
import { LoseDealForm } from "./lose-deal-form";
import { createQuoteAction } from "./quote/actions";

export default async function DealPage(props: PageProps<"/deals/[dealId]">) {
  const { dealId } = await props.params;
  const workspace = await requireWorkspace();

  // A deal in another workspace is not found, not forbidden: the response must not confirm
  // that the id exists.
  const deal = await getDeal(workspace.id, dealId);
  if (!deal) notFound();

  const quote = await getQuoteForDeal(workspace.id, dealId);

  // Only a deal that requires a contract has one at all. Whether it may *start* one is the
  // lifecycle rule, read from the stored deal and the stored quote — never from this page.
  const contract = deal.contractRequired ? await getContractForDeal(workspace.id, dealId) : null;
  // Presented status, so an expired proposal reads as expired here exactly as it does on the
  // quote page and to the client. Derived, never stored.
  const quoteStatus = quote
    ? presentedStatus(quote.version.status, quote.version.validUntil, new Date())
    : null;

  const contractStartable =
    !contract &&
    canStartContract({
      contractRequired: deal.contractRequired,
      status: deal.status,
      currentQuoteStatus: quote?.version.status ?? null,
    });

  return (
    <>
      <Link href="/deals" className="text-sm text-zinc-500 hover:text-zinc-900">
        ← Deals
      </Link>

      <div className="mt-4 mb-6 flex items-start justify-between gap-6">
        <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">{deal.title}</h1>
        <span className="shrink-0 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
          {DEAL_STATUSES[deal.status].label}
        </span>
      </div>

      <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-zinc-200 bg-zinc-200 sm:grid-cols-2 lg:grid-cols-4 dark:border-zinc-800 dark:bg-zinc-800">
        <Detail label="Client">
          {deal.clientName}
          {deal.clientCompany ? (
            <span className="block text-xs font-normal text-zinc-500">{deal.clientCompany}</span>
          ) : null}
          {deal.clientContactEmail ? (
            <a
              href={`mailto:${deal.clientContactEmail}`}
              className="block text-xs font-normal break-all text-zinc-500 underline"
            >
              {deal.clientContactEmail}
            </a>
          ) : null}
        </Detail>
        <Detail label="Currency">
          {deal.currency}
          <span className="block text-xs font-normal text-zinc-500">
            {CURRENCIES[deal.currency].label}
          </span>
        </Detail>
        <Detail label="Contract">
          {deal.contractRequired ? "Required" : "Not required"}
          <span className="block text-xs font-normal text-zinc-500">
            {deal.contractRequired
              ? "Accepting the quote does not win this deal on its own."
              : "Accepting the quote wins this deal."}
          </span>
        </Detail>
        <Detail label="Created">{formatDate(deal.createdAt, workspace.timezone)}</Detail>
      </dl>

      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Quote</h2>

        {quote && quoteStatus ? (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                {QUOTE_STATUSES[quoteStatus].label}
              </span>
              <span className="text-sm text-zinc-500">
                Version {quote.version.versionNumber} · {quote.items.length} item
                {quote.items.length === 1 ? "" : "s"}
              </span>
              <span className="ml-auto text-sm font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
                {formatMoney(quote.totals.totalMinor, quote.version.currency)}
              </span>
              <Link
                href={`/deals/${dealId}/quote`}
                className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Open quote
              </Link>
            </div>
            {deal.status === "open" ? (
              <p className="mt-2 text-sm text-zinc-500">
                {quoteNextStep(quoteStatus, deal.contractRequired, contract !== null)}
              </p>
            ) : null}
          </>
        ) : (
          <form
            action={createQuoteAction}
            className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2"
          >
            <input type="hidden" name="dealId" value={dealId} />
            <p className="text-sm text-zinc-500">
              No quote yet. It will be prepared in {deal.currency}.
            </p>
            <button
              type="submit"
              className="ml-auto rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
            >
              Create quote
            </button>
          </form>
        )}
      </section>

      {deal.contractRequired ? (
        <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Contract</h2>

          {contract ? (
            <>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                  {CONTRACT_STATUSES[contract.version.status].label}
                </span>
                <span className="text-sm text-zinc-500">
                  Version {contract.version.versionNumber}, formalizing quote version{" "}
                  {contract.quote.versionNumber}
                </span>
                <Link
                  href={`/deals/${dealId}/contract`}
                  className="ml-auto shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Open contract
                </Link>
              </div>
              {deal.status === "open" ? (
                <p className="mt-2 text-sm text-zinc-500">
                  {contractNextStep(contract.version.status)}
                </p>
              ) : null}
            </>
          ) : contractStartable ? (
            <>
              <p className="mt-3 text-sm text-zinc-500">
                The client accepted the quote. Prepare the agreement that formalizes it.
              </p>
              <CreateContractForm dealId={dealId} />
            </>
          ) : (
            <p className="mt-3 text-sm text-zinc-500">
              {deal.status !== "open"
                ? "This deal is closed."
                : "A contract follows an accepted quote. Once the client accepts, you can prepare it here."}
            </p>
          )}
        </section>
      ) : null}

      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Outcome</h2>

        {deal.status === "open" ? (
          <>
            <p className="mt-3 text-sm text-zinc-500">
              Still open. Winning happens on its own — accepting the quote, or completing the
              contract when one is required. Closing it unsuccessfully is your call.
            </p>
            <LoseDealForm dealId={dealId} />
          </>
        ) : (
          <div className="mt-3 space-y-1 text-sm">
            <p className="text-zinc-900 dark:text-zinc-100">
              {DEAL_STATUSES[deal.status].label}
              {deal.closedAt ? (
                <span className="text-zinc-500"> · {formatDate(deal.closedAt, workspace.timezone)}</span>
              ) : null}
            </p>
            {deal.lossReason ? (
              <p className="text-zinc-500">Reason: {LOSS_REASONS[deal.lossReason].label}</p>
            ) : null}
            {deal.lossNote ? (
              <p className="whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
                {deal.lossNote}
              </p>
            ) : null}
          </div>
        )}
      </section>

      {deal.description ? (
        <div className="mt-6 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Description
          </h2>
          <p className="mt-2 text-sm whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
            {deal.description}
          </p>
        </div>
      ) : null}
    </>
  );
}

/**
 * What to do next with the quote, in one sentence.
 *
 * Every branch is decided by the canonical lifecycle predicates in `lib/quote-status.ts` together
 * with the deal's own stored `contractRequired`. This page states the consequence; it does not
 * decide it, and holds no second opinion about what a status permits.
 */
function quoteNextStep(
  status: QuoteStatus,
  contractRequired: boolean,
  hasContract: boolean,
): string {
  if (isEditableStatus(status)) return "Still a draft — finish it and send it to the client.";

  if (status === "changes_requested") {
    return "The client asked for changes. Answer them with a new version.";
  }

  if (acceptsClientDecision(status)) {
    return "With the client. Share the link if you have not already, then wait for their decision.";
  }

  if (status === "accepted") {
    if (!contractRequired) return "Accepted, and that won the deal.";
    return hasContract
      ? "Accepted. The contract that formalizes it is below."
      : "Accepted. Prepare the contract that formalizes it.";
  }

  if (status === "rejected") {
    return "Declined. You can revise the quote, or close this deal as lost.";
  }

  // What is left is an expired proposal, which the lifecycle still allows a revision from.
  return acceptsRevision(status)
    ? "Expired. Re-issuing it is a new version, which is how a sent quote's validity changes."
    : "No action available on this quote.";
}

/** The same, read from `lib/contract-status.ts` rather than restated here. */
function contractNextStep(status: ContractStatus): string {
  if (isEditableContractStatus(status)) {
    return "Still a draft — write it and send it to the client.";
  }
  if (acceptsContractRevision(status)) {
    return "The client asked for changes. Answer them with a new version.";
  }
  if (acceptsSignature(status)) {
    return "With the client. They can sign it here, or return a signed copy for you to confirm.";
  }
  return "Signed, and that won the deal.";
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-white p-4 dark:bg-zinc-900">
      <dt className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{label}</dt>
      <dd className="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  );
}
