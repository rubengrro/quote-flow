"use client";

import { useFormStatus } from "react-dom";

import type { ActionState } from "@/lib/form-state";

/** Exported so compact inline forms (the quote editor's rows) match the standard fields. */
export const CONTROL_CLASS =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 " +
  "outline-none placeholder:text-zinc-400 focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200 " +
  "dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-600 " +
  "dark:focus:border-zinc-500 dark:focus:ring-zinc-800";

const LABEL_CLASS = "block text-sm font-medium text-zinc-700 dark:text-zinc-300";

/**
 * A small secondary action that takes something away — revoking a link, removing a line, clearing
 * a logo. Kept visually distinct from the neutral ghost buttons beside it so "Remove" and "Save"
 * never read as the same weight of decision. Deleting a whole catalog record already looked like
 * this; these are the same gesture at a smaller scale.
 */
export const DANGER_BUTTON =
  "shrink-0 rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 " +
  "hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950";

function FieldShell({
  name,
  label,
  error,
  hint,
  children,
}: {
  name: string;
  label: string;
  error?: string | undefined;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={name} className={LABEL_CLASS}>
        {label}
      </label>
      {children}
      {hint && !error ? <p className="text-xs text-zinc-500">{hint}</p> : null}
      {error ? (
        <p className="text-xs text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function TextField({
  name,
  label,
  type = "text",
  defaultValue,
  placeholder,
  autoComplete,
  inputMode,
  hint,
  error,
}: {
  name: string;
  label: string;
  type?: "text" | "email" | "password" | "date" | "color";
  defaultValue?: string;
  placeholder?: string;
  autoComplete?: string;
  /** `"decimal"` for amounts: it keeps text semantics, so a typed comma still reaches the parser. */
  inputMode?: "decimal";
  hint?: string;
  error?: string | undefined;
}) {
  return (
    <FieldShell name={name} label={label} error={error} hint={hint}>
      <input
        id={name}
        name={name}
        type={type}
        defaultValue={defaultValue}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode={inputMode}
        aria-invalid={error ? true : undefined}
        className={CONTROL_CLASS}
      />
    </FieldShell>
  );
}

export function TextAreaField({
  name,
  label,
  defaultValue,
  placeholder,
  rows = 4,
  hint,
  error,
}: {
  name: string;
  label: string;
  defaultValue?: string;
  placeholder?: string;
  rows?: number;
  hint?: string;
  error?: string | undefined;
}) {
  return (
    <FieldShell name={name} label={label} error={error} hint={hint}>
      <textarea
        id={name}
        name={name}
        rows={rows}
        defaultValue={defaultValue}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        className={CONTROL_CLASS}
      />
    </FieldShell>
  );
}

export function SelectField({
  name,
  label,
  options,
  defaultValue,
  placeholder,
  hint,
  error,
}: {
  name: string;
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  defaultValue?: string;
  placeholder?: string;
  hint?: string;
  error?: string | undefined;
}) {
  return (
    <FieldShell name={name} label={label} error={error} hint={hint}>
      <select
        id={name}
        name={name}
        defaultValue={defaultValue ?? ""}
        aria-invalid={error ? true : undefined}
        className={CONTROL_CLASS}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function FormError({ state }: { state: ActionState }) {
  if (!state.formError) return null;
  return (
    <p
      role="alert"
      className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
    >
      {state.formError}
    </p>
  );
}

/** A one-time notice: shown plainly, and never styled as a failure. */
export function FormNotice({ state }: { state: ActionState }) {
  if (!state.notice) return null;
  return (
    <p
      role="status"
      className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm break-all text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
    >
      {state.notice}
    </p>
  );
}

export function SubmitButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="inline-flex items-center justify-center rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
    >
      {pending ? "Saving…" : children}
    </button>
  );
}
