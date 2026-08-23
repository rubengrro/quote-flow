import Link from "next/link";

import { signOut } from "@/auth";
import { NavLink } from "@/components/nav-link";
import { countUnreadNotifications } from "@/lib/data/notifications";
import { requireWorkspace } from "@/lib/data/workspace";

/**
 * Everything under this layout is inside the private workspace. `requireWorkspace` runs before
 * any child renders and redirects anonymous visitors to sign-in, but it is not the only guard:
 * each page resolves the workspace itself, because a layout does not protect Server Actions or
 * a page rendered through a direct request.
 *
 * The navigation is in two tiers because the product has two kinds of screen: the commercial
 * work (a dashboard, deals, the clients they belong to) and the reusable material a freelancer
 * sets up once and draws on. Flattening the two into one row of eight links gave equal weight to
 * "Deals" and "Contract templates" and overflowed the header on a narrow screen.
 */
export default async function WorkspaceLayout(props: LayoutProps<"/">) {
  const workspace = await requireWorkspace();
  const unread = await countUnreadNotifications(workspace.id);

  return (
    <div className="flex min-h-full flex-1 flex-col bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <Link
            href="/dashboard"
            className="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
          >
            QuoteFlow
          </Link>

          <nav aria-label="Main" className="-mx-1 flex items-center gap-1 overflow-x-auto px-1 text-sm">
            <NavLink href="/dashboard" label="Dashboard" />
            <NavLink href="/deals" label="Deals" />
            <NavLink href="/clients" label="Clients" />
          </nav>

          <div className="ml-auto flex items-center gap-4 text-sm">
            {/* What clients have done and the freelancer has not yet seen. */}
            <Link
              href="/notifications"
              className="relative shrink-0 text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              Notifications
              {unread > 0 ? (
                <span className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-zinc-900 px-1.5 py-0.5 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-900">
                  {unread > 99 ? "99+" : unread}
                </span>
              ) : null}
            </Link>
            <span className="hidden text-zinc-500 sm:inline">{workspace.name}</span>
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/sign-in" });
              }}
            >
              <button
                type="submit"
                className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>

        <div className="border-t border-zinc-100 dark:border-zinc-800">
          <nav
            aria-label="Reusable setup"
            className="mx-auto flex max-w-5xl items-center gap-1 overflow-x-auto px-3 py-1.5 text-xs sm:px-5"
          >
            <span className="shrink-0 px-1 tracking-wide text-zinc-400 uppercase">Library</span>
            <NavLink href="/services" label="Services" />
            <NavLink href="/taxes" label="Taxes and fees" />
            <NavLink href="/templates" label="Quote templates" />
            <NavLink href="/contract-templates" label="Contract templates" />
            <span className="ml-auto flex shrink-0 items-center">
              <NavLink href="/settings" label="Settings" />
            </span>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">{props.children}</main>
    </div>
  );
}
