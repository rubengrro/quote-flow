import Link from "next/link";

import { requireWorkspace } from "@/lib/data/workspace";
import { supportedTimezones } from "@/lib/timezone";

import { WorkspaceSettingsForm } from "./settings-form";

const CARD = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900";

/**
 * Workspace settings: the preferences that belong to the business rather than to the person
 * signed in. Branding has its own page, and stays there.
 */
export default async function SettingsPage() {
  const workspace = await requireWorkspace();

  return (
    <div className="max-w-lg">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Settings</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Preferences for {workspace.name}. Both apply from now on — nothing you have already sent,
        signed, or closed is changed by either.
      </p>

      <section className={`${CARD} mb-6`}>
        <WorkspaceSettingsForm
          settings={{
            timezone: workspace.timezone,
            defaultCurrency: workspace.defaultCurrency,
          }}
          timezones={supportedTimezones()}
        />
      </section>

      <section className={CARD}>
        <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Branding</h2>
        <p className="mt-1 text-sm text-zinc-500">
          Your business identity on client-facing quotes and contracts.
        </p>
        <Link
          href="/settings/branding"
          className="mt-3 inline-block rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Open branding
        </Link>
      </section>
    </div>
  );
}
