/**
 * SOT: share token, client credential, token generation, token shape
 *
 * WHAT:
 * How a client-facing access token is minted and what a URL segment must look like before it is
 * used as one.
 *
 * WHY:
 * This is the credential itself, and its strength is the whole of why a share link can stand in
 * for an account. Quote shares and contract shares are separate boundaries with separate rules —
 * different tables, different lifecycles, different views — but a token weaker in one of them
 * would be a weakness in the product, not in one feature. Two real implementations now exist, so
 * the one thing they genuinely must agree on lives here.
 *
 * Deliberately *only* the credential's shape. Who may mint one, what a token opens, whether it is
 * still valid, and what the holder may see stay with each document's own boundary
 * (`lib/data/quote-shares.ts`, `lib/data/contract-shares.ts`). This is not a sharing framework
 * and must not grow into one.
 *
 * WHERE:
 * `lib/data/quote-shares.ts` and `lib/data/contract-shares.ts` mint tokens with `mintShareToken`
 * and bound an arbitrary URL segment with `looksLikeShareToken` before it reaches a query.
 */
import { randomBytes } from "node:crypto";

/**
 * 256 bits of randomness, URL-safe. Long enough that guessing is not a threat model, which is
 * what lets the token stand alone as the credential.
 */
const TOKEN_BYTES = 32;

/** Bounds a lookup by an arbitrary URL segment before it reaches the database. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function mintShareToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function looksLikeShareToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}
