import "server-only";

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

function derive(password: string, salt: Buffer, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const SCHEME = "scrypt";

/**
 * Hashes a password into a self-describing `scrypt:<salt>:<key>` string, so the salt travels
 * with the hash and the scheme can be changed later without guessing how old rows were made.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(password, salt, KEY_LENGTH);
  return `${SCHEME}:${salt.toString("base64")}:${key.toString("base64")}`;
}

/**
 * A hash that no password matches, derived once from a random value the process never reveals.
 *
 * Sign-in used to return immediately when no account had the submitted address, and spend a full
 * `scrypt` derivation when one did — a timing difference that answers "does this person have a
 * QuoteFlow account?" for any address an attacker cares to try. Verifying against this instead
 * makes both paths cost the same work.
 *
 * The trade is deliberate and small: an attempt with an unknown address now costs a derivation
 * too. It was already reachable — anyone can register an address and then use it — so this widens
 * the expense very little, while removing an oracle over client and freelancer email addresses.
 * Bounding attempt *volume* is a separate concern and belongs at the edge; see `.env.example`.
 */
let decoy: Promise<string> | null = null;

export function decoyPasswordHash(): Promise<string> {
  decoy ??= hashPassword(randomBytes(32).toString("base64"));
  return decoy;
}

/** Returns false for anything unparseable rather than throwing: a bad hash must not sign anyone in. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltPart, keyPart] = stored.split(":");
  if (scheme !== SCHEME || !saltPart || !keyPart) return false;

  const expected = Buffer.from(keyPart, "base64");
  if (expected.length !== KEY_LENGTH) return false;

  const actual = await derive(password, Buffer.from(saltPart, "base64"), KEY_LENGTH);
  return timingSafeEqual(actual, expected);
}
