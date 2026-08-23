import "server-only";

/**
 * SOT: AUTH_SECRET, application secret, secret validation
 *
 * WHAT:
 * The one application secret, and what counts as an acceptable value for it.
 *
 * WHY:
 * `AUTH_SECRET` signs two different things: the session cookie, through Auth.js, and the share
 * unlock proof in `lib/share-access.ts`. Auth.js already refuses to run without one — but it
 * accepts *any* non-empty string, so `AUTH_SECRET=changeme` produces a working sign-in whose
 * sessions anyone can forge, and a working unlock proof anyone can mint for a key-protected
 * share. A secret that is present but guessable is the failure this file exists to prevent, and
 * it is not one that shows up as an error anywhere else.
 *
 * Checked on use rather than at module load, so a build without the secret still builds — the
 * value is only needed to serve a request, and failing at the request is what keeps the check
 * from becoming a reason to bake a secret into an image.
 *
 * Rotating the value invalidates every session *and* every outstanding share unlock at once, by
 * design: both are signed with it, and neither is stored server-side. Clients keep their links —
 * a protected one simply asks for its key again.
 *
 * WHERE:
 * `auth.ts` calls it before verifying a password; `lib/share-access.ts` calls it before signing or
 * checking an unlock proof.
 */

/**
 * 32 characters, which is what the generator in `.env.example` produces (32 random bytes, base64).
 * Long enough that the check rejects a placeholder rather than pretending to measure entropy — a
 * length test cannot tell a strong secret from a weak one, only an obviously unserious one from
 * the rest.
 */
const MIN_LENGTH = 32;

export function requireAuthSecret(): string {
  const secret = process.env.AUTH_SECRET;

  if (!secret) {
    throw new Error(
      "AUTH_SECRET is not set. It signs session cookies and share unlock proofs; see .env.example.",
    );
  }

  if (secret.length < MIN_LENGTH) {
    throw new Error(
      `AUTH_SECRET is shorter than ${MIN_LENGTH} characters. Generate one with: ` +
        `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`,
    );
  }

  return secret;
}
