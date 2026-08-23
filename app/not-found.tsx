import Link from "next/link";

/**
 * The one answer for everything that is not there.
 *
 * Both halves of the product land here, and the wording has to work for both without helping
 * either. A client-facing share link that is unknown, revoked, or expired is answered with 404
 * by design — the boundary must never say which — so this page cannot hint at a reason, name a
 * document, or confirm that anything exists. It says what the visitor can do and nothing more.
 */
export default function NotFound() {
  return (
    <div className="flex min-h-full flex-1 items-center justify-center bg-zinc-50 px-4 py-16 dark:bg-zinc-950">
      <div className="w-full max-w-md text-center">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          This page isn&rsquo;t available
        </h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          The address may be wrong, or the page may no longer be here. If someone sent you a link
          to a quote or a contract, ask them to send you a current one.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex items-center rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          Go to QuoteFlow
        </Link>
      </div>
    </div>
  );
}
