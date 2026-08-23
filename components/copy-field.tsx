"use client";

import { useRef, useState } from "react";

/**
 * A value the freelancer has to hand to someone else — today, a client share link.
 *
 * Reading a link out of a truncated `<code>` meant selecting text by hand, and the link is the
 * whole point of sending a quote. The value is rendered into a read-only input so it can always
 * be selected even where the clipboard API is unavailable (an insecure origin, a browser that
 * refuses), and the button falls back to selecting it rather than failing silently.
 */
export function CopyField({ value, label }: { value: string; label: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    const input = inputRef.current;
    input?.select();

    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // The selection above is the fallback: the value is highlighted, ready for a manual copy.
    }
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <input
        ref={inputRef}
        readOnly
        value={value}
        aria-label={label}
        onFocus={(event) => event.currentTarget.select()}
        className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 font-mono text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
      />
      <button
        type="button"
        onClick={copy}
        className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? "Link copied to the clipboard." : ""}
      </span>
    </div>
  );
}
