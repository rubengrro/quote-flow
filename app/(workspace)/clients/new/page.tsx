"use client";

import Link from "next/link";
import { useActionState } from "react";

import { createClientAction } from "@/app/(workspace)/clients/actions";
import { FormError, SubmitButton, TextField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

export default function NewClientPage() {
  const [state, action] = useActionState(createClientAction, EMPTY_ACTION_STATE);

  return (
    <div className="max-w-lg">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">New client</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        A client belongs to this workspace and does not get a QuoteFlow account.
      </p>

      <form action={action} className="space-y-5">
        <FormError state={state} />
        <TextField name="name" label="Name" error={state.fieldErrors?.name} />
        <TextField
          name="company"
          label="Company"
          hint="Optional."
          error={state.fieldErrors?.company}
        />
        <TextField
          name="contactEmail"
          label="Contact email"
          type="email"
          hint="Optional."
          error={state.fieldErrors?.contactEmail}
        />

        <div className="flex items-center gap-3">
          <SubmitButton>Create client</SubmitButton>
          <Link href="/clients" className="text-sm text-zinc-500 hover:text-zinc-900">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
