"use server";

import { AuthError } from "next-auth";

import { signIn } from "@/auth";
import { registerUserWithWorkspace } from "@/lib/data/workspace";
import { looksLikeEmail, readField, type ActionState } from "@/lib/form-state";

const MIN_PASSWORD_LENGTH = 8;
const MAX_NAME_LENGTH = 120;

/** Passwords are used verbatim — unlike other fields they must not be trimmed. */
function readPassword(formData: FormData): string {
  const value = formData.get("password");
  return typeof value === "string" ? value : "";
}

export async function signInAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = readField(formData, "email").toLowerCase();
  const password = readPassword(formData);

  if (!email || !password) {
    return { formError: "Enter your email and password." };
  }

  try {
    await signIn("credentials", { email, password, redirectTo: "/deals" });
  } catch (error) {
    // Deliberately does not distinguish unknown email from wrong password.
    if (error instanceof AuthError) return { formError: "Invalid email or password." };
    // A successful sign-in redirects by throwing; that must reach the framework.
    throw error;
  }

  return {};
}

export async function signUpAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const name = readField(formData, "name");
  const email = readField(formData, "email").toLowerCase();
  const password = readPassword(formData);

  const fieldErrors: Record<string, string> = {};

  if (!name) fieldErrors.name = "Name is required.";
  else if (name.length > MAX_NAME_LENGTH) {
    fieldErrors.name = `Name must be ${MAX_NAME_LENGTH} characters or fewer.`;
  }

  if (!email) fieldErrors.email = "Email is required.";
  else if (!looksLikeEmail(email)) fieldErrors.email = "Enter a valid email address.";

  if (password.length < MIN_PASSWORD_LENGTH) {
    fieldErrors.password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  if (Object.keys(fieldErrors).length > 0) return { fieldErrors };

  const result = await registerUserWithWorkspace({ name, email, password });
  if (!result.ok) {
    return { fieldErrors: { email: "That email is already registered." } };
  }

  try {
    await signIn("credentials", { email, password, redirectTo: "/deals" });
  } catch (error) {
    if (error instanceof AuthError) {
      return { formError: "Your account was created. Please sign in." };
    }
    throw error;
  }

  return {};
}
