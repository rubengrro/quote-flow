import "server-only";

import { and, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";

import { acceptsSignature } from "../contract-status";
import type { CurrencyCode } from "../currency";
import type { DealStatus } from "../deal-status";
import { db } from "../db";
import {
  clients,
  contractDocumentSubmissions,
  contractVersions,
  contracts,
  deals,
  quoteDecisions,
  quoteTemplates,
  quoteVersions,
  quotes,
  services,
} from "../db/schema";
import { acceptsClientDecision, presentedStatus, type QuoteStatus } from "../quote-status";
import type { Week } from "../week";

/**
 * The dashboard's read model.
 *
 * Every number here is computed from the authoritative records at read time — PRODUCT.md §18 puts
 * this at a scale where that is simply the right answer, and nothing in the repository suggests
 * otherwise. Nothing is persisted, cached, or duplicated: there is no metrics table, no rollup, no
 * materialized view, and no `needsAttention` column. If a figure here disagrees with a document,
 * the document is right and this is a bug.
 *
 * Two rules shape almost every query below:
 *
 * - **Money never crosses currencies.** A deal fixes its currency at creation and QuoteFlow never
 *   converts, so every monetary figure is returned *per currency* and the UI shows them separately.
 * - **Amounts come from sent snapshots.** A sent quote version stores the totals it presented, and
 *   `netMinor` is the service value — PRODUCT.md §8 says commercial metrics use the underlying deal
 *   value rather than counting taxes and fees as revenue, and §11 keeps charges out of `netMinor`
 *   for exactly this reason. Nothing here recomputes a historical amount from today's catalog.
 *
 * "Current" facts (open pipeline, what is awaiting whom) describe the workspace now. "Period" facts
 * (accepted, won) are attributed by a stored event timestamp — a quote decision's own `createdAt`,
 * and the deal's `closedAt` — never by a row's last modification.
 */

/** One monetary figure, in one currency. Two currencies are two entries, never a sum. */
export type CurrencyAmount = { currency: CurrencyCode; amountMinor: number };

/** A count and a value that go together, per currency. */
export type CurrencyTotal = CurrencyAmount & { deals: number };

export type DashboardKpis = {
  /** Service value of live proposals on open deals, by currency. */
  openPipeline: CurrencyAmount[];
  /** Service value of quotes the client accepted during the period, by currency. */
  acceptedValue: CurrencyAmount[];
  /** Service value of deals that closed as won during the period, by currency. */
  wonValue: CurrencyTotal[];
  /** Won value divided by won deals, per currency. Integer minor units, floored. */
  averageWonValue: CurrencyAmount[];
  /** How many deals are open right now. Not a period figure. */
  openDeals: number;
  /** How many deals were won during the period. */
  wonDeals: number;
  /** How many were marked lost during the period. */
  lostDeals: number;
  /**
   * Won over everything that closed during the period, as a fraction. Null when nothing closed —
   * a rate with no denominator is not zero, it is unknown.
   */
  closeRate: number | null;
  /**
   * Mean milliseconds from a deal entering the pipeline to it closing, over deals closed in the
   * period that had entered it. Null when none had — a deal closed before a quote was ever sent
   * has no sales cycle, and averaging it in as zero would be a fabrication.
   * Currency-independent, like the two figures above.
   */
  averageTimeToCloseMs: number | null;
  /**
   * How many of the period's closures are behind that average, so the figure can be read honestly
   * beside the closure counts.
   */
  timeToCloseSample: number;
};

/**
 * The current version of each quote, as a subquery.
 *
 * "Current" is the highest version number, exactly as `lib/data/quotes.ts` derives it — repeated
 * here as SQL rather than re-decided, because the dashboard reads many quotes at once and the rule
 * must not drift.
 */
const currentQuoteVersion = db
  .select({
    quoteId: quoteVersions.quoteId,
    versionNumber: sql<number>`max(${quoteVersions.versionNumber})`.as("current_version"),
  })
  .from(quoteVersions)
  .groupBy(quoteVersions.quoteId)
  .as("current_quote_version");

const currentContractVersion = db
  .select({
    contractId: contractVersions.contractId,
    versionNumber: sql<number>`max(${contractVersions.versionNumber})`.as("current_version"),
  })
  .from(contractVersions)
  .groupBy(contractVersions.contractId)
  .as("current_contract_version");

/** Rolls per-row amounts up into one figure per currency, in a stable order. */
function byCurrency(rows: ReadonlyArray<{ currency: CurrencyCode; amountMinor: number }>) {
  const totals = new Map<CurrencyCode, number>();

  for (const row of rows) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amountMinor);
  }

  return [...totals.entries()]
    .map(([currency, amountMinor]) => ({ currency, amountMinor }))
    .sort((left, right) => left.currency.localeCompare(right.currency));
}

