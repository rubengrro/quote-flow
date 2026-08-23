import Link from "next/link";

import { listServices } from "@/lib/data/services";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatMoney } from "@/lib/money";

/**
 * The reusable catalog.
 *
 * A service is a starting point, never a live reference: a quote line copied from one is
 * independent the moment it is created, which is why editing and removing entries here is
 * unrestricted and says nothing about any quote.
 */
export default async function ServicesPage() {
  const workspace = await requireWorkspace();
  const services = await listServices(workspace.id);

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Services</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {services.length === 0
              ? "No services yet."
              : `${services.length} service${services.length === 1 ? "" : "s"}. Adding one to a quote copies it — later edits never change an existing quote.`}
          </p>
        </div>
        <Link
          href="/services/new"
          className="shrink-0 rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          New service
        </Link>
      </div>

      {services.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          Add the work you sell often, then add it to a quote in one click.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {services.map((service) => (
            <li key={service.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {service.name}
              </span>
              {service.description ? (
                <span className="text-xs text-zinc-500">{service.description}</span>
              ) : null}
              <span className="ml-auto text-sm text-zinc-900 tabular-nums dark:text-zinc-100">
                {formatMoney(service.unitPriceMinor, service.currency)}
                {service.unit ? (
                  <span className="text-xs text-zinc-500"> / {service.unit}</span>
                ) : null}
              </span>
              <Link
                href={`/services/${service.id}`}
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
