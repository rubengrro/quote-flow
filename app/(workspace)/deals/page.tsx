import Link from "next/link";

import { listDeals } from "@/lib/data/deals";
import { requireWorkspace } from "@/lib/data/workspace";
import { DEAL_STATUSES } from "@/lib/deal-status";

export default async function DealsPage() {
  const workspace = await requireWorkspace();
  const deals = await listDeals(workspace.id);

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Deals</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {deals.length === 0
              ? "No deals yet."
              : `${deals.length} deal${deals.length === 1 ? "" : "s"}.`}
          </p>
        </div>
        <Link
          href="/deals/new"
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          New deal
        </Link>
      </div>

      {deals.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          A deal is one commercial opportunity with one client.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {deals.map((deal) => (
            <li key={deal.id}>
              <Link
                href={`/deals/${deal.id}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-800"
              >
                <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {deal.title}
                </span>
                <span className="text-sm text-zinc-500">{deal.clientName}</span>
                <span className="ml-auto text-xs text-zinc-500">{deal.currency}</span>
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                  {DEAL_STATUSES[deal.status].label}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
