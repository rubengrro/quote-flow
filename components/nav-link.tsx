"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Route } from "next";

/**
 * One workspace navigation link that knows whether it is the section you are in.
 *
 * A section owns its subtree — `/deals/abc/quote` is still "Deals" — so the match is on the path
 * prefix, with an exact match for the roots that would otherwise swallow everything. This is the
 * only reason the header needs a client component: `usePathname` is the current location, and the
 * link is decoration over it, never a source of truth about anything commercial.
 */
export function NavLink({
  href,
  label,
  exact = false,
}: {
  href: Route;
  label: string;
  /** For a root like `/` that would otherwise prefix-match every page. */
  exact?: boolean;
}) {
  const pathname = usePathname();
  const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`shrink-0 rounded-md px-2 py-1 transition-colors ${
        active
          ? "bg-zinc-100 font-medium text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
          : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
      }`}
    >
      {label}
    </Link>
  );
}