/**
 * Every KPI for one workspace and one week.
 *
 * The workspace is a parameter, resolved by the caller from `requireWorkspace()`. Every query
 * below filters on it, so another workspace's records cannot reach a count, an amount, or an
 * average.
 */
export async function getDashboardKpis(
  workspaceId: string,
  week: Week,
): Promise<DashboardKpis> {
  const [pipelineRows, acceptedRows, wonRows, openCount, closedRows] = await Promise.all([
    // Open pipeline: the live proposal on each open deal, at the value it was sent for.
    db
      .select({ currency: quoteVersions.currency, amountMinor: quoteVersions.netMinor })
      .from(deals)
      .innerJoin(quotes, eq(quotes.dealId, deals.id))
      .innerJoin(currentQuoteVersion, eq(currentQuoteVersion.quoteId, quotes.id))
      .innerJoin(
        quoteVersions,
        and(
          eq(quoteVersions.quoteId, quotes.id),
          eq(quoteVersions.versionNumber, currentQuoteVersion.versionNumber),
        ),
      )
      .where(
        and(
          eq(deals.workspaceId, workspaceId),
          eq(deals.status, "open"),
          // Only a sent version has a value it was presented at; a draft proposes nothing yet.
          isNotNull(quoteVersions.sentAt),
          isNotNull(quoteVersions.netMinor),
        ),
      ),

    // Accepted during the period, attributed by the client's own decision timestamp.
    db
      .select({ currency: quoteVersions.currency, amountMinor: quoteVersions.netMinor })
      .from(quoteDecisions)
      .innerJoin(quoteVersions, eq(quoteVersions.id, quoteDecisions.quoteVersionId))
      .where(
        and(
          eq(quoteDecisions.workspaceId, workspaceId),
          eq(quoteDecisions.decision, "accepted"),
          gte(quoteDecisions.createdAt, week.start),
          lt(quoteDecisions.createdAt, week.end),
          isNotNull(quoteVersions.netMinor),
        ),
      ),

    // Won during the period, attributed by the deal's own closing timestamp. The value is the
    // accepted version's service value — what the client actually agreed to.
    db
      .select({ currency: quoteVersions.currency, amountMinor: quoteVersions.netMinor })
      .from(deals)
      .innerJoin(quotes, eq(quotes.dealId, deals.id))
      .innerJoin(
        quoteVersions,
        and(
          eq(quoteVersions.quoteId, quotes.id),
          eq(quoteVersions.status, "accepted"),
        ),
      )
      .where(
        and(
          eq(deals.workspaceId, workspaceId),
          eq(deals.status, "won"),
          isNotNull(deals.closedAt),
          gte(deals.closedAt, week.start),
          lt(deals.closedAt, week.end),
          isNotNull(quoteVersions.netMinor),
        ),
      ),

    db
      .select({ id: deals.id })
      .from(deals)
      .where(and(eq(deals.workspaceId, workspaceId), eq(deals.status, "open"))),

    // Everything that closed in the period, either way. One query answers the lost count, the
    // close rate, and the time to close — they are three readings of the same set.
    db
      .select({
        status: deals.status,
        pipelineStartedAt: deals.pipelineStartedAt,
        closedAt: deals.closedAt,
      })
      .from(deals)
      .where(
        and(
          eq(deals.workspaceId, workspaceId),
          isNotNull(deals.closedAt),
          gte(deals.closedAt, week.start),
          lt(deals.closedAt, week.end),
        ),
      ),
  ]);

  const wonByCurrency = new Map<CurrencyCode, { amountMinor: number; deals: number }>();
  for (const row of wonRows) {
    const current = wonByCurrency.get(row.currency) ?? { amountMinor: 0, deals: 0 };
    wonByCurrency.set(row.currency, {
      amountMinor: current.amountMinor + (row.amountMinor ?? 0),
      deals: current.deals + 1,
    });
  }

  const wonValue = [...wonByCurrency.entries()]
    .map(([currency, totals]) => ({ currency, ...totals }))
    .sort((left, right) => left.currency.localeCompare(right.currency));

  const lostDeals = closedRows.filter((row) => row.status === "lost").length;
  const wonInPeriod = closedRows.filter((row) => row.status === "won").length;
  const closed = wonInPeriod + lostDeals;

  // Elapsed selling time: from the deal entering the pipeline — its first quote actually being
  // sent — to it closing. A deal that never entered the pipeline is excluded rather than counted
  // as instant: it has no sales cycle to average, and PRODUCT.md forbids inventing one.
  const elapsed = closedRows
    .filter((row) => row.closedAt !== null && row.pipelineStartedAt !== null)
    .map((row) => row.closedAt!.getTime() - row.pipelineStartedAt!.getTime());

  return {
    openPipeline: byCurrency(pipelineRows.map((row) => ({ ...row, amountMinor: row.amountMinor ?? 0 }))),
    acceptedValue: byCurrency(
      acceptedRows.map((row) => ({ ...row, amountMinor: row.amountMinor ?? 0 })),
    ),
    wonValue,
    // Floored to whole minor units: an average of money is money, and there is no half-cent.
    averageWonValue: wonValue.map((entry) => ({
      currency: entry.currency,
      amountMinor: Math.floor(entry.amountMinor / entry.deals),
    })),
    openDeals: openCount.length,
    // Counted from the deals that closed, not from the value rows: a won deal with two accepted
    // versions would otherwise be counted twice.
    wonDeals: wonInPeriod,
    lostDeals,
    // Null rather than zero when nothing closed: no denominator means unknown, not "never wins".
    closeRate: closed === 0 ? null : wonInPeriod / closed,
    averageTimeToCloseMs:
      elapsed.length === 0
        ? null
        : Math.round(elapsed.reduce((total, value) => total + value, 0) / elapsed.length),
    timeToCloseSample: elapsed.length,
  };
}

