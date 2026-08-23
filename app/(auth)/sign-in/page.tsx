"use client";

import Link from "next/link";
import { useActionState } from "react";

import { signInAction } from "@/app/(auth)/actions";
import { FormError, SubmitButton, TextField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

export default function SignInPage() {
  const [state, action] = useActionState(signInAction, EMPTY_ACTION_STATE);

  return (
    <>
      <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Sign in</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">Access your workspace.</p>

      <form action={action} className="space-y-4">
        <FormError state={state} />
        <TextField name="email" label="Email" type="email" autoComplete="email" />
        <TextField
          name="password"
          label="Password"
          type="password"
          autoComplete="current-password"
        />
        <SubmitButton>Sign in</SubmitButton>
      </form>

      <p className="mt-6 text-sm text-zinc-500">
        No account?{" "}
        <Link href="/sign-up" className="font-medium text-zinc-900 underline dark:text-zinc-100">
          Create one
        </Link>
      </p>
    </>
  );
}
