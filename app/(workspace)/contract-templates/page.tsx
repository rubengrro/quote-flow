import Link from "next/link";

import { listContractTemplates } from "@/lib/data/contract-templates";
import { requireWorkspace } from "@/lib/data/workspace";

/**
 * The reusable contract templates.
 *
 * A starting point for drafting an agreement, never a parent of the contracts made from it:
 * applying one copies its text, and the contract version owns the copy from that moment.
 */
export default async function ContractTemplatesPage() {
  const workspace = await requireWorkspace();
  const templates = await listContractTemplates(workspace.id);

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            Contract templates
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            {templates.length === 0
              ? "No contract templates yet."
              : `${templates.length} template${templates.length === 1 ? "" : "s"}. Applying one copies its text — later edits never change an existing contract.`}
          </p>
        </div>
        <Link
          href="/contract-templates/new"
          className="shrink-0 rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          New template
        </Link>
      </div>

      {templates.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          Write the agreement you send most often once, then start from it every time.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {templates.map((template) => (
            <li key={template.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {template.name}
              </span>
              <span className="text-xs text-zinc-500">{template.title}</span>
              <Link
                href={`/contract-templates/${template.id}`}
                className="ml-auto rounded-md border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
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
