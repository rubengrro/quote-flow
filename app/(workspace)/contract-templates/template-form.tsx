"use client";

import Link from "next/link";
import { useActionState } from "react";

import { FormError, SubmitButton, TextAreaField, TextField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { createContractTemplateAction, updateContractTemplateAction } from "./actions";

export type ContractTemplateFormValues = {
  id: string;
  name: string;
  title: string;
  body: string;
};

/**
 * Name, client-facing title, and the agreement text.
 *
 * There is nothing commercial here on purpose: what a contract is worth comes from the accepted
 * quote it formalizes, and a template can neither carry that nor change it.
 */
export function ContractTemplateForm({ template }: { template?: ContractTemplateFormValues }) {
  const [state, action] = useActionState(
    template ? updateContractTemplateAction : createContractTemplateAction,
    EMPTY_ACTION_STATE,
  );

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      {template ? <input type="hidden" name="templateId" value={template.id} /> : null}

      <TextField
        name="name"
        label="Template name"
        defaultValue={template?.name}
        hint="For you — clients never see this."
        error={state.fieldErrors?.name}
      />

      <TextField
        name="title"
        label="Contract title"
        defaultValue={template?.title}
        hint="What the client will see the agreement called."
        error={state.fieldErrors?.title}
      />

      <TextAreaField
        name="body"
        label="Agreement"
        defaultValue={template?.body}
        rows={18}
        placeholder="Write the terms you reuse."
        hint="Plain text. No placeholders — edit the copy on each contract."
        error={state.fieldErrors?.body}
      />

      <div className="flex items-center gap-3">
        <SubmitButton>{template ? "Save" : "Create template"}</SubmitButton>
        <Link href="/contract-templates" className="text-sm text-zinc-500 hover:text-zinc-900">
          Cancel
        </Link>
      </div>
    </form>
  );
}
