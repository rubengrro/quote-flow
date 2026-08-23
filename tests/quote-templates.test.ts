/**
 * A quote template is a reusable starting point, not a parent.
 *
 * PRODUCT.md §5: templates "reduce repetitive preparation without controlling historical quotes
 * after they have been created". These tests pin that, and the rules around it:
 *
 *   - the catalog is workspace-scoped for every read and every write;
 *   - applying a template copies its title, lines, and taxes into a draft, which then owns them;
 *   - editing or deleting the template afterwards changes no quote, draft or sent;
 *   - content that came from a service or a preset is a snapshot twice over — nothing live is
 *     behind a quote line by the time a client sees it;
 *   - a template is priced in one currency and applies only there; nothing converts;
 *   - a sent version refuses a template exactly as it refuses a single line;
 *   - preparing a quote by hand still works, and the arithmetic is the existing one.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  addTemplateCharge,
  addTemplateChargeFromPreset,
  addTemplateItem,
  addTemplateItemFromService,
  createQuoteTemplate,
  deleteQuoteTemplate,
  getQuoteTemplate,
  listQuoteTemplates,
  parseQuoteTemplateInput,
  removeTemplateCharge,
  removeTemplateItem,
  updateQuoteTemplate,
} from "../lib/data/quote-templates.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  applyQuoteTemplate,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
  setQuoteContent,
  updateQuoteItem,
} from "../lib/data/quotes.ts";
import { createService, deleteService, updateService } from "../lib/data/services.ts";
import { createTaxPreset, deleteTaxPreset, updateTaxPreset } from "../lib/data/tax-presets.ts";
import type { CurrencyCode } from "../lib/currency.ts";
import { createWorkspace } from "./support.ts";

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");

const DESIGN = {
  name: "UI design",
  description: "Two rounds of revisions.",
  unitPriceMinor: 8000,
  currency: "EUR",
  unit: "hour",
} as const;

const VAT = {
  label: "VAT",
  category: "tax",
  kind: "percentage",
  value: 2100,
  currency: null,
} as const;

const RUSH = {
  label: "Rush fee",
  category: "fee",
  kind: "fixed",
  value: 5000,
  currency: "EUR",
} as const;

const CONTENT = {
  title: "Website project",
  summary: "Design and build a marketing site.",
  timeline: "Six weeks from kickoff.",
  terms: "50% up front, 50% on delivery.",
} as const;

const TEMPLATE = { name: "Website package", content: CONTENT, currency: "EUR" } as const;

let alice: string;
let bob: string;

/** A template holding one service-derived line and one preset-derived tax. */
async function furnishedTemplate(workspaceId: string, name: string) {
  const template = await createQuoteTemplate(workspaceId, { ...TEMPLATE, name });
  const service = await createService(workspaceId, DESIGN);
  const preset = await createTaxPreset(workspaceId, VAT);

  assert.deepEqual(await addTemplateItemFromService(workspaceId, template.id, service.id), {
    ok: true,
  });
  assert.deepEqual(await addTemplateChargeFromPreset(workspaceId, template.id, preset.id), {
    ok: true,
  });

  return { templateId: template.id, serviceId: service.id, presetId: preset.id };
}

