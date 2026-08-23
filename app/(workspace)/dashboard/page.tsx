import Link from "next/link";

import {
  getDashboardKpis,
  getDashboardProcesses,
  getWorkspaceSetup,
  listDashboardDeals,
  type CurrencyAmount,
  type ProcessItem,
  type WorkspaceSetup,
} from "@/lib/data/dashboard";
import { listNotifications } from "@/lib/data/notifications";
import { requireWorkspace } from "@/lib/data/workspace";
import { DEAL_STATUSES } from "@/lib/deal-status";
import { formatMoney } from "@/lib/money";
import { QUOTE_STATUSES } from "@/lib/quote-status";
import { formatDate, formatDateTime } from "@/lib/timezone";
import { formatWeekStart, parseWeekStart, shiftWeek, weekOf } from "@/lib/week";

const CARD = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";

/**
 * The commercial overview.
 *
 * A read model over what the documents already say: every figure is computed from authoritative
 * records at request time, and nothing here is stored, cached, or allowed to disagree with a deal.
 * The week in the URL decides what is *shown* — the workspace always comes from the session.
 */
export default async function DashboardPage(props: PageProps<"/dashboard">) {
  const workspace = await requireWorkspace();

  const now = new Date();
  // Weeks are calendar weeks where the freelancer is, so every boundary below comes from the
  // workspace's own timezone. The events themselves are absolute and untouched.
  const timezone = workspace.timezone;
  // An unparseable `?week` is simply not a period: fall back to this one rather than erroring.
  const week = parseWeekStart((await props.searchParams).week, timezone) ?? weekOf(now, timezone);

  const [kpis, processes, deals, activity, setup] = await Promise.all([
    getDashboardKpis(workspace.id, week),
    getDashboardProcesses(workspace.id, now),
    listDashboardDeals(workspace.id, week),
    listNotifications(workspace.id, 8),
    getWorkspaceSetup(workspace.id),
  ]);

  const lastDay = new Date(week.end.getTime() - 1);
  const isCurrentWeek = formatWeekStart(week) === formatWeekStart(weekOf(now, timezone));

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Dashboard</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {formatDate(week.start, timezone)} – {formatDate(lastDay, timezone)}
            {isCurrentWeek ? " · this week" : ""}
          </p>
        </div>

        <nav className="flex items-center gap-2">
          <WeekLink week={formatWeekStart(shiftWeek(week, -1, timezone))} label="← Previous" />
          {isCurrentWeek ? null : (
            <WeekLink week={formatWeekStart(weekOf(now, timezone))} label="This week" />
          )}
          <WeekLink week={formatWeekStart(shiftWeek(week, 1, timezone))} label="Next →" />
        </nav>
      </div>

      {setup.deals === 0 ? <GettingStarted setup={setup} /> : null}

      <section className="mb-6 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-zinc-200 bg-zinc-200 sm:grid-cols-2 lg:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-800">
        <Kpi label="Open pipeline" hint="Live proposals on open deals">
          <Amounts amounts={kpis.openPipeline} />
        </Kpi>
        <Kpi label="Accepted this week">
          <Amounts amounts={kpis.acceptedValue} />
        </Kpi>
        <Kpi label="Won this week">
          <Amounts amounts={kpis.wonValue} />
        </Kpi>
        <Kpi label="Average won deal" hint="Won value ÷ deals won this week">
          <Amounts amounts={kpis.averageWonValue} />
        </Kpi>
        <Kpi label="Open deals">
          <span className="text-2xl font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {kpis.openDeals}
          </span>
        </Kpi>
        <Kpi label="Deals won this week">
          <span className="text-2xl font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {kpis.wonDeals}
          </span>
        </Kpi>
        <Kpi label="Deals lost this week">
          <span className="text-2xl font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {kpis.lostDeals}
          </span>
        </Kpi>
        <Kpi label="Close rate" hint="Won of everything closed this week">
          <span className="text-2xl font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {kpis.closeRate === null ? "—" : `${Math.round(kpis.closeRate * 100)}%`}
          </span>
        </Kpi>
        <Kpi
          label="Average time to close"
          hint={
            kpis.averageTimeToCloseMs === null
              ? "From the first quote being sent"
              : `From the first quote being sent · ${kpis.timeToCloseSample} deal${kpis.timeToCloseSample === 1 ? "" : "s"}`
          }
        >
          <span className="text-2xl font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {formatDuration(kpis.averageTimeToCloseMs)}
          </span>
        </Kpi>
      </section>

      <p className="mb-6 text-xs text-zinc-500">
        Amounts are the service value of each quote — taxes and fees are excluded — and are never
        combined across currencies.
      </p>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ProcessList
          title="Needs your attention"
          items={processes.needsAttention}
          empty="Nothing is waiting on you."
          emphasis
        />
        <ProcessList
          title="Waiting on clients"
          items={[...processes.quotesAwaitingClient, ...processes.contractsAwaitingClient]}
          empty="No quotes or contracts are out with clients."
        />
      </div>

      <section className={`${CARD} mt-6 overflow-hidden`}>
        <div className="px-4 py-2">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Recent client activity
          </h2>
        </div>

        {activity.length === 0 ? (
          <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
            Nothing yet.
          </p>
        ) : (
          activity.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-baseline gap-x-3 border-t border-zinc-200 px-4 py-2.5 text-sm dark:border-zinc-800"
            >
              <Link href={entry.href} className="text-zinc-900 hover:underline dark:text-zinc-100">
                {entry.message}
              </Link>
              <span className="ml-auto text-xs text-zinc-500">
                {formatDateTime(entry.createdAt, timezone)}
              </span>
            </div>
          ))
        )}
      </section>

      <section className={`${CARD} mt-6 overflow-hidden`}>
        <div className="flex items-center justify-between px-4 py-2">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Deals</h2>
          <Link href="/deals" className="text-xs text-zinc-500 hover:text-zinc-900">
            All deals →
          </Link>
        </div>

        {deals.length === 0 ? (
          <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
            No open deals, and none closed this week.
          </p>
        ) : (
          deals.map((deal) => (
            <div
              key={deal.id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-zinc-200 px-4 py-3 text-sm dark:border-zinc-800"
            >
              <Link
                href={`/deals/${deal.id}`}
                className="font-medium text-zinc-900 hover:underline dark:text-zinc-100"
              >
                {deal.title}
              </Link>
              <span className="text-xs text-zinc-500">{deal.clientName}</span>
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                {DEAL_STATUSES[deal.status].label}
              </span>
              {deal.quoteStatus ? (
                <span className="text-xs text-zinc-500">
                  {QUOTE_STATUSES[deal.quoteStatus].label}
                </span>
              ) : (
                <span className="text-xs text-zinc-500">No quote yet</span>
              )}
              <span className="ml-auto text-zinc-900 tabular-nums dark:text-zinc-100">
                {deal.netMinor === null ? "—" : formatMoney(deal.netMinor, deal.currency)}
              </span>
            </div>
          ))
        )}
      </section>
    </>
  );
}

