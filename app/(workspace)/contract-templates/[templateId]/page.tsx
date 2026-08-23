import Link from "next/link";
import { notFound } from "next/navigation";

import { getContractTemplate } from "@/lib/data/contract-templates";
import { requireWorkspace } from "@/lib/data/workspace";

import { deleteContractTemplateAction } from "../actions";
import { ContractTemplateForm } from "../template-form";

export default async function ContractTemplatePage(
  props: PageProps<"/contract-templates/[templateId]">,
) {
  const { templateId } = await props.params;
  const workspace = await requireWorkspace();

  // A template in another workspace is not found, not forbidden.
  const template = await getContractTemplate(workspace.id, templateId);
  if (!template) notFound();

  return (
    <div className="max-w-2xl">
      <Link href="/contract-templates" className="text-sm text-zinc-500 hover:text-zinc-900">
        ← Contract templates
      </Link>

      <h1 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
        {template.name}
      </h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Changing this affects future contracts only. Agreements already drafted from it keep the
        text they were created with.
      </p>

      <ContractTemplateForm
        template={{
          id: template.id,
          name: template.name,
          title: template.title,
          body: template.body,
        }}
      />

      <form
        action={deleteContractTemplateAction}
        className="mt-8 border-t border-zinc-200 pt-6 dark:border-zinc-800"
      >
        <input type="hidden" name="templateId" value={template.id} />
        <button
          type="submit"
          className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
        >
          Delete template
        </button>
        <p className="mt-2 text-xs text-zinc-500">
          Contracts already drafted from it are untouched.
        </p>
      </form>
    </div>
  );
}
