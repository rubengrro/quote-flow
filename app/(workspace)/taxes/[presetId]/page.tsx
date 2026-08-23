import Link from "next/link";
import { notFound } from "next/navigation";

import { getTaxPreset } from "@/lib/data/tax-presets";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatMinorAsDecimal, formatPercentValue } from "@/lib/money";

import { deleteTaxPresetAction } from "../actions";
import { TaxPresetForm } from "../tax-preset-form";

export default async function TaxPresetPage(props: PageProps<"/taxes/[presetId]">) {
  const { presetId } = await props.params;
  const workspace = await requireWorkspace();

  // A preset in another workspace is not found, not forbidden.
  const preset = await getTaxPreset(workspace.id, presetId);
  if (!preset) notFound();

  return (
    <div className="max-w-lg">
      <Link href="/taxes" className="text-sm text-zinc-500 hover:text-zinc-900">
        ← Taxes and fees
      </Link>

      <h1 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
        {preset.label}
      </h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Changing this affects future quotes only. Charges already copied from it keep the name and
        the value they were created with.
      </p>

      <TaxPresetForm
        preset={{
          id: preset.id,
          label: preset.label,
          kind: preset.kind,
          // Formatted through the money Source of Truth, so the form round-trips exactly.
          value:
            preset.kind === "percentage"
              ? formatPercentValue(preset.value)
              : preset.currency
                ? formatMinorAsDecimal(preset.value, preset.currency)
                : "",
          currency: preset.currency ?? "",
        }}
      />

      <form action={deleteTaxPresetAction} className="mt-8 border-t border-zinc-200 pt-6 dark:border-zinc-800">
        <input type="hidden" name="presetId" value={preset.id} />
        <button
          type="submit"
          className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
        >
          Delete
        </button>
        <p className="mt-2 text-xs text-zinc-500">
          Removing it from your catalog. Quotes that already use it are untouched.
        </p>
      </form>
    </div>
  );
}
