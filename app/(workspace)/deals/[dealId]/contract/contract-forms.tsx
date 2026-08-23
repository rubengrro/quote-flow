"use client";

import { useActionState } from "react";

import {
  FormError,
  FormNotice,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import Link from "next/link";

import {
  applyContractTemplateAction,
  confirmSignedDocumentAction,
  createContractShareAction,
  regenerateContractShareKeyAction,
  createContractAction,
  createContractRevisionAction,
  saveContractDraftAction,
  sendContractAction,
} from "./actions";

/** Starts the contract for a deal whose quote the client has accepted. */
export function CreateContractForm({ dealId }: { dealId: string }) {
  const [state, action] = useActionState(createContractAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-3 space-y-3">
      <FormError state={state} />
      <input type="hidden" name="dealId" value={dealId} />
      <SubmitButton>Create contract</SubmitButton>
    </form>
  );
}

/**
 * The whole of the draft: what the client will read it as, and what it says. The accepted quote
 * it formalizes is not editable here — it is what caused this contract to exist.
 */
export function ContractDraftForm({
  dealId,
  title,
  body,
}: {
  dealId: string;
  title: string;
  body: string;
}) {
  const [state, action] = useActionState(saveContractDraftAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      <FormNotice state={state} />
      <input type="hidden" name="dealId" value={dealId} />

      <TextField
        name="title"
        label="Title"
        defaultValue={title}
        hint="What the client will see this agreement called."
        error={state.fieldErrors?.title}
      />

      <TextAreaField
        name="body"
        label="Agreement"
        defaultValue={body}
        rows={18}
        placeholder="Write the terms of the agreement."
        hint="Plain text. Saved as a draft until you send it."
        error={state.fieldErrors?.body}
      />

      <SubmitButton>Save draft</SubmitButton>
    </form>
  );
}

/**
 * Sending freezes this version: PRODUCT.md §11 makes a sent contract history, so the form says
 * what it is about to do rather than presenting itself as an ordinary save.
 */
export function SendContractForm({ dealId }: { dealId: string }) {
  const [state, action] = useActionState(sendContractAction, EMPTY_ACTION_STATE);

  return (
    <form
      action={action}
      className="space-y-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Send to client</h2>
      <p className="text-xs text-zinc-500">
        Sending records this version as it stands. It can no longer be edited afterwards, and you
        open a private link for the client separately.
      </p>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />
      <SubmitButton>Send contract</SubmitButton>
    </form>
  );
}

/**
 * The one way to act on a change request: start the next version. The current version is left
 * exactly as the client saw it, which is why this creates rather than edits.
 */
export function CreateContractRevisionForm({
  dealId,
  nextVersionNumber,
}: {
  dealId: string;
  nextVersionNumber: number;
}) {
  const [state, action] = useActionState(createContractRevisionAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-3 space-y-3">
      <FormError state={state} />
      <input type="hidden" name="dealId" value={dealId} />
      <SubmitButton>Start version {nextVersionNumber}</SubmitButton>
      <p className="text-xs text-zinc-500">
        Copies this version&rsquo;s title, agreement text, and the accepted quote it formalizes
        into a new draft. This version stays exactly as the client saw it, with its own link.
      </p>
    </form>
  );
}

/**
 * Confirming a returned document. Deliberately its own explicit act: PRODUCT.md §11 requires the
 * freelancer to review what came back before the deal is won, so this is never automatic and the
 * button says what it settles.
 */
export function ConfirmSignedDocumentForm({ submissionId }: { submissionId: string }) {
  const [state, action] = useActionState(confirmSignedDocumentAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-2 space-y-2">
      <FormError state={state} />
      <input type="hidden" name="submissionId" value={submissionId} />
      <SubmitButton>Confirm this is the signed contract</SubmitButton>
      <p className="text-xs text-zinc-500">
        Confirming completes the contract and marks the deal won. QuoteFlow does not check the
        file — this is your judgement.
      </p>
    </form>
  );
}

/** One template as the picker offers it. */
export type ContractTemplateOption = { id: string; label: string };

/**
 * Starts this draft from a template.
 *
 * Offered only while the draft is still unwritten: applying is initialization, so a contract whose
 * agreement has already been drafted refuses rather than silently replacing it.
 */
export function ApplyContractTemplateForm({
  dealId,
  templates,
}: {
  dealId: string;
  templates: ContractTemplateOption[];
}) {
  const [state, action] = useActionState(applyContractTemplateAction, EMPTY_ACTION_STATE);

  return (
    <form
      action={action}
      className="space-y-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
        Start from a template
      </h2>
      <input type="hidden" name="dealId" value={dealId} />
      <FormError state={state} />

      {templates.length === 0 ? (
        <p className="text-sm text-zinc-500">
          No contract templates yet.{" "}
          <Link
            href="/contract-templates/new"
            className="font-medium text-zinc-900 underline dark:text-zinc-100"
          >
            Create one
          </Link>
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <SelectField
            name="templateId"
            label="Template"
            placeholder="Select a template"
            options={templates.map((template) => ({
              value: template.id,
              label: template.label,
            }))}
            hint="Copies the title and agreement text. Everything stays editable, and the accepted quote is untouched."
            error={state.fieldErrors?.templateId}
          />
          <SubmitButton>Apply</SubmitButton>
        </div>
      )}
    </form>
  );
}

/** Opens a client link on this contract, with the two optional controls on it. */
export function CreateContractShareForm({ dealId }: { dealId: string }) {
  const [state, action] = useActionState(createContractShareAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mt-3 space-y-3">
      <FormError state={state} />
      <FormNotice state={state} />
      <input type="hidden" name="dealId" value={dealId} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_auto_auto] sm:items-end">
        <TextField
          name="expiresAt"
          label="Link expires"
          type="date"
          hint="Optional."
          error={state.fieldErrors?.expiresAt}
        />

        <label className="flex items-center gap-2 pb-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            name="protect"
            value="yes"
            className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
          />
          <span>Require an access key</span>
        </label>

        <div className="pb-1">
          <SubmitButton>Create link</SubmitButton>
        </div>
      </div>
    </form>
  );
}

/** Replaces a contract link's access key. The old key stops working immediately. */
export function RegenerateContractShareKeyForm({ shareId }: { shareId: string }) {
  const [state, action] = useActionState(regenerateContractShareKeyAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-2">
      <FormError state={state} />
      <FormNotice state={state} />
      <input type="hidden" name="shareId" value={shareId} />
      <button
        type="submit"
        className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        New key
      </button>
    </form>
  );
}
