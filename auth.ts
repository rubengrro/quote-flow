import { eq } from "drizzle-orm";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";

import { decoyPasswordHash, verifyPassword } from "./lib/auth/password";
import { requireAuthSecret } from "./lib/auth/secret";
import { db } from "./lib/db";
import { users } from "./lib/db/schema";

/**
 * Auth.js answers "who is this?" only. It never carries workspace identity: the session holds
 * a user id, and `lib/data/workspace.ts` resolves the workspace from the database on every
 * request. Nothing about ownership is stored in a cookie.
 *
 * Sessions are JWT-based because Auth.js does not support database sessions with the
 * Credentials provider.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  pages: { signIn: "/sign-in" },
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      // Credentials arrive as unknown values from an untrusted request body.
      authorize: async (credentials) => {
        // Auth.js accepts any non-empty secret, which would sign forgeable sessions. Checked here
        // so a placeholder value fails sign-in loudly instead of working insecurely.
        requireAuthSecret();

        const email =
          typeof credentials.email === "string" ? credentials.email.trim().toLowerCase() : "";
        const password = typeof credentials.password === "string" ? credentials.password : "";
        if (!email || !password) return null;

        const user = (
          await db.select().from(users).where(eq(users.email, email)).limit(1)
        ).at(0);

        // An unknown address is verified against a decoy, so the response takes the same work as
        // a known one and the timing says nothing about who has an account.
        if (!user) {
          await verifyPassword(password, await decoyPasswordHash());
          return null;
        }

        if (!(await verifyPassword(password, user.passwordHash))) return null;

        // Only non-sensitive fields — this object becomes the JWT payload.
        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  ],
  callbacks: {
    // The default JWT session exposes name/email/image but not the user id, and the id is what
    // every workspace lookup starts from.
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
});
