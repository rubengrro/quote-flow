/**
 * SOT: share expiration, share access key, unlock, client access control
 *
 * WHAT:
 * The two optional controls a freelancer may put on a client link — an expiry date and an access
 * key — and the unlock proof a client carries between requests once they have entered the key.
 *
 * WHY:
 * `lib/share-token.ts` already owns the credential's shape, extracted when a second boundary
 * needed it. This is the same story one level up: quote shares and contract shares now both need
 * expiry and key protection, and the *mechanism* is genuinely identical — the same key format, the
 * same hash, the same clock comparison, the same unlock proof. What is not identical stays where
 * it is: which table a token is looked up in, what a holder may then see, and what they may do.
 *
 * This is not a permissions framework. There are no roles, no scopes, and no policy objects — an
 * unlock proves one thing about one share, and every boundary still decides for itself what that
 * share opens.
 *
 * The key is never stored. A `scrypt` hash goes in the row, the plaintext is shown to the
 * freelancer once, and nothing can recover it afterwards — the same treatment a password gets, for
 * the same reason.
 *
 * The unlock proof binds the share *and its current key hash*, so regenerating a key silently
 * invalidates every proof issued against the old one. Revocation and expiry are not encoded in the
 * proof at all: they are re-read from the row on every request, so a client who unlocked an hour
 * ago is still refused the moment the freelancer revokes.
 *
 * WHERE:
 * `lib/data/quote-shares.ts` and `lib/data/contract-shares.ts` mint and verify with it; the client
 * routes carry the proof in a cookie whose name comes from `unlockCookieName`.
 */
import "server-only";

import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";

import { requireAuthSecret } from "./auth/secret";

// ---------------------------------------------------------------------------
// The access key
// ---------------------------------------------------------------------------

/**
 * Crockford-style base32 without the letters that are misread aloud or in handwriting (I, L, O, U).
 * A key is meant to be sent in a message or read down a phone line, so the alphabet matters.
 */
const KEY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Four groups of four: 16 characters, 5 bits each — 80 bits of entropy. */
const KEY_GROUPS = 4;
const KEY_GROUP_LENGTH = 4;

/**
 * A fresh access key, formatted for a human to copy.
 *
 * 80 bits is far beyond guessing: an attacker who already holds the 256-bit share token would
 * still face ~2^79 expected attempts, each costing a `scrypt` derivation on our side. That is the
 * compensating control this format rests on — it is deliberately not a short PIN, which would need
 * lockouts and attempt counters to be safe at all.
 */
export function mintAccessKey(): string {
  const groups: string[] = [];

  for (let group = 0; group < KEY_GROUPS; group += 1) {
    let chars = "";
    for (let index = 0; index < KEY_GROUP_LENGTH; index += 1) {
      // `randomInt` is CSPRNG-backed and unbiased across the alphabet's length.
      chars += KEY_ALPHABET[randomInt(KEY_ALPHABET.length)];
    }
    groups.push(chars);
  }

  return groups.join("-");
}

/**
 * Normalizes what a client typed: case, spaces, and dashes are presentation, not secret. Anything
 * outside the alphabet is dropped rather than rejected, so a mistyped character fails as a wrong
 * key rather than as a malformed one.
 */
export function normalizeAccessKey(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const SCHEME = "scrypt";

function derive(value: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(value, salt, KEY_LENGTH, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Hashes a key into a self-describing `scrypt:<salt>:<key>` string. The plaintext is not kept. */
export async function hashAccessKey(key: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const derived = await derive(normalizeAccessKey(key), salt);
  return `${SCHEME}:${salt.toString("base64")}:${derived.toString("base64")}`;
}

/** Returns false for anything unparseable rather than throwing: a bad hash must not open a share. */
export async function verifyAccessKey(key: string, stored: string): Promise<boolean> {
  const [scheme, saltPart, keyPart] = stored.split(":");
  if (scheme !== SCHEME || !saltPart || !keyPart) return false;

  const expected = Buffer.from(keyPart, "base64");
  if (expected.length !== KEY_LENGTH) return false;

  // Normalized on both sides, so a key typed with different spacing or case still verifies.
  const submitted = normalizeAccessKey(key);

  // A minted key is always exactly this long, so anything else cannot match whatever we derive —
  // and deriving it anyway would spend a full `scrypt` on input that is not even the right shape.
  // The length of a key is public (the form shows the format), so refusing early tells an attacker
  // nothing they could not read off the placeholder. It does not make guessing cheaper: a
  // correctly-shaped guess still costs a derivation, which is the case the entropy argument covers.
  if (submitted.length !== KEY_GROUPS * KEY_GROUP_LENGTH) return false;

  const actual = await derive(submitted, Buffer.from(saltPart, "base64"));
  return timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

/**
 * Whether a link has stopped working.
 *
 * Access expiry, not commercial expiry: PRODUCT.md §7 keeps those separate, and a quote whose
 * validity has lapsed is still *viewable* while an expired link opens nothing at all.
 */
export function isShareExpired(expiresAt: Date | null, now: Date): boolean {
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

// ---------------------------------------------------------------------------
// The unlock proof
// ---------------------------------------------------------------------------

/** How long one unlock lasts before the client is asked again. */
const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000;

function unlockSecret(): string {
  return requireAuthSecret();
}

function sign(shareId: string, keyHash: string, issuedAt: number): string {
  return createHmac("sha256", unlockSecret())
    .update(`${shareId}.${keyHash}.${issuedAt}`)
    .digest("base64url");
}

/**
 * The cookie a proof travels in.
 *
 * Named by a digest of the share id rather than the id itself, so a browser's cookie list says
 * nothing about which document is held. One cookie per share means unlocking one link never
 * unlocks another.
 */
export function unlockCookieName(shareId: string): string {
  const digest = createHmac("sha256", unlockSecret()).update(shareId).digest("hex");
  return `qf_unlock_${digest.slice(0, 24)}`;
}

/**
 * Issues a proof for one share.
 *
 * It carries no secret: it is an HMAC over the share, its *current* key hash, and the time it was
 * issued. Binding the hash is what makes regenerating a key invalidate every outstanding unlock,
 * without storing or revoking anything.
 */
export function mintUnlockToken(shareId: string, keyHash: string, now: Date): string {
  const issuedAt = now.getTime();
  return `${issuedAt}.${sign(shareId, keyHash, issuedAt)}`;
}

/** Verifies a proof against the share as it stands *now*. Anything unparseable is simply false. */
export function verifyUnlockToken(
  value: string | undefined,
  shareId: string,
  keyHash: string,
  now: Date,
): boolean {
  if (!value) return false;

  const [issuedPart, signature] = value.split(".");
  if (!issuedPart || !signature) return false;

  const issuedAt = Number(issuedPart);
  if (!Number.isSafeInteger(issuedAt)) return false;
  if (issuedAt > now.getTime() || now.getTime() - issuedAt > UNLOCK_TTL_MS) return false;

  const expected = Buffer.from(sign(shareId, keyHash, issuedAt));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** What a route needs to set the cookie, decided here so both boundaries set it identically. */
export type UnlockCookie = { name: string; value: string; maxAgeSeconds: number };

export function unlockCookie(shareId: string, keyHash: string, now: Date): UnlockCookie {
  return {
    name: unlockCookieName(shareId),
    value: mintUnlockToken(shareId, keyHash, now),
    maxAgeSeconds: UNLOCK_TTL_MS / 1000,
  };
}
