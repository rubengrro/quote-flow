import Link from "next/link";

import { listClients } from "@/lib/data/clients";
import { requireWorkspace } from "@/lib/data/workspace";

export default async function ClientsPage() {
  const workspace = await requireWorkspace();
  const clients = await listClients(workspace.id);

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Clients</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {clients.length === 0
              ? "No clients yet."
              : `${clients.length} client${clients.length === 1 ? "" : "s"}.`}
          </p>
        </div>
        <Link
          href="/clients/new"
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          New client
        </Link>
      </div>

      {clients.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          Add a client to start creating deals.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {clients.map((client) => (
            <li
              key={client.id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3"
            >
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {client.name}
              </span>
              {client.company ? (
                <span className="text-sm text-zinc-500">{client.company}</span>
              ) : null}
              {client.contactEmail ? (
                <span className="ml-auto text-sm text-zinc-500">{client.contactEmail}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