/** A deal with an empty editable draft quote. */
async function draftQuote(workspaceId: string, name: string, currency: CurrencyCode = "EUR") {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: name,
    description: null,
    currency,
    contractRequired: false,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

function templateForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the template catalog", () => {
  it("creates, lists, edits, and deletes a template with its content", async () => {
    const prepared = await furnishedTemplate(alice, "CRUD");

    assert.ok((await listQuoteTemplates(alice)).some((row) => row.id === prepared.templateId));

    const detail = await getQuoteTemplate(alice, prepared.templateId);
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.charges.length, 1);

    assert.deepEqual(
      await updateQuoteTemplate(alice, prepared.templateId, {
        name: "Renamed",
        content: { ...CONTENT, title: "Renamed project" },
        currency: "EUR",
      }),
      { ok: true },
    );
    assert.equal((await getQuoteTemplate(alice, prepared.templateId))?.template.name, "Renamed");

    assert.deepEqual(await deleteQuoteTemplate(alice, prepared.templateId), { ok: true });
    assert.equal(await getQuoteTemplate(alice, prepared.templateId), null);
  });

  it("adds and removes content by hand", async () => {
    const template = await createQuoteTemplate(alice, { ...TEMPLATE, name: "By hand" });

    assert.deepEqual(
      await addTemplateItem(alice, template.id, {
        name: "Consulting",
        description: "Half-day workshop.",
        unit: "day",
        quantityThousandths: 500,
        unitPriceMinor: 60000,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await addTemplateCharge(alice, template.id, {
        label: "Handling",
        category: "fee",
        kind: "fixed",
        value: 1500,
      }),
      { ok: true },
    );

    const detail = await getQuoteTemplate(alice, template.id);
    assert.equal(detail?.items[0]?.name, "Consulting");
    assert.equal(detail?.items[0]?.unit, "day");
    assert.equal(detail?.charges[0]?.category, "fee");

    const itemId = detail?.items[0]?.id;
    const chargeId = detail?.charges[0]?.id;
    assert.ok(itemId && chargeId);
    assert.deepEqual(await removeTemplateItem(alice, itemId), { ok: true });
    assert.deepEqual(await removeTemplateCharge(alice, chargeId), { ok: true });

    const emptied = await getQuoteTemplate(alice, template.id);
    assert.equal(emptied?.items.length, 0);
    assert.equal(emptied?.charges.length, 0);
  });

  it("parses a submission, and refuses a bad one", () => {
    const parsed = parseQuoteTemplateInput(
      templateForm({
        name: "Package",
        title: "Website project",
        summary: "Design and build a marketing site.",
        currency: "EUR",
      }),
    );
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, {
      name: "Package",
      content: {
        title: "Website project",
        summary: "Design and build a marketing site.",
        timeline: null,
        terms: null,
      },
      currency: "EUR",
    });

    const incomplete: Record<string, string>[] = [
      { title: "Website project", currency: "EUR" },
      { name: "Package", currency: "EUR" },
      { name: "Package", title: "Website project" },
      { name: "Package", title: "Website project", currency: "XXX" },
    ];

    for (const fields of incomplete) {
      assert.equal(parseQuoteTemplateInput(templateForm(fields)).ok, false);
    }
  });

  it("keeps each workspace's templates to itself", async () => {
    const prepared = await furnishedTemplate(alice, "Alice's template");

    assert.equal(await getQuoteTemplate(bob, prepared.templateId), null);
    assert.deepEqual(await listQuoteTemplates(bob), []);
    assert.deepEqual(
      await updateQuoteTemplate(bob, prepared.templateId, { ...TEMPLATE, name: "Stolen" }),
      { ok: false, reason: "unknown-template" },
    );
    assert.deepEqual(await deleteQuoteTemplate(bob, prepared.templateId), {
      ok: false,
      reason: "unknown-template",
    });
    assert.equal(
      (await getQuoteTemplate(alice, prepared.templateId))?.template.name,
      "Alice's template",
    );
  });

  it("refuses catalog entries from another workspace, and other currencies", async () => {
    const template = await createQuoteTemplate(alice, { ...TEMPLATE, name: "Guarded" });
    const bobService = await createService(bob, { ...DESIGN, name: "Bob's design" });
    const bobPreset = await createTaxPreset(bob, VAT);
    const dollarService = await createService(alice, { ...DESIGN, currency: "USD" });
    const dollarFee = await createTaxPreset(alice, { ...RUSH, currency: "USD" });

    assert.deepEqual(await addTemplateItemFromService(alice, template.id, bobService.id), {
      ok: false,
      reason: "unknown-service",
    });
    assert.deepEqual(await addTemplateChargeFromPreset(alice, template.id, bobPreset.id), {
      ok: false,
      reason: "unknown-preset",
    });
    assert.deepEqual(await addTemplateItemFromService(alice, template.id, dollarService.id), {
      ok: false,
      reason: "currency-mismatch",
    });
    assert.deepEqual(await addTemplateChargeFromPreset(alice, template.id, dollarFee.id), {
      ok: false,
      reason: "currency-mismatch",
    });

    const detail = await getQuoteTemplate(alice, template.id);
    assert.equal(detail?.items.length, 0);
    assert.equal(detail?.charges.length, 0);
  });
});