/**
 * What a freelancer sees before there is anything to measure.
 *
 * Derived entirely from what the workspace already contains — no onboarding record exists, and
 * none may: each step is "done" because the thing it asks for is there, so completing one out of
 * order, or undoing it, is simply reflected. The panel stops rendering once there is a real deal,
 * which is the point at which the figures below start meaning something.
 */
function GettingStarted({ setup }: { setup: WorkspaceSetup }) {
  const steps = [
    {
      done: true,
      title: "Set your timezone and default currency",
      detail: "Dates you pick — quote validity, link expiry — are read in your timezone.",
      href: "/settings" as const,
      action: "Open settings",
    },
    {
      done: setup.services > 0 || setup.quoteTemplates > 0,
      title: "Add the work you sell",
      detail: "Services, taxes and fees, and templates are copied into a quote when you use them.",
      href: "/services/new" as const,
      action: "Add a service",
    },
    {
      done: setup.clients > 0,
      title: "Add your first client",
      detail: "Clients do not get an account — they only ever see what you share with them.",
      href: "/clients/new" as const,
      action: "Add a client",
    },
    {
      done: false,
      title: "Create a deal, then quote it",
      detail: "A deal is one opportunity. Its quote is what you send, share, and negotiate.",
      href: "/deals/new" as const,
      action: "Create a deal",
    },
  ];

  return (
    <section className={`${CARD} mb-6 p-4`}>
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Getting started</h2>
      <p className="mt-1 text-sm text-zinc-500">
        Your figures fill in as deals move. Here is the path from an opportunity to a signed
        agreement.
      </p>

      <ol className="mt-4 space-y-3">
        {steps.map((step) => (
          <li key={step.title} className="flex flex-wrap items-start gap-x-3 gap-y-2">
            <span
              aria-hidden="true"
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs ${
                step.done
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                  : "border border-zinc-300 text-zinc-400 dark:border-zinc-700"
              }`}
            >
              {step.done ? "✓" : ""}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {step.title}
                {step.done ? <span className="sr-only"> — done</span> : null}
              </span>
              <span className="block text-xs text-zinc-500">{step.detail}</span>
            </span>
            <Link
              href={step.href}
              className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {step.action}
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * A rough elapsed time, in the largest unit that still says something useful. Null means nothing
 * closed this week, which is not the same as "no time at all".
 */
function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "—";

  const days = milliseconds / (24 * 60 * 60 * 1000);
  if (days >= 1) return `${days.toFixed(days >= 10 ? 0 : 1)}d`;

  const hours = milliseconds / (60 * 60 * 1000);
  if (hours >= 1) return `${Math.round(hours)}h`;

  return `${Math.max(1, Math.round(milliseconds / (60 * 1000)))}m`;
}

function WeekLink({ week, label }: { week: string; label: string }) {
  return (
    <Link
      href={`/dashboard?week=${week}`}
      className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
    >
      {label}
    </Link>
  );
}

function Kpi({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white p-4 dark:bg-zinc-900">
      <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{label}</p>
      <div className="mt-2">{children}</div>
      {hint ? <p className="mt-1 text-xs text-zinc-500">{hint}</p> : null}
    </div>
  );
}

/** Money, one line per currency. Never a sum: QuoteFlow does not convert. */
function Amounts({ amounts }: { amounts: CurrencyAmount[] }) {
  if (amounts.length === 0) {
    return <span className="text-2xl font-semibold text-zinc-400 tabular-nums">—</span>;
  }

  return (
    <ul className="space-y-0.5">
      {amounts.map((amount) => (
        <li
          key={amount.currency}
          className="text-2xl font-semibold text-zinc-900 tabular-nums dark:text-zinc-100"
        >
          {formatMoney(amount.amountMinor, amount.currency)}
        </li>
      ))}
    </ul>
  );
}

/**
 * A list of processes.
 *
 * Every row is derived from a document's own state, so acting on one — answering a change request,
 * confirming a returned document — makes it disappear from here with nothing to clear.
 */
function ProcessList({
  title,
  items,
  empty,
  emphasis,
}: {
  title: string;
  items: ProcessItem[];
  empty: string;
  emphasis?: boolean;
}) {
  return (
    <section className={`${CARD} overflow-hidden`}>
      <div className="px-4 py-2">
        <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
          {title}
          {emphasis && items.length > 0 ? (
            <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              {items.length}
            </span>
          ) : null}
        </h2>
      </div>

      {items.length === 0 ? (
        <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
          {empty}
        </p>
      ) : (
        items.map((item, index) => (
          <Link
            key={`${item.dealId}-${index}`}
            href={item.target === "quote" ? `/deals/${item.dealId}/quote` : `/deals/${item.dealId}/contract`}
            className="block border-t border-zinc-200 px-4 py-3 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50"
          >
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {item.dealTitle}
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              {item.clientName} · {item.detail}
            </p>
          </Link>
        ))
      )}
    </section>
  );
}