/** One row of the process overview: what it is, and where the freelancer goes to deal with it. */
export type ProcessItem = {
  dealId: string;
  dealTitle: string;
  clientName: string;
  detail: string;
  target: "quote" | "contract";
};

export type DashboardProcesses = {
  /** Sent quotes still open to a client decision. */
  quotesAwaitingClient: ProcessItem[];
  /** Sent contracts still open to a signature. */
  contractsAwaitingClient: ProcessItem[];
  /** Things the *freelancer* owes an answer to. */
  needsAttention: ProcessItem[];
};

/**
 * What is in flight, and what is waiting on whom.
 *
 * Everything here is derived from the same lifecycle rules the documents themselves use —
 * `acceptsClientDecision` and `presentedStatus` for quotes, `acceptsSignature` for contracts — so
 * the dashboard cannot develop its own opinion about what a status means.
 *
 * Attention is derived, never stored: a version whose client asked for changes, or a returned
 * signed document nobody has confirmed. Answering either one changes the underlying record, and
 * the item disappears from here because the query no longer matches it. There is no flag to clear.
 */
export async function getDashboardProcesses(
  workspaceId: string,
  now: Date = new Date(),
): Promise<DashboardProcesses> {
  const [quoteRows, contractRows, submissionRows] = await Promise.all([
    db
      .select({
        dealId: deals.id,
        dealTitle: deals.title,
        clientName: clients.name,
        status: quoteVersions.status,
        validUntil: quoteVersions.validUntil,
        versionNumber: quoteVersions.versionNumber,
      })
      .from(deals)
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .innerJoin(quotes, eq(quotes.dealId, deals.id))
      .innerJoin(currentQuoteVersion, eq(currentQuoteVersion.quoteId, quotes.id))
      .innerJoin(
        quoteVersions,
        and(
          eq(quoteVersions.quoteId, quotes.id),
          eq(quoteVersions.versionNumber, currentQuoteVersion.versionNumber),
        ),
      )
      .where(and(eq(deals.workspaceId, workspaceId), eq(deals.status, "open"))),

    db
      .select({
        dealId: deals.id,
        dealTitle: deals.title,
        clientName: clients.name,
        status: contractVersions.status,
        versionNumber: contractVersions.versionNumber,
      })
      .from(deals)
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .innerJoin(contracts, eq(contracts.dealId, deals.id))
      .innerJoin(currentContractVersion, eq(currentContractVersion.contractId, contracts.id))
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.contractId, contracts.id),
          eq(contractVersions.versionNumber, currentContractVersion.versionNumber),
        ),
      )
      .where(and(eq(deals.workspaceId, workspaceId), eq(deals.status, "open"))),

    // A returned document nobody has confirmed: the freelancer's review is what completes it.
    db
      .select({
        dealId: deals.id,
        dealTitle: deals.title,
        clientName: clients.name,
        fileName: contractDocumentSubmissions.fileName,
      })
      .from(contractDocumentSubmissions)
      .innerJoin(
        contractVersions,
        eq(contractVersions.id, contractDocumentSubmissions.contractVersionId),
      )
      .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
      .innerJoin(deals, eq(deals.id, contracts.dealId))
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .where(
        and(
          eq(contractDocumentSubmissions.workspaceId, workspaceId),
          isNull(contractDocumentSubmissions.confirmedAt),
        ),
      ),
  ]);

  const quotesAwaitingClient: ProcessItem[] = [];
  const needsAttention: ProcessItem[] = [];

  for (const row of quoteRows) {
    const presented: QuoteStatus = presentedStatus(row.status, row.validUntil, now);

    if (presented === "changes_requested") {
      needsAttention.push({
        dealId: row.dealId,
        dealTitle: row.dealTitle,
        clientName: row.clientName,
        detail: `Quote v${row.versionNumber}: client asked for changes`,
        target: "quote",
      });
      continue;
    }

    if (acceptsClientDecision(presented)) {
      quotesAwaitingClient.push({
        dealId: row.dealId,
        dealTitle: row.dealTitle,
        clientName: row.clientName,
        detail: `Quote v${row.versionNumber} awaiting a decision`,
        target: "quote",
      });
    }
  }

  const contractsAwaitingClient: ProcessItem[] = [];

  for (const row of contractRows) {
    if (row.status === "changes_requested") {
      needsAttention.push({
        dealId: row.dealId,
        dealTitle: row.dealTitle,
        clientName: row.clientName,
        detail: `Contract v${row.versionNumber}: client asked for changes`,
        target: "contract",
      });
      continue;
    }

    if (acceptsSignature(row.status)) {
      contractsAwaitingClient.push({
        dealId: row.dealId,
        dealTitle: row.dealTitle,
        clientName: row.clientName,
        detail: `Contract v${row.versionNumber} awaiting signature`,
        target: "contract",
      });
    }
  }

  for (const row of submissionRows) {
    needsAttention.push({
      dealId: row.dealId,
      dealTitle: row.dealTitle,
      clientName: row.clientName,
      detail: `Signed copy returned (${row.fileName}) — confirm it`,
      target: "contract",
    });
  }

  return { quotesAwaitingClient, contractsAwaitingClient, needsAttention };
}

