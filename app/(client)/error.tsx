"use client";

/**
 * A failure on a client-facing page. It names no document and gives no reason: this boundary is
 * outside the trust boundary, and the visitor has been shown nothing yet.
 */
export default function ClientError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-6 text-center dark:border-zinc-800 dark:bg-zinc-900">
      <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
        This page could not be loaded
      </h1>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        Please try again. If it keeps happening, ask the person who sent you this link for a new
        one.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-4 inline-flex items-center rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        Try again
      </button>
    </div>
  );
}
