import { requireWorkspace } from "@/lib/data/workspace";

import { QuoteTemplateForm } from "../template-forms";

export default async function NewTemplatePage() {
  // The page is guarded as well as the action: a signed-out visitor gets no form at all.
  const workspace = await requireWorkspace();

  return (
    <div className="max-w-lg">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">New quote template</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Name it, give it the title a client would read, and pick the currency its content is priced
        in. You can add lines and taxes next.
      </p>

      <QuoteTemplateForm defaultCurrency={workspace.defaultCurrency} />
    </div>
  );
}
