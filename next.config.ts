import type { NextConfig } from "next";

/**
 * Response headers every route sends.
 *
 * Deliberately short. Each of these is here because something in *this* application needs it, and
 * nothing is included because a checklist mentions it:
 *
 * - **Framing.** A client accepts a quote and signs a contract by clicking a button on a page
 *   reached by URL alone. Those are the product's two consequential actions, and an invisible
 *   iframe over them is exactly the attack that matters here. `frame-ancestors 'none'` is the
 *   modern control; `X-Frame-Options` says the same thing to anything that predates it. The
 *   application never frames itself, so nothing is lost.
 *
 * - **Referrer.** A share token *is* the credential and it lives in the path. Modern browsers
 *   already default to `strict-origin-when-cross-origin`, but a credential in a URL is not
 *   something to leave to a default: this pins it, so a cross-origin request carries the origin
 *   and never the token.
 *
 * - **Sniffing.** The binary routes already set this per response; setting it once means an HTML
 *   or JSON response cannot be re-interpreted either.
 *
 * - **Permissions.** QuoteFlow uses no device APIs at all, so denying them costs nothing and
 *   bounds what an injected script could reach.
 *
 * There is deliberately **no `script-src` or `style-src` policy**. Next.js emits inline bootstrap
 * scripts and the client-facing documents render branding through inline `style` attributes; a
 * real CSP for those needs per-request nonces through middleware, which is a change with its own
 * failure modes and belongs to a considered piece of work rather than to this one. A policy with
 * `'unsafe-inline'` in it would be worse than saying so plainly.
 *
 * There is also deliberately **no HSTS**. It is only correct once TLS terminates in front of this
 * process, and this repository does not know whether it does — sending it from an application
 * reachable over plain HTTP pins browsers to a scheme that does not answer. It belongs to the TLS
 * terminator, and `.env.example` says so.
 */
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

/**
 * Stored files may not be interpreted as anything.
 *
 * `default-src 'none'` means a document that somehow got past the type check can still fetch
 * nothing, and `sandbox` denies it scripts and forms. This has to live here rather than on the
 * responses themselves: a header set in this file *replaces* one a Route Handler sets under the
 * same key, so a stricter policy written next to `new Response(...)` would be silently discarded.
 * `lib/private-file.ts` sets the headers that are genuinely per-response — the type, the
 * disposition, and the cache policy — and says so.
 *
 * Every path below serves bytes from disk or a generator behind a credential. A new route that
 * does the same must be added here, which is the cost of the override rule above.
 */
const INERT_FILE_CSP = [
  { key: "Content-Security-Policy", value: "default-src 'none'; sandbox; frame-ancestors 'none'" },
];

const FILE_ROUTES = [
  "/q/:token/pdf",
  "/q/:token/logo",
  "/c/:token/download",
  "/c/:token/logo",
  "/deals/:dealId/quote/pdf",
  "/deals/:dealId/contract/pdf",
  "/deals/:dealId/contract/document/:submissionId",
  "/settings/branding/logo",
];

const nextConfig: NextConfig = {
  // Invalid internal `href` values become TypeScript errors instead of runtime 404s.
  typedRoutes: true,
  // Naming the framework and its version in every response helps nobody who is not enumerating.
  poweredByHeader: false,
  experimental: {
    serverActions: {
      // A returned signed contract is capped at 5MB (lib/contract-documents.ts). Server Actions
      // default to 1MB, and the raw multipart body carries some overhead above the file itself.
      //
      // This applies to *every* Server Action, including the unauthenticated ones a share token
      // reaches, so it is a ceiling rather than a control: bounding request volume at that size is
      // the reverse proxy's job, recorded in `.env.example` alongside the other deployment
      // requirements this repository cannot enforce for itself.
      bodySizeLimit: "6mb",
    },
  },
  headers() {
    // The file routes come last: a later entry overrides an earlier one for the same key, which
    // is how they get the stricter policy instead of the application-wide one.
    return Promise.resolve([
      { source: "/:path*", headers: SECURITY_HEADERS },
      ...FILE_ROUTES.map((source) => ({ source, headers: INERT_FILE_CSP })),
    ]);
  },
};

export default nextConfig;