/** A deal as the dashboard lists it: enough to recognise it and open the right page. */
export type DashboardDeal = {
  id: string;
  title: string;
  clientName: string;
  status: DealStatus;
  currency: CurrencyCode;
  quoteStatus: QuoteStatus | null;
  netMinor: number | null;
  closedAt: Date | null;
};

/**
 * The deals worth looking at with this week selected: everything still open, plus whatever closed
 * during the week.
 *
 * The amount shown is the current version's service value where it has been sent — the same
 * snapshot the KPIs use, so a figure here and a figure above cannot disagree.
 */
export async function listDashboardDeals(
  workspaceId: string,
  week: Week,
): Promise<DashboardDeal[]> {
  const rows = await db
    .select({
      id: deals.id,
      title: deals.title,
      clientName: clients.name,
      status: deals.status,
      currency: deals.currency,
      closedAt: deals.closedAt,
      createdAt: deals.createdAt,
      quoteStatus: quoteVersions.status,
      netMinor: quoteVersions.netMinor,
    })
    .from(deals)
    .innerJoin(clients, eq(clients.id, deals.clientId))
    .leftJoin(quotes, eq(quotes.dealId, deals.id))
    .leftJoin(currentQuoteVersion, eq(currentQuoteVersion.quoteId, quotes.id))
    .leftJoin(
      quoteVersions,
      and(
        eq(quoteVersions.quoteId, quotes.id),
        eq(quoteVersions.versionNumber, currentQuoteVersion.versionNumber),
      ),
    )
    .where(eq(deals.workspaceId, workspaceId))
    .orderBy(desc(deals.createdAt));

  return rows
    .filter(
      (row) =>
        row.status === "open" ||
        (row.closedAt !== null &&
          row.closedAt.getTime() >= week.start.getTime() &&
          row.closedAt.getTime() < week.end.getTime()),
    )
    .map((row) => ({
      id: row.id,
      title: row.title,
      clientName: row.clientName,
      status: row.status,
      currency: row.currency,
      quoteStatus: row.quoteStatus,
      netMinor: row.netMinor,
      closedAt: row.closedAt,
    }));
}

/**
 * What the workspace has been set up with so far.
 *
 * A brand-new workspace has nothing to report, and a dashboard of dashes reads as broken rather
 * than as empty. These counts exist only so the dashboard can say what to do first; they are not
 * a state machine, nothing is persisted about onboarding, and the panel that uses them disappears
 * the moment there is a real deal to look at.
 */
export type WorkspaceSetup = {
  clients: number;
  deals: number;
  services: number;
  quoteTemplates: number;
};

export async function getWorkspaceSetup(workspaceId: string): Promise<WorkspaceSetup> {
  const count = async (table: typeof clients | typeof deals | typeof services | typeof quoteTemplates) =>
    (
      await db
        .select({ total: sql<number>`count(*)` })
        .from(table)
        .where(eq(table.workspaceId, workspaceId))
    ).at(0)?.total ?? 0;

  const [clientCount, dealCount, serviceCount, templateCount] = await Promise.all([
    count(clients),
    count(deals),
    count(services),
    count(quoteTemplates),
  ]);

  return {
    clients: clientCount,
    deals: dealCount,
    services: serviceCount,
    quoteTemplates: templateCount,
  };
}