describe("applying a template to a draft", () => {
  it("copies the title, the lines, and the taxes", async () => {
    const prepared = await furnishedTemplate(alice, "Applied");
    const quote = await draftQuote(alice, "Prepared from template");

    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: true,
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.version.title, "Website project");
    // The whole client-facing content comes across, not just the title.
    assert.equal(detail?.version.summary, "Design and build a marketing site.");
    assert.equal(detail?.version.timeline, "Six weeks from kickoff.");
    assert.equal(detail?.version.terms, "50% up front, 50% on delivery.");

    // The line carries the service's client-facing texts through two copies. Its catalog note is
    // not one of them: the services form promises that note is private, so neither hop copies it.
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.items[0]?.name, "UI design");
    assert.equal(detail?.items[0]?.description, null);
    assert.equal(detail?.items[0]?.unit, "hour");
    assert.equal(detail?.items[0]?.quantityThousandths, 1000);
    assert.equal(detail?.items[0]?.unitPriceMinor, 8000);

    // And the tax keeps its commercial category as well as its kind.
    assert.equal(detail?.charges.length, 1);
    assert.equal(detail?.charges[0]?.label, "VAT");
    assert.equal(detail?.charges[0]?.category, "tax");
    assert.equal(detail?.charges[0]?.kind, "percentage");
    assert.equal(detail?.charges[0]?.value, 2100);

    // The existing arithmetic, unchanged: 80.00 net, 21% VAT = 16.80.
    assert.equal(detail?.totals.netMinor, 8000);
    assert.equal(detail?.totals.chargesTotalMinor, 1680);
    assert.equal(detail?.totals.totalMinor, 9680);
  });

  it("leaves the copy freely editable and independent", async () => {
    const prepared = await furnishedTemplate(alice, "Editable after");
    const quote = await draftQuote(alice, "Then edited");
    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: true,
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    const copiedId = detail?.items[0]?.id;
    assert.ok(copiedId);

    // Copied content is ordinary quote content: it edits like anything else.
    assert.deepEqual(
      await updateQuoteItem(alice, copiedId, {
        name: "UI design — extended",
        description: null,
        unit: null,
        quantityThousandths: 2500,
        unitPriceMinor: 8000,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await addQuoteItem(alice, quote.versionId, {
        name: "Extra line",
        description: null,
        unit: null,
        quantityThousandths: 1000,
        unitPriceMinor: 2000,
      }),
      { ok: true },
    );

    const edited = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(edited?.items[0]?.name, "UI design — extended");
    assert.equal(edited?.items.length, 2);
    // 200.00 + 20.00 = 220.00 net, plus 21% = 266.20.
    assert.equal(edited?.totals.netMinor, 22000);
    assert.equal(edited?.totals.totalMinor, 26620);
  });

  it("refuses a draft that already carries content", async () => {
    const prepared = await furnishedTemplate(alice, "Not empty");

    // A line the freelancer wrote is enough to make this a merge rather than a start.
    const withLine = await draftQuote(alice, "Has a line");
    assert.deepEqual(
      await addQuoteItem(alice, withLine.versionId, {
        name: "Existing line",
        description: null,
        unit: null,
        quantityThousandths: 1000,
        unitPriceMinor: 2000,
      }),
      { ok: true },
    );
    assert.deepEqual(await applyQuoteTemplate(alice, withLine.versionId, prepared.templateId), {
      ok: false,
      reason: "not-initializable",
    });

    // So is a charge...
    const withCharge = await draftQuote(alice, "Has a charge");
    assert.deepEqual(
      await addQuoteCharge(alice, withCharge.versionId, {
        label: "Handling",
        category: "fee",
        kind: "fixed",
        value: 1500,
      }),
      { ok: true },
    );
    assert.deepEqual(await applyQuoteTemplate(alice, withCharge.versionId, prepared.templateId), {
      ok: false,
      reason: "not-initializable",
    });

    // ...and so is written commercial content, even with no lines at all.
    const withTerms = await draftQuote(alice, "Has terms");
    assert.deepEqual(
      await setQuoteContent(alice, withTerms.versionId, {
        title: "Mine",
        summary: null,
        timeline: null,
        terms: "Payment within 14 days.",
      }),
      { ok: true },
    );
    assert.deepEqual(await applyQuoteTemplate(alice, withTerms.versionId, prepared.templateId), {
      ok: false,
      reason: "not-initializable",
    });

    // Nothing was written in any of the three.
    assert.equal((await getQuoteForDeal(alice, withLine.dealId))?.items.length, 1);
    assert.equal((await getQuoteForDeal(alice, withCharge.dealId))?.charges.length, 1);
    assert.equal((await getQuoteForDeal(alice, withTerms.dealId))?.items.length, 0);
  });

  it("refuses a second application, so nothing is silently duplicated", async () => {
    const prepared = await furnishedTemplate(alice, "Twice");
    const quote = await draftQuote(alice, "Applied once");

    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: true,
    });
    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: false,
      reason: "not-initializable",
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.charges.length, 1);
    assert.equal(detail?.totals.totalMinor, 9680);
  });

  it("leaves the quote alone when the template is edited afterwards", async () => {
    const prepared = await furnishedTemplate(alice, "Edited later");
    const quote = await draftQuote(alice, "Untouched by edits");
    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: true,
    });

    // Change everything about the template: its title, its line, its tax.
    assert.deepEqual(
      await updateQuoteTemplate(alice, prepared.templateId, {
        name: "Different",
        content: {
          title: "Completely different title",
          summary: "Something else entirely.",
          timeline: null,
          terms: null,
        },
        currency: "EUR",
      }),
      { ok: true },
    );
    const templateDetail = await getQuoteTemplate(alice, prepared.templateId);
    const templateItemId = templateDetail?.items[0]?.id;
    const templateChargeId = templateDetail?.charges[0]?.id;
    assert.ok(templateItemId && templateChargeId);
    assert.deepEqual(await removeTemplateItem(alice, templateItemId), { ok: true });
    assert.deepEqual(await removeTemplateCharge(alice, templateChargeId), { ok: true });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.version.title, "Website project");
    assert.equal(detail?.version.summary, "Design and build a marketing site.");
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.charges.length, 1);
    assert.equal(detail?.totals.totalMinor, 9680);
  });

  it("leaves the quote alone when the template is deleted, before and after sending", async () => {
    const prepared = await furnishedTemplate(alice, "Deleted later");
    const draft = await draftQuote(alice, "Still a draft");
    const sent = await draftQuote(alice, "Already sent");

    assert.deepEqual(await applyQuoteTemplate(alice, draft.versionId, prepared.templateId), {
      ok: true,
    });
    assert.deepEqual(await applyQuoteTemplate(alice, sent.versionId, prepared.templateId), {
      ok: true,
    });
    assert.ok((await sendQuoteVersion(alice, sent.versionId, null, SENT_AT)).ok);

    assert.deepEqual(await deleteQuoteTemplate(alice, prepared.templateId), { ok: true });

    const draftDetail = await getQuoteForDeal(alice, draft.dealId);
    assert.equal(draftDetail?.items[0]?.name, "UI design");
    assert.equal(draftDetail?.totals.totalMinor, 9680);

    // The sent version reads its own stored snapshot, which never mentioned the template.
    const sentDetail = await getQuoteForDeal(alice, sent.dealId);
    assert.equal(sentDetail?.items[0]?.name, "UI design");
    assert.equal(sentDetail?.totals.totalMinor, 9680);
  });

  it("does not follow the service or preset the template content came from", async () => {
    const prepared = await furnishedTemplate(alice, "Two hops");
    const quote = await draftQuote(alice, "Independent of catalogs");
    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: true,
    });

    assert.deepEqual(
      await updateService(alice, prepared.serviceId, {
        name: "Something else entirely",
        description: null,
        unitPriceMinor: 99900,
        currency: "EUR",
        unit: null,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await updateTaxPreset(alice, prepared.presetId, { ...VAT, label: "Changed", value: 500 }),
      { ok: true },
    );
    assert.deepEqual(await deleteService(alice, prepared.serviceId), { ok: true });
    assert.deepEqual(await deleteTaxPreset(alice, prepared.presetId), { ok: true });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items[0]?.name, "UI design");
    assert.equal(detail?.items[0]?.unitPriceMinor, 8000);
    assert.equal(detail?.charges[0]?.label, "VAT");
    assert.equal(detail?.charges[0]?.value, 2100);
    assert.equal(detail?.totals.totalMinor, 9680);
  });

  it("refuses a template priced in another currency", async () => {
    const prepared = await furnishedTemplate(alice, "Euro template");
    const quote = await draftQuote(alice, "Dollar quote", "USD");

    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: false,
      reason: "currency-mismatch",
    });
    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items.length, 0);
    assert.equal(detail?.charges.length, 0);
  });

  it("refuses a template from another workspace", async () => {
    const prepared = await furnishedTemplate(bob, "Bob's template");
    const quote = await draftQuote(alice, "Alice's quote");

    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: false,
      reason: "unknown-template",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.items.length, 0);
  });

  it("refuses a quote version in another workspace", async () => {
    const prepared = await furnishedTemplate(bob, "Bob's own");
    const quote = await draftQuote(alice, "Not Bob's quote");

    assert.deepEqual(await applyQuoteTemplate(bob, quote.versionId, prepared.templateId), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.items.length, 0);
  });

  it("refuses a version that has been sent", async () => {
    const prepared = await furnishedTemplate(alice, "Too late");
    const quote = await draftQuote(alice, "Sent already");
    assert.deepEqual(
      await addQuoteItem(alice, quote.versionId, {
        name: "Something",
        description: null,
        unit: null,
        quantityThousandths: 1000,
        unitPriceMinor: 5000,
      }),
      { ok: true },
    );
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    assert.deepEqual(await applyQuoteTemplate(alice, quote.versionId, prepared.templateId), {
      ok: false,
      reason: "not-editable",
    });
    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.items[0]?.name, "Something");
  });
});

describe("preparing a quote without a template", () => {
  it("still works exactly as before", async () => {
    const quote = await draftQuote(alice, "By hand");

    assert.deepEqual(
      await addQuoteItem(alice, quote.versionId, {
        name: "Design",
        description: null,
        unit: null,
        quantityThousandths: 2500,
        unitPriceMinor: 8000,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await addQuoteCharge(alice, quote.versionId, {
        label: "VAT",
        category: "tax",
        kind: "percentage",
        value: 2100,
      }),
      { ok: true },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    // Every charge carries a category now, hand-written included, and the arithmetic is untouched.
    assert.equal(detail?.charges[0]?.category, "tax");
    assert.equal(detail?.totals.netMinor, 20000);
    assert.equal(detail?.totals.chargesTotalMinor, 4200);
    assert.equal(detail?.totals.totalMinor, 24200);
  });
});
