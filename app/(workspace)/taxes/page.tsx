import Link from "next/link";

import { listTaxPresets } from "@/lib/data/tax-presets";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatMoney, formatPercent } from "@/lib/money";

/**
 * The reusable taxes and fees.
 *
 * Like services, these are starting points: applying one copies its label, kind, and value onto a
 * quote charge, and nothing here can change a quote afterwards.
 */
export default async function TaxesPage() {
  const workspace = await requireWorkspace();
  const presets = await listTaxPresets(workspace.id);

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Taxes and fees</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {presets.length === 0
              ? "Nothing reusable yet."
              : `${presets.length} reusable ${presets.length === 1 ? "entry" : "entries"}. Adding one to a quote copies it — later edits never change an existing quote.`}
          </p>
        </div>
        <Link
          href="/taxes/new"
          className="shrink-0 rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          New tax or fee
        </Link>
      </div>

      {presets.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          Save the taxes and fees you apply often, then add them to a quote in one click.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {presets.map((preset) => (
            <li key={preset.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {preset.label}
              </span>
              <span className="ml-auto text-sm text-zinc-900 tabular-nums dark:text-zinc-100">
                {preset.kind === "percentage"
                  ? formatPercent(preset.value)
                  : preset.currency
                    ? formatMoney(preset.value, preset.currency)
                    : null}
              </span>
              <Link
                href={`/taxes/${preset.id}`}
                className="rounded-md border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Edit
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
