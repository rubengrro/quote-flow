"use client";

import { useActionState } from "react";

import { FormError, SubmitButton, TextField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { unlockContractShareAction } from "./actions";

/**
 * The unlock step.
 *
 * Nothing about the document is on this page — not its title, not who sent it, not whether it even
 * exists. A wrong key and an unknown link are answered the same way, so this form cannot be used
 * to find out which links are real.
 *
 * The key travels in a POST body, never in the URL: a link with a key in its query string would
 * end up in browser history, referrers, and server logs.
 */
export function ContractUnlockForm({ token }: { token: string }) {
  const [state, action] = useActionState(unlockContractShareAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="mx-auto mt-16 max-w-sm space-y-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
      <div>
        <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          This link is protected
        </h1>
        <p className="mt-1 text-sm text-zinc-500">
          Enter the access key you were given to open it.
        </p>
      </div>

      <input type="hidden" name="token" value={token} />
      <FormError state={state} />

      <TextField
        name="accessKey"
        label="Access key"
        placeholder="XXXX-XXXX-XXXX-XXXX"
        error={state.fieldErrors?.accessKey}
      />

      <SubmitButton>Unlock</SubmitButton>
    </form>
  );
}
