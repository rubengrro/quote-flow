import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { CopyField } from "@/components/copy-field";
import { DANGER_BUTTON } from "@/components/form";
import {
  QuoteTotalsCard,
  describeAdjustment,
  type AdjustmentLine,
} from "@/components/quote-totals-card";
import { getDeal, type DealDetail } from "@/lib/data/deals";
import {
  listQuoteShares,
  listVersionDecisions,
  type ShareSummary,
  type SharedQuoteDecision,
} from "@/lib/data/quote-shares";
import {
  getQuoteForDeal,
  getQuoteVersionForDeal,
  listQuoteVersions,
  readDiscount,
  type QuoteVersionSummary,
} from "@/lib/data/quotes";
import { listQuoteTemplates } from "@/lib/data/quote-templates";
import { listServices } from "@/lib/data/services";
import { appliesToCurrency, listTaxPresets } from "@/lib/data/tax-presets";
import { requireWorkspace } from "@/lib/data/workspace";
import { DEAL_STATUSES } from "@/lib/deal-status";
import {
  formatMinorAsDecimal,
  formatMoney,
  formatPercent,
  formatPercentValue,
  formatQuantity,
} from "@/lib/money";
import {
  QUOTE_STATUSES,
  acceptsRevision,
  isEditableStatus,
  presentedStatus,
  type QuoteStatus,
} from "@/lib/quote-status";
import { adjustmentAmountMinor, lineTotalMinor } from "@/lib/quote-totals";
import { formatDate, formatDateTime } from "@/lib/timezone";

import {
  AddQuoteChargeForm,
  AddQuoteItemForm,
  AddQuoteChargeFromPresetForm,
  CreateQuoteShareForm,
  RegenerateQuoteShareKeyForm,
  AddQuoteItemFromServiceForm,
  ApplyQuoteTemplateForm,
  QuoteChargeRow,
  QuoteDiscountForm,
  QuoteItemRow,
  QuoteContentForm,
  SendQuoteForm,
  CreateRevisionForm,
} from "./quote-forms";
import { revokeQuoteShareAction } from "./actions";

const CARD = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";
/**
 * The absolute base of the current request, so a share link can be copied into an email.
 * Derived from the request rather than configured: nothing else in the app needs a public URL.
 */
async function requestOrigin(): Promise<string> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const protocol = requestHeaders.get("x-forwarded-proto") ?? "http";
  return host ? `${protocol}://${host}` : "";
}

/** `?v=2` opens a superseded version read-only; anything unparseable is simply not a version. */
function requestedVersionNumber(value: string | string[] | undefined): number | null {
  if (typeof value !== "string" || !/^\d{1,6}$/.test(value)) return null;
  return Number(value);
}

