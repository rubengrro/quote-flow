import { requireWorkspace } from "@/lib/data/workspace";

import { ContractTemplateForm } from "../template-form";

export default async function NewContractTemplatePage() {
  // The page is guarded as well as the action: a signed-out visitor gets no form at all.
  await requireWorkspace();

  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
        New contract template
      </h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Applying it to a draft contract copies its title and text, which that contract then owns.
        The accepted quote a contract formalizes is never affected.
      </p>

      <ContractTemplateForm />
    </div>
  );
}
