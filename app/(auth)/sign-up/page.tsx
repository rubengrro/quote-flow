"use client";

import Link from "next/link";
import { useActionState } from "react";

import { signUpAction } from "@/app/(auth)/actions";
import { FormError, SubmitButton, TextField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

export default function SignUpPage() {
  const [state, action] = useActionState(signUpAction, EMPTY_ACTION_STATE);

  return (
    <>
      <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Create account</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Your personal workspace is created with your account.
      </p>

      <form action={action} className="space-y-4">
        <FormError state={state} />
        <TextField
          name="name"
          label="Your name"
          autoComplete="name"
          error={state.fieldErrors?.name}
        />
        <TextField
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          error={state.fieldErrors?.email}
        />
        <TextField
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          hint="At least 8 characters."
          error={state.fieldErrors?.password}
        />
        <SubmitButton>Create account</SubmitButton>
      </form>

      <p className="mt-6 text-sm text-zinc-500">
        Already have an account?{" "}
        <Link href="/sign-in" className="font-medium text-zinc-900 underline dark:text-zinc-100">
          Sign in
        </Link>
      </p>
    </>
  );
}
