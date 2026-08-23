import Link from "next/link";

import { listClients } from "@/lib/data/clients";
import { requireWorkspace } from "@/lib/data/workspace";

import { NewDealForm } from "./new-deal-form";

export default async function NewDealPage() {
  const workspace = await requireWorkspace();
  // Only this workspace's clients are offered. Submitting any other id is rejected on write.
  const clients = await listClients(workspace.id);

  return (
    <div className="max-w-lg">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">New deal</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        One commercial opportunity with one client. Its currency is fixed when the deal is
        created.
      </p>

      {clients.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-10 text-center text-sm text-zinc-500 dark:border-zinc-700">
          You need a client first.{" "}
          <Link href="/clients/new" className="font-medium text-zinc-900 underline dark:text-zinc-100">
            Add a client
          </Link>
        </p>
      ) : (
        <NewDealForm
          clients={clients.map(({ id, name }) => ({ id, name }))}
          defaultCurrency={workspace.defaultCurrency}
        />
      )}
    </div>
  );
}
