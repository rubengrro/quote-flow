import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { QuoteTotalsCard, describeAdjustment } from "@/components/quote-totals-card";
import { brandStyle } from "@/lib/branding";
import { getQuoteShareState, getSharedQuote, quoteUnlockCookieName } from "@/lib/data/quote-shares";
import { formatMoney, formatQuantity } from "@/lib/money";
import { QUOTE_STATUSES, type QuoteStatus } from "@/lib/quote-status";
import { formatDate, formatDateTime } from "@/lib/timezone";

import { readUnlockProof } from "../../share-unlock";
import { QuoteDecisionForms } from "./decision-forms";
import { QuoteUnlockForm } from "./unlock-form";

/** A shared quote is private commercial correspondence, not a page to be indexed. */
export const metadata: Metadata = {
  title: "Quote",
  robots: { index: false, follow: false },
};

const CARD = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";

/**
 * The only client-facing page in the product.
 *
 * The token in the URL is input, not authority: `getSharedQuote` is what decides whether it
 * opens anything, and it returns one quote version's presentation or nothing at all. Every
 * failure — unknown token, revoked link, a version that is not sent — arrives here as null and
 * is answered with 404, so this page cannot confirm that a quote exists.
 *
 * An expired quote is deliberately still rendered. PRODUCT.md §7 separates commercial expiry
 * from access revocation: the client keeps their copy, clearly marked as no longer active.
 */
