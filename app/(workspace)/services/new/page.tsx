import { requireWorkspace } from "@/lib/data/workspace";

import { ServiceForm } from "../service-form";

export default async function NewServicePage() {
  // The page is guarded as well as the action: a signed-out visitor gets no form at all.
  const workspace = await requireWorkspace();

  return (
    <div className="max-w-lg">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">New service</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        A reusable starting point. Adding it to a quote copies its name and price onto a line you
        can then edit — the quote never follows this record afterwards.
      </p>

      <ServiceForm defaultCurrency={workspace.defaultCurrency} />
    </div>
  );
}
