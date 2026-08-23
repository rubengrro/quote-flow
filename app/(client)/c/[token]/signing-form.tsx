"use client";

import { useActionState } from "react";

import { FormError, SubmitButton, TextAreaField, TextField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import {
  requestContractChangesAction,
  signContractAction,
  submitSignedContractAction,
} from "./actions";

const CARD = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900";

/**
 * The signing action, as one explicit consequential act.
 *
 * `summary` names exactly what is being signed — this contract, this version, the quote it
 * formalizes — which PRODUCT.md §7 requires of a consequential client action. Nothing in this
 * form tells the server *what* is being signed: the token the client already holds is the only
 * thing that decides that.
 *
 * The email is prefilled from the client record for convenience and stays editable. Neither it
 * nor the name is verified, and the disclaimer says so rather than implying otherwise.
 */
export function ContractSigningForm({
  token,
  summary,
  confirmationStatement,
  defaultEmail,
}: {
  token: string;
  summary: string;
  confirmationStatement: string;
  defaultEmail: string;
}) {
  const [state, action] = useActionState(signContractAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} space-y-4`}>
      <div>
        <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Sign this contract</h2>
        <p className="mt-1 text-sm text-zinc-500">{summary}</p>
      </div>

      <input type="hidden" name="token" value={token} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField name="signerName" label="Full name" error={state.fieldErrors?.signerName} />
        <TextField
          name="signerEmail"
          label="Email"
          type="email"
          defaultValue={defaultEmail}
          error={state.fieldErrors?.signerEmail}
        />
      </div>

      <TextField
        name="signature"
        label="Signature"
        hint="Type your name as your signature."
        error={state.fieldErrors?.signature}
      />

      <div className="space-y-1.5">
        <label className="flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            name="confirm"
            value="yes"
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
            aria-invalid={state.fieldErrors?.confirm ? true : undefined}
          />
          <span>{confirmationStatement}</span>
        </label>
        {state.fieldErrors?.confirm ? (
          <p className="text-xs text-red-600 dark:text-red-400" role="alert">
            {state.fieldErrors.confirm}
          </p>
        ) : null}
      </div>

      <SubmitButton>Sign contract</SubmitButton>

      <p className="text-xs text-zinc-500">
        Signing here records your name, email, signature, and the time against this version of the
        contract. QuoteFlow does not verify your identity and makes no claim about the legal status
        of this signature.
      </p>
    </form>
  );
}

/**
 * Asking for a change, which is the only other thing a holder of this link can do.
 *
 * It says plainly what happens next: the freelancer answers with a new version. The client never
 * edits this document, and this form cannot — the message is the whole submission.
 */
export function ContractChangeRequestForm({ token }: { token: string }) {
  const [state, action] = useActionState(requestContractChangesAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} mt-4 space-y-4`}>
      <div>
        <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
          Need something changed?
        </h2>
        <p className="mt-1 text-sm text-zinc-500">
          Describe what you would like changed and this version will be sent back. You will
          receive a new version to review instead of this one.
        </p>
      </div>

      <input type="hidden" name="token" value={token} />
      <FormError state={state} />

      <TextAreaField
        name="message"
        label="What would you like changed?"
        rows={4}
        error={state.fieldErrors?.message}
      />

      <SubmitButton>Request changes</SubmitButton>
    </form>
  );
}

/**
 * The other way to sign: take the contract away, sign it however you normally would, and send it
 * back. The form says plainly that returning a file is not the end of it — the freelancer has to
 * confirm the document, which is what PRODUCT.md §11 requires before the work is agreed.
 */
export function SignedDocumentUploadForm({
  token,
  accept,
  supportedLabels,
  maxMegabytes,
}: {
  token: string;
  accept: string;
  supportedLabels: string;
  maxMegabytes: number;
}) {
  const [state, action] = useActionState(submitSignedContractAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className={`${CARD} mt-4 space-y-4`}>
      <div>
        <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
          Prefer to sign it yourself?
        </h2>
        <p className="mt-1 text-sm text-zinc-500">
          Download the contract, sign it however you normally do, and send the signed copy back
          here. It is not final until the sender has reviewed and confirmed it.
        </p>
      </div>

      <a
        href={`/c/${token}/download`}
        className="inline-flex items-center rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        Download the contract
      </a>

      <input type="hidden" name="token" value={token} />
      <FormError state={state} />

      <div className="space-y-1.5">
        <label
          htmlFor="document"
          className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
        >
          Signed copy
        </label>
        <input
          id="document"
          name="document"
          type="file"
          accept={accept}
          aria-invalid={state.fieldErrors?.document ? true : undefined}
          className="block w-full text-sm text-zinc-700 file:mr-3 file:rounded-md file:border file:border-zinc-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-zinc-700 dark:text-zinc-300 dark:file:border-zinc-700 dark:file:bg-zinc-900 dark:file:text-zinc-300"
        />
        <p className="text-xs text-zinc-500">
          {supportedLabels}, up to {maxMegabytes}MB.
        </p>
        {state.fieldErrors?.document ? (
          <p className="text-xs text-red-600 dark:text-red-400" role="alert">
            {state.fieldErrors.document}
          </p>
        ) : null}
      </div>

      <SubmitButton>Send signed copy</SubmitButton>
    </form>
  );
}