export default async function SharedQuotePage(props: PageProps<"/q/[token]">) {
  const { token } = await props.params;

  // The proof this browser holds for *this* link, if any. An unprotected link needs none.
  const unlock = await readUnlockProof(await quoteUnlockCookieName(token));

  const state = await getQuoteShareState(token, unlock);
  if (state === "not-found") notFound();
  if (state === "locked") return <QuoteUnlockForm token={token} />;

  const quote = await getSharedQuote(token, new Date(), unlock);
  if (!quote) notFound();

  const money = (minor: number) => formatMoney(minor, quote.currency);
  // Read back in the timezone the sender wrote them in, so a validity date means the day it said.
  const showDate = (value: Date) => formatDate(value, quote.timezone);

  // The branding comes from this version's own snapshot, so a client always sees the document as
  // it was presented. Every value passed through `lib/branding.ts` first — a colour that reaches
  // here can only be a hex triplet, and the font stack is one of ours.
  return (
    <div style={brandStyle(quote.brand)} className="[font-family:var(--brand-font)]">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          {quote.brand.logoUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element -- served from the share's own
               route, not an optimizable asset */
            <img
              src={quote.brand.logoUrl}
              alt={`${quote.brand.name} logo`}
              className="mb-3 h-12 w-auto max-w-48 object-contain"
            />
          ) : null}
          <p
            className="text-sm font-semibold"
            style={{ color: "var(--brand-primary)" }}
          >
            {quote.brand.name}
          </p>
          <h1 className="mt-2 text-xl font-semibold" style={{ color: "var(--brand-primary)" }}>
            {quote.title}
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            Prepared for {quote.clientName}
            {quote.clientCompany ? ` · ${quote.clientCompany}` : ""}
          </p>
        </div>

        <div className="text-right">
          <span
            className="inline-block rounded-full px-3 py-1 text-xs font-medium"
            style={{
              backgroundColor: "var(--brand-accent)",
              color: "var(--brand-on-accent)",
            }}
          >
            {QUOTE_STATUSES[quote.status].label}
          </span>
          <p className="mt-2 text-xs text-zinc-500">
            Version {quote.versionNumber} · {quote.currency}
            {quote.sentAt ? ` · ${showDate(quote.sentAt)}` : ""}
          </p>
        </div>
      </header>

      {quote.expired ? (
        <p
          role="status"
          className="mb-6 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          This quote was valid until {quote.validUntil ? showDate(quote.validUntil) : ""}{" "}
          and is no longer an active proposal. It is shown here for your records — please contact{" "}
          {quote.freelancerName} for an up-to-date quote.
        </p>
      ) : quote.validUntil ? (
        <p className="mb-6 text-sm text-zinc-500">
          Valid until {showDate(quote.validUntil)}.
        </p>
      ) : null}

      {quote.summary || quote.timeline ? (
        <section className={`${CARD} mb-6 p-4`}>
          {quote.summary ? (
            <>
              <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Scope</h2>
              <p className="mt-2 mb-4 text-sm leading-relaxed whitespace-pre-wrap text-zinc-800 dark:text-zinc-200">
                {quote.summary}
              </p>
            </>
          ) : null}

          {quote.timeline ? (
            <>
              <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Timeline</h2>
              <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap text-zinc-800 dark:text-zinc-200">
                {quote.timeline}
              </p>
            </>
          ) : null}
        </section>
      ) : null}

      <section className={`${CARD} mb-6 overflow-hidden`}>
        <div className="px-4 py-2">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Line items</h2>
        </div>

        {/* Row ids are deliberately not exposed to the client, and this list never reorders. */}
        {quote.lines.map((line, index) => (
          <div
            key={index}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-zinc-200 px-4 py-3 text-sm dark:border-zinc-800"
          >
            <span className="text-zinc-900 dark:text-zinc-100">
              {line.name}
              {line.description ? (
                <span className="mt-0.5 block text-xs font-normal text-zinc-500">
                  {line.description}
                </span>
              ) : null}
            </span>
            <span className="text-xs text-zinc-500">
              {formatQuantity(line.quantityThousandths)}
              {line.unit ? ` ${line.unit}` : ""} × {money(line.unitPriceMinor)}
            </span>
            <span className="ml-auto text-zinc-900 tabular-nums dark:text-zinc-100">
              {money(line.lineTotalMinor)}
            </span>
          </div>
        ))}
      </section>

      {quote.charges.length > 0 ? (
        <section className={`${CARD} mb-6 overflow-hidden`}>
          <div className="px-4 py-2">
            <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
              Taxes and fees
            </h2>
          </div>
          {quote.charges.map((charge, index) => (
            <div
              key={index}
              className="flex items-center gap-3 border-t border-zinc-200 px-4 py-2.5 text-sm dark:border-zinc-800"
            >
              <span className="text-zinc-900 dark:text-zinc-100">{charge.label}</span>
              <span className="text-xs text-zinc-500">
                {describeAdjustment(charge, quote.currency)}
              </span>
              <span className="ml-auto text-zinc-900 tabular-nums dark:text-zinc-100">
                {money(charge.amountMinor)}
              </span>
            </div>
          ))}
        </section>
      ) : null}

      {quote.terms ? (
        <section className={`${CARD} mb-6 p-4`}>
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Terms</h2>
          <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap text-zinc-800 dark:text-zinc-200">
            {quote.terms}
          </p>
        </section>
      ) : null}

      <QuoteTotalsCard
        currency={quote.currency}
        discount={quote.discount}
        charges={quote.charges}
        totals={quote.totals}
      />

      <p className="mt-6">
        <a
          href={`/q/${token}/pdf`}
          className="inline-flex items-center rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Download PDF
        </a>
      </p>

      <div className="mt-6">
        {quote.decidable ? (
          <QuoteDecisionForms
            token={token}
            summary={`You are responding to version ${quote.versionNumber} of “${quote.title}” from ${quote.freelancerName}, totalling ${money(quote.totals.totalMinor)}.`}
          />
        ) : (
          <p
            role="status"
            className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
          >
            {closingNote(quote.status, quote.freelancerName, quote.superseded)}
          </p>
        )}
      </div>

      {quote.decisions.length > 0 ? (
        <section className="mt-6">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Your responses
          </h2>
          <ul className="mt-2 space-y-2">
            {quote.decisions.map((entry, index) => (
              <li key={index} className="text-sm text-zinc-600 dark:text-zinc-400">
                <span className="text-zinc-900 dark:text-zinc-100">
                  {QUOTE_STATUSES[entry.decision].label}
                </span>{" "}
                · {formatDateTime(entry.createdAt, quote.timezone)}
                {entry.message ? (
                  <p className="mt-1 whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">
                    “{entry.message}”
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="mt-6 text-xs text-zinc-500">
        Questions about this quote? Reply to {quote.freelancerName} directly.
      </p>
    </div>
  );
}

/**
 * Why no decision can be taken, in the client's terms. A superseded version says only that an
 * update is coming — the replacement is a draft the client has not been sent.
 */
function closingNote(status: QuoteStatus, freelancerName: string, superseded: boolean): string {
  if (status === "accepted") return `You accepted this quote. ${freelancerName} will be in touch.`;
  if (status === "rejected") return `You declined this quote.`;
  if (superseded) {
    return `${freelancerName} is preparing an updated version of this quote, so this one is no longer open for a decision. It stays here for your records.`;
  }
  return `This quote is no longer an active proposal. Contact ${freelancerName} for an up-to-date one.`;
}
