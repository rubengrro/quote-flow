import Link from "next/link";
import { notFound } from "next/navigation";

import { CHARGE_CATEGORIES } from "@/lib/charge-category";
import { getQuoteTemplate } from "@/lib/data/quote-templates";
import { listServices } from "@/lib/data/services";
import { appliesToCurrency, listTaxPresets } from "@/lib/data/tax-presets";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatMoney, formatPercent, formatQuantity } from "@/lib/money";
import { lineTotalMinor } from "@/lib/quote-totals";

import { deleteQuoteTemplateAction, removeTemplateChargeAction, removeTemplateItemAction } from "../actions";
import {
  AddTemplateChargeForm,
  AddTemplateChargeFromPresetForm,
  AddTemplateItemForm,
  AddTemplateItemFromServiceForm,
  QuoteTemplateForm,
} from "../template-forms";

const CARD = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";

const GHOST_BUTTON =
  "rounded-md border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 " +
  "hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800";

/**
 * The template editor.
 *
 * Deliberately not a quote editor: there is no client, no validity, no discount, no status, and no
 * totals card. A template holds content, and the quote it is applied to does the arithmetic.
 */
export default async function TemplatePage(props: PageProps<"/templates/[templateId]">) {
  const { templateId } = await props.params;
  const workspace = await requireWorkspace();

  // A template in another workspace is not found, not forbidden.
  const detail = await getQuoteTemplate(workspace.id, templateId);
  if (!detail) notFound();

  const { template, items, charges } = detail;
  const currency = template.currency;
  const money = (minor: number) => formatMoney(minor, currency);

  // Only catalog entries this template could actually use: its currency is fixed, and nothing
  // converts. A percentage preset applies to any currency.
  const [services, presets] = await Promise.all([
    listServices(workspace.id),
    listTaxPresets(workspace.id),
  ]);

  const serviceOptions = services
    .filter((service) => service.currency === currency)
    .map((service) => ({
      id: service.id,
      label: `${service.name} — ${formatMoney(service.unitPriceMinor, service.currency)}${
        service.unit ? ` / ${service.unit}` : ""
      }`,
    }));

  const presetOptions = presets
    .filter((preset) => appliesToCurrency(preset, currency))
    .map((preset) => ({
      id: preset.id,
      label: `${preset.label} — ${
        preset.kind === "percentage" ? formatPercent(preset.value) : money(preset.value)
      }`,
    }));

  return (
    <>
      <Link href="/templates" className="text-sm text-zinc-500 hover:text-zinc-900">
        ← Quote templates
      </Link>

      <h1 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
        {template.name}
      </h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        Priced in {currency}. Applying this copies its content into a draft quote, which then owns
        it — editing the template afterwards never changes a quote.
      </p>

      <section className={`${CARD} mb-6 p-4`}>
        <QuoteTemplateForm
          template={{
            id: template.id,
            name: template.name,
            title: template.title,
            summary: template.summary ?? "",
            timeline: template.timeline ?? "",
            terms: template.terms ?? "",
            currency: template.currency,
          }}
        />
      </section>

      <section className={`${CARD} mb-4 overflow-hidden`}>
        <div className="px-4 py-2">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Lines</h2>
        </div>

        {items.length === 0 ? (
          <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
            No lines yet.
          </p>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-baseline gap-3 border-t border-zinc-200 px-4 py-3 text-sm dark:border-zinc-800"
            >
              <span className="text-zinc-900 dark:text-zinc-100">
                {item.name}
                {item.description ? (
                  <span className="mt-0.5 block text-xs text-zinc-500">{item.description}</span>
                ) : null}
              </span>
              <span className="text-xs text-zinc-500">
                {formatQuantity(item.quantityThousandths)}
                {item.unit ? ` ${item.unit}` : ""} × {money(item.unitPriceMinor)}
              </span>
              <span className="ml-auto text-zinc-900 tabular-nums dark:text-zinc-100">
                {money(lineTotalMinor(item))}
              </span>
              <form action={removeTemplateItemAction}>
                <input type="hidden" name="templateId" value={template.id} />
                <input type="hidden" name="itemId" value={item.id} />
                <button type="submit" className={GHOST_BUTTON}>
                  Remove
                </button>
              </form>
            </div>
          ))
        )}
      </section>

      <div className="mb-6 space-y-4">
        <AddTemplateItemFromServiceForm
          templateId={template.id}
          services={serviceOptions}
          currency={currency}
        />
        <AddTemplateItemForm templateId={template.id} currency={currency} />
      </div>

      <section className={`${CARD} mb-4 overflow-hidden`}>
        <div className="px-4 py-2">
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Taxes and fees
          </h2>
        </div>

        {charges.length === 0 ? (
          <p className="border-t border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">
            None yet.
          </p>
        ) : (
          charges.map((charge) => (
            <div
              key={charge.id}
              className="flex flex-wrap items-center gap-3 border-t border-zinc-200 px-4 py-2.5 text-sm dark:border-zinc-800"
            >
              <span className="text-zinc-900 dark:text-zinc-100">{charge.label}</span>
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                {CHARGE_CATEGORIES[charge.category].label}
              </span>
              <span className="text-xs text-zinc-500">
                {charge.kind === "percentage" ? formatPercent(charge.value) : money(charge.value)}
              </span>
              <form action={removeTemplateChargeAction} className="ml-auto">
                <input type="hidden" name="templateId" value={template.id} />
                <input type="hidden" name="chargeId" value={charge.id} />
                <button type="submit" className={GHOST_BUTTON}>
                  Remove
                </button>
              </form>
            </div>
          ))
        )}
      </section>

      <div className="space-y-4">
        <AddTemplateChargeFromPresetForm
          templateId={template.id}
          presets={presetOptions}
          currency={currency}
        />
        <AddTemplateChargeForm templateId={template.id} currency={currency} />
      </div>

      <form
        action={deleteQuoteTemplateAction}
        className="mt-8 border-t border-zinc-200 pt-6 dark:border-zinc-800"
      >
        <input type="hidden" name="templateId" value={template.id} />
        <button
          type="submit"
          className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
        >
          Delete template
        </button>
        <p className="mt-2 text-xs text-zinc-500">
          Quotes already prepared from it are untouched.
        </p>
      </form>
    </>
  );
}
