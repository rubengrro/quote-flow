import Link from "next/link";
import { notFound } from "next/navigation";

import { getService } from "@/lib/data/services";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatMinorAsDecimal } from "@/lib/money";

import { deleteServiceAction } from "../actions";
import { ServiceForm } from "../service-form";

export default async function ServicePage(props: PageProps<"/services/[serviceId]">) {
  const { serviceId } = await props.params;
  const workspace = await requireWorkspace();

  // A service in another workspace is not found, not forbidden.
  const service = await getService(workspace.id, serviceId);
  if (!service) notFound();

  return (
    <div className="max-w-lg">
      <Link href="/services" className="text-sm text-zinc-500 hover:text-zinc-900">
        ← Services
      </Link>

      <h1 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
        {service.name}
      </h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Changing this affects future quotes only. Lines already copied from it keep the wording and
        the price they were created with.
      </p>

      <ServiceForm
        service={{
          id: service.id,
          name: service.name,
          description: service.description ?? "",
          // Formatted through the money Source of Truth, so the form round-trips exactly.
          unitPrice: formatMinorAsDecimal(service.unitPriceMinor, service.currency),
          currency: service.currency,
          unit: service.unit ?? "",
        }}
      />

      <form action={deleteServiceAction} className="mt-8 border-t border-zinc-200 pt-6 dark:border-zinc-800">
        <input type="hidden" name="serviceId" value={service.id} />
        <button
          type="submit"
          className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
        >
          Delete service
        </button>
        <p className="mt-2 text-xs text-zinc-500">
          Removing it from your catalog. Quotes that already use it are untouched.
        </p>
      </form>
    </div>
  );
}