export default async function QuotePage(props: PageProps<"/deals/[dealId]/quote">) {
  const { dealId } = await props.params;
  const requested = requestedVersionNumber((await props.searchParams).v);
  const workspace = await requireWorkspace();

  const deal = await getDeal(workspace.id, dealId);
  if (!deal) notFound();

  const detail =
    requested === null
      ? await getQuoteForDeal(workspace.id, dealId)
      : await getQuoteVersionForDeal(workspace.id, dealId, requested);

  // Without `?v`, the deal exists but has no quote process yet; it is started from the deal
  // page. With one, the version asked for does not exist in this workspace.
  if (!detail) {
    if (requested !== null) notFound();
    redirect(`/deals/${dealId}`);
  }

  const { version, items, charges, totals } = detail;
  const currency = version.currency;
  const discount = readDiscount(version);
  const status = presentedStatus(version.status, version.validUntil, new Date());
  const money = (minor: number) => formatMoney(minor, currency);

  const versions = await listQuoteVersions(workspace.id, detail.quote.id);
  const isCurrent = versions.some(
    (entry) => entry.current && entry.versionNumber === version.versionNumber,
  );

  // Only the current draft is editable. A superseded draft cannot exist — a revision is created
  // as the newest version — but the check is on both facts rather than assuming that.
  const editable = isCurrent && isEditableStatus(version.status);

  // A revision continues the history, so only the current version offers one, and only from a
  // state the lifecycle allows: a live or expired proposal, or one the client asked to change.
  const revisable = isCurrent && acceptsRevision(status);

  // A sent version is history: it is read here, and only its client links and the client's own
  // responses can still change.
  const [shares, decisions] = isEditableStatus(version.status)
    ? [[], []]
    : await Promise.all([
        listQuoteShares(workspace.id, version.id),
        listVersionDecisions(workspace.id, version.id),
      ]);
  const origin = isEditableStatus(version.status) ? "" : await requestOrigin();

  // Only services this quote could actually use: a version's currency is fixed by its deal, and
  // QuoteFlow never converts, so an entry priced in anything else is not offered at all.
  const serviceOptions = editable
    ? (await listServices(workspace.id))
        .filter((service) => service.currency === currency)
        .map((service) => ({
          id: service.id,
          label: `${service.name} — ${formatMoney(service.unitPriceMinor, service.currency)}${
            service.unit ? ` / ${service.unit}` : ""
          }`,
        }))
    : [];

  // Only presets this version could actually take: a percentage always applies, a fixed amount
  // only in the version's own currency, because nothing converts.
  const presetOptions = editable
    ? (await listTaxPresets(workspace.id))
        .filter((preset) => appliesToCurrency(preset, currency))
        .map((preset) => ({
          id: preset.id,
          label: `${preset.label} — ${
            preset.kind === "percentage"
              ? formatPercent(preset.value)
              : formatMoney(preset.value, currency)
          }`,
        }))
    : [];

  // A template is priced in one currency and nothing converts, so only matching ones are offered.
  const templateOptions = editable
    ? (await listQuoteTemplates(workspace.id))
        .filter((template) => template.currency === currency)
        .map((template) => ({ id: template.id, label: `${template.name} — ${template.title}` }))
    : [];

  const chargeLines: AdjustmentLine[] = charges.map((charge) => ({
    label: charge.label,
    kind: charge.kind,
    value: charge.value,
    amountMinor: adjustmentAmountMinor(charge, totals.netMinor),
  }));

  return (
    <>
      <Link href={`/deals/${dealId}`} className="text-sm text-zinc-500 hover:text-zinc-900">
        ← {deal.title}
      </Link>

      <div className="mt-4 mb-6 flex items-start justify-between gap-6">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            {version.title} <span className="text-zinc-400">v{version.versionNumber}</span>
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            {deal.clientName} · all amounts in {currency}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
          {QUOTE_STATUSES[status].label}
        </span>
      </div>

      {versions.length > 1 ? (
        <VersionHistory dealId={dealId} versions={versions} showing={version.versionNumber} />
      ) : null}

      {/* Below the history, so it is unambiguous which version is being downloaded. */}
      <p className="mb-6">
        <a
          href={`/deals/${dealId}/quote/pdf?v=${version.versionNumber}`}
          className="inline-flex items-center rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Download PDF of version {version.versionNumber}
        </a>
      </p>

      {!isCurrent ? (
        <p
          role="status"
          className="mb-6 rounded-md border border-zinc-300 bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
        >
          You are looking at a superseded version, kept as it was.{" "}
          <Link href={`/deals/${dealId}/quote`} className="underline">
            Open the current version
          </Link>
          .
        </p>
      ) : null}

      <section className={`${CARD} mb-6 overflow-hidden`}>
        <div className="flex items-center px-3 py-2">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Line items</h2>
        </div>

        {items.length === 0 ? (
          <p className="border-t border-zinc-200 px-3 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
            {editable
              ? "No line items yet. Start from a template, add one of your services, or write a line below."
              : "No line items."}
          </p>
        ) : (
          items.map((item) =>
            editable ? (
              <QuoteItemRow
                key={item.id}
                dealId={dealId}
                itemId={item.id}
                name={item.name}
                description={item.description ?? ""}
                unit={item.unit ?? ""}
                quantity={formatQuantity(item.quantityThousandths)}
                unitPrice={formatMinorAsDecimal(item.unitPriceMinor, currency)}
                lineTotal={money(lineTotalMinor(item))}
              />
            ) : (
              <div
                key={item.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-800"
              >
                <span className="text-zinc-900 dark:text-zinc-100">
                  {item.name}
                  {item.description ? (
                    <span className="mt-0.5 block text-xs text-zinc-500">{item.description}</span>
                  ) : null}
                </span>
                <span className="text-xs text-zinc-500">
                  {formatQuantity(item.quantityThousandths)}
                  {item.unit ? ` ${item.unit}` : ""} × {formatMoney(item.unitPriceMinor, currency)}
                </span>
                <span className="ml-auto text-zinc-900 tabular-nums dark:text-zinc-100">
                  {money(lineTotalMinor(item))}
                </span>
              </div>
            ),
          )
        )}
      </section>

      {editable ? (
        <>
          {/* Filling the quote comes before describing it: a fresh draft has nothing on it, and
              the template that would populate it used to sit below the content fields. */}
          <div className="mb-6 space-y-4">
            <ApplyQuoteTemplateForm
              dealId={dealId}
              templates={templateOptions}
              currency={currency}
            />
            <AddQuoteItemFromServiceForm
              dealId={dealId}
              services={serviceOptions}
              currency={currency}
            />
            <AddQuoteItemForm dealId={dealId} currency={currency} />
          </div>

          <div className="mb-6">
            <QuoteContentForm
              dealId={dealId}
              content={{
                title: version.title,
                summary: version.summary ?? "",
                timeline: version.timeline ?? "",
                terms: version.terms ?? "",
              }}
            />
          </div>

          <div className="mb-6">
            <QuoteDiscountForm
              dealId={dealId}
              currency={currency}
              discountKind={discount?.kind ?? ""}
              discountValue={
                discount === null
                  ? ""
                  : discount.kind === "percentage"
                    ? formatPercentValue(discount.value)
                    : formatMinorAsDecimal(discount.value, currency)
              }
            />
          </div>
        </>
      ) : null}

      {charges.length > 0 ? (
        <section className={`${CARD} mb-6 overflow-hidden`}>
          <div className="px-3 py-2">
            <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
              Taxes and fees
            </h2>
          </div>
          {charges.map((charge) => {
            const amount = money(adjustmentAmountMinor(charge, totals.netMinor));
            const rate = describeAdjustment(charge, currency);

            return editable ? (
              <QuoteChargeRow
                key={charge.id}
                dealId={dealId}
                chargeId={charge.id}
                label={charge.label}
                rate={rate}
                amount={amount}
              />
            ) : (
              <div
                key={charge.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-800"
              >
                <span className="text-zinc-900 dark:text-zinc-100">{charge.label}</span>
                <span className="text-xs text-zinc-500">{rate}</span>
                <span className="ml-auto text-zinc-900 tabular-nums dark:text-zinc-100">
                  {amount}
                </span>
              </div>
            );
          })}
        </section>
      ) : null}

      {editable ? (
        <div className="mb-6 space-y-4">
          <AddQuoteChargeFromPresetForm
            dealId={dealId}
            presets={presetOptions}
            currency={currency}
          />
          <AddQuoteChargeForm dealId={dealId} currency={currency} />
        </div>
      ) : null}

      <QuoteTotalsCard
        currency={currency}
        discount={
          discount
            ? {
                label: "Discount",
                kind: discount.kind,
                value: discount.value,
                amountMinor: totals.discountMinor,
              }
            : null
        }
        charges={chargeLines}
        totals={totals}
      />

      <div className="mt-6">
        {editable ? (
          <SendQuoteForm dealId={dealId} />
        ) : (
          <>
            {decisions.length > 0 ? (
              <div className="mb-6">
                <ClientResponses
                  decisions={decisions}
                  status={status}
                  deal={deal}
                  timezone={workspace.timezone}
                />
              </div>
            ) : null}

            {revisable ? (
              <div className="mb-6">
                <RevisionSection
                  dealId={dealId}
                  status={status}
                  nextVersionNumber={version.versionNumber + 1}
                />
              </div>
            ) : null}

            <ClientAccessSection
              dealId={dealId}
              origin={origin}
              shares={shares}
              sentAt={version.sentAt}
              validUntil={version.validUntil}
              expired={status === "expired"}
              canCreateLink={isCurrent}
              timezone={workspace.timezone}
            />
          </>
        )}
      </div>
    </>
  );
}

/**
 * The quote's history: which version is current, what happened to each earlier one, and a way
 * into any of them. Statuses come from the stored version, so the version the client asked to
 * change reads "Changes requested" here for as long as it exists.
 */
function VersionHistory({
  dealId,
  versions,
  showing,
}: {
  dealId: string;
  versions: QuoteVersionSummary[];
  showing: number;
}) {
  return (
    <nav aria-label="Quote versions" className="mb-6 flex flex-wrap items-center gap-2">
      {versions.map((entry) => {
        const label = QUOTE_STATUSES[
          presentedStatus(entry.status, entry.validUntil, new Date())
        ].label;
        const isShowing = entry.versionNumber === showing;

        return (
          <Link
            key={entry.versionNumber}
            href={
              entry.current
                ? `/deals/${dealId}/quote`
                : `/deals/${dealId}/quote?v=${entry.versionNumber}`
            }
            aria-current={isShowing ? "page" : undefined}
            className={`rounded-md border px-3 py-1.5 text-xs ${
              isShowing
                ? "border-zinc-900 text-zinc-900 dark:border-zinc-100 dark:text-zinc-100"
                : "border-zinc-200 text-zinc-500 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800"
            }`}
          >
            <span className="font-medium">v{entry.versionNumber}</span> · {label}
            {entry.current ? " · current" : ""}
            {entry.totalMinor === null ? "" : ` · ${formatMoney(entry.totalMinor, entry.currency)}`}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * What the client did, in order, with whatever they wrote.
 *
 * An acceptance says what it did to the deal, which is the deal's own recorded decision playing
 * out: no contract required means acceptance won it, and a deal that requires one stays open
 * until its contract is completed. Both readings come from the stored deal, never from this
 * page's guess.
 */
function ClientResponses({
  decisions,
  status,
  deal,
  timezone,
}: {
  decisions: SharedQuoteDecision[];
  status: QuoteStatus;
  deal: DealDetail;
  /** Every date on this page is read back in the workspace's own timezone, as it was written. */
  timezone: string;
}) {
  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
        Client responses
      </h2>

      <ul className="mt-3 space-y-3">
        {decisions.map((entry, index) => (
          <li key={index} className="text-sm">
            <span className="font-medium text-zinc-900 dark:text-zinc-100">
              {QUOTE_STATUSES[entry.decision].label}
            </span>{" "}
            <span className="text-zinc-500">{formatDateTime(entry.createdAt, timezone)}</span>
            {entry.message ? (
              <p className="mt-1 rounded-md bg-zinc-50 px-3 py-2 whitespace-pre-wrap text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                {entry.message}
              </p>
            ) : null}
          </li>
        ))}
      </ul>

      {status === "accepted" ? (
        <p className="mt-3 text-xs text-zinc-500">
          {deal.contractRequired
            ? "This deal requires a contract, so acceptance does not win it on its own. It stays open until the contract is completed."
            : `This deal requires no contract, so accepting the quote won it. Deal status: ${DEAL_STATUSES[deal.status].label}.`}
        </p>
      ) : null}
      {status === "rejected" ? (
        <p className="mt-3 text-xs text-zinc-500">
          A rejected quote does not close the deal — you can revise it or leave it open.
        </p>
      ) : null}
    </section>
  );
}

/** The one way to move a version forward once it has left the freelancer's hands. */
function RevisionSection({
  dealId,
  status,
  nextVersionNumber,
}: {
  dealId: string;
  status: QuoteStatus;
  nextVersionNumber: number;
}) {
  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Revision</h2>
      <p className="mt-2 text-sm text-zinc-500">
        {status === "changes_requested"
          ? "The client asked for changes. Answer them with the next version."
          : status === "expired"
            ? "This quote has expired. A new version is how its validity changes."
            : "This version is with the client. A change to it is a new version."}
      </p>
      <CreateRevisionForm dealId={dealId} nextVersionNumber={nextVersionNumber} />
    </section>
  );
}

/**
 * What the freelancer can still do to a sent version: hand out a link, or take one back.
 * Revoking is separate from the quote's validity, and both are stated here so they do not read
 * as the same thing.
 */
function ClientAccessSection({
  dealId,
  origin,
  shares,
  sentAt,
  validUntil,
  expired,
  canCreateLink,
  timezone,
}: {
  dealId: string;
  origin: string;
  shares: ShareSummary[];
  sentAt: Date | null;
  validUntil: Date | null;
  expired: boolean;
  timezone: string;
  /** New links are opened on the current version only — `createQuoteShareAction` resolves that
   * one, so offering the button while reading history would share the wrong version. */
  canCreateLink: boolean;
}) {
  const active = shares.filter((share) => share.revokedAt === null);

  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Client access</h2>

      <p className="mt-2 text-sm text-zinc-500">
        {sentAt ? `Sent ${formatDate(sentAt, timezone)}. ` : ""}
        {validUntil
          ? expired
            ? `Expired ${formatDate(validUntil, timezone)} — still viewable, but no longer an active proposal.`
            : `Valid until ${formatDate(validUntil, timezone)}.`
          : "No validity date."}
      </p>

      {active.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500">
          No active link — the client cannot open this quote.
          {canCreateLink ? " Create one below and send it to them." : ""}
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {active.map((share) => (
            <li
              key={share.id}
              className="space-y-2 rounded-md border border-zinc-200 px-3 py-2 dark:border-zinc-800"
            >
              <CopyField value={`${origin}/q/${share.token}`} label="Client link" />

              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {share.protected ? (
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                    Key required
                  </span>
                ) : (
                  <span className="text-xs text-zinc-500">Anyone with the link can open it</span>
                )}
                {share.expiresAt ? (
                  <span className="text-xs text-zinc-500">
                    Link expires {formatDate(share.expiresAt, timezone)}
                  </span>
                ) : null}
                {share.protected ? <RegenerateQuoteShareKeyForm shareId={share.id} /> : null}
                <form action={revokeQuoteShareAction} className="ml-auto">
                  <input type="hidden" name="shareId" value={share.id} />
                  <button type="submit" className={DANGER_BUTTON}>
                    Revoke link
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}

      {canCreateLink ? (
        <CreateQuoteShareForm dealId={dealId} />
      ) : (
        <p className="mt-3 text-xs text-zinc-500">
          New links open the current version, so they are created from there.
        </p>
      )}
    </section>
  );
}
