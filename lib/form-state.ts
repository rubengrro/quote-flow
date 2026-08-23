/**
 * Shared shapes for form submissions, so every form and every parser reports problems the
 * same way instead of inventing its own result convention.
 */

export type FieldErrors = Record<string, string>;

/** What a Server Action hands back to `useActionState`. */
export type ActionState = {
  formError?: string;
  fieldErrors?: FieldErrors;
  /**
   * Something that went right and must be read now — a generated access key, shown once because
   * only its hash is stored. Not an error, and never rendered as one.
   */
  notice?: string;
};

export const EMPTY_ACTION_STATE: ActionState = {};

/** What a parser returns at the trust boundary: validated input, or the reasons it was rejected. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; fieldErrors: FieldErrors };

/** Reads a form field without assuming it is present or a string. */
export function readField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** A shape check, not proof the address exists or is deliverable. */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
