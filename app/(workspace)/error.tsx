"use client";

/**
 * An unexpected failure inside the workspace.
 *
 * It says what happened in the freelancer's terms and offers the one thing that helps — trying
 * again — without printing the error. `error.message` is a server-side detail, and this boundary
 * catches everything, including failures that touched other people's data.
 */
export default function WorkspaceError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
      <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
        Something went wrong
      </h1>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        This page could not be loaded. Nothing you were working on has been changed.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-4 inline-flex items-center rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
      >
        Try again
      </button>
    </div>
  );
}
