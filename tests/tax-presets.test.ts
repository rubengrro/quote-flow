/**
 * A reusable tax or fee is a starting point, not a live reference — the same rule as a service,
 * on the side of the quote that moves the totals.
 *
 * These tests pin what must hold:
 *
 *   - the catalog is workspace-scoped for every read and every write;
 *   - a percentage carries no currency and applies anywhere; a fixed amount carries one and
 *     applies only there, because nothing converts;
 *   - applying a preset copies its label, kind, and value, and the charge keeps no reference;
 *   - editing or deleting the preset afterwards moves no charge and no total, sent or draft;
 *   - the arithmetic is the existing one: percentages on the post-discount net, taxes out of the
 *     service value, fixed amounts in the quote's minor units;
 *   - custom charges keep working unchanged.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  addQuoteCharge,
  addQuoteChargeFromPreset,
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
  setQuoteDiscount,
} from "../lib/data/quotes.ts";
import {
  appliesToCurrency,
  createTaxPreset,
  deleteTaxPreset,
  getTaxPreset,
  listTaxPresets,
  parseTaxPresetInput,
  updateTaxPreset,
} from "../lib/data/tax-presets.ts";
import type { CurrencyCode } from "../lib/currency.ts";
import { createWorkspace } from "./support.ts";

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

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

let alice: string;
let bob: string;

/** A deal with an editable draft quote holding one 200.00 line. */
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
  assert.deepEqual(await addQuoteItem(workspaceId, quote.version.id, ITEM), { ok: true });

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

function presetForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the tax and fee catalog", () => {
  it("creates, lists, edits, and removes a preset", async () => {
    const created = await createTaxPreset(alice, VAT);
    assert.equal(created.workspaceId, alice);
    assert.equal(created.kind, "percentage");
    assert.equal(created.value, 2100);
    assert.equal(created.currency, null);

    assert.ok((await listTaxPresets(alice)).some((preset) => preset.id === created.id));

    assert.deepEqual(await updateTaxPreset(alice, created.id, { ...VAT, value: 1000 }), {
      ok: true,
    });
    assert.equal((await getTaxPreset(alice, created.id))?.value, 1000);

    assert.deepEqual(await deleteTaxPreset(alice, created.id), { ok: true });
    assert.equal(await getTaxPreset(alice, created.id), null);
  });

  it("parses a percentage without a currency", () => {
    const parsed = parseTaxPresetInput(
      presetForm({ label: "VAT", category: "tax", kind: "percentage", value: "21" }),
    );
    assert.ok(parsed.ok);
    // Basis points, from the money Source of Truth — and no currency, because 21% needs none.
    assert.deepEqual(parsed.value, {
      label: "VAT",
      category: "tax",
      kind: "percentage",
      value: 2100,
      currency: null,
    });

    // A currency alongside a percentage is refused, not quietly dropped.
    const withCurrency = parseTaxPresetInput(
      presetForm({
        label: "VAT",
        category: "tax",
        kind: "percentage",
        value: "21",
        currency: "EUR",
      }),
    );
    assert.ok(!withCurrency.ok);
    assert.ok(withCurrency.fieldErrors.currency);

    const tooHigh = parseTaxPresetInput(
      presetForm({ label: "VAT", category: "tax", kind: "percentage", value: "120" }),
    );
    assert.ok(!tooHigh.ok);
    assert.ok(tooHigh.fieldErrors.value);
  });

  it("requires a currency for a fixed amount", () => {
    const missing = parseTaxPresetInput(
      presetForm({ label: "Rush fee", category: "fee", kind: "fixed", value: "50" }),
    );
    assert.ok(!missing.ok);
    assert.ok(missing.fieldErrors.currency);

    const parsed = parseTaxPresetInput(
      presetForm({
        label: "Rush fee",
        category: "fee",
        kind: "fixed",
        value: "50",
        currency: "EUR",
      }),
    );
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, {
      label: "Rush fee",
      category: "fee",
      kind: "fixed",
      value: 5000,
      currency: "EUR",
    });
  });

  it("refuses a missing name, value, or kind", () => {
    const incomplete: Record<string, string>[] = [
      { category: "tax", kind: "percentage", value: "21" },
      { label: "VAT", category: "tax", value: "21" },
      { label: "VAT", category: "tax", kind: "percentage" },
      { label: "VAT", kind: "percentage", value: "21" },
      { label: "VAT", category: "levy", kind: "percentage", value: "21" },
      { label: "VAT", category: "tax", kind: "percentage", value: "twenty" },
    ];

    for (const fields of incomplete) {
      assert.equal(parseTaxPresetInput(presetForm(fields)).ok, false);
    }
  });

  it("keeps each workspace's catalog to itself", async () => {
    const preset = await createTaxPreset(alice, VAT);

    assert.equal(await getTaxPreset(bob, preset.id), null);
    assert.deepEqual(await listTaxPresets(bob), []);
    assert.deepEqual(await updateTaxPreset(bob, preset.id, { ...VAT, label: "Stolen" }), {
      ok: false,
      reason: "unknown-preset",
    });
    assert.deepEqual(await deleteTaxPreset(bob, preset.id), {
      ok: false,
      reason: "unknown-preset",
    });
    assert.equal((await getTaxPreset(alice, preset.id))?.label, "VAT");
  });

  it("knows which quotes it can apply to", async () => {
    const percentage = await createTaxPreset(alice, VAT);
    const fixed = await createTaxPreset(alice, RUSH);

    // A proportion is a proportion in any currency; minor units are not.
    assert.equal(appliesToCurrency(percentage, "EUR"), true);
    assert.equal(appliesToCurrency(percentage, "JPY"), true);
    assert.equal(appliesToCurrency(fixed, "EUR"), true);
    assert.equal(appliesToCurrency(fixed, "JPY"), false);
  });
});

describe("applying a preset to a quote", () => {
  it("copies its label, kind, and value onto a charge", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const quote = await draftQuote(alice, "Applied");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: true,
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.charges.length, 1);
    assert.equal(detail?.charges[0]?.label, "VAT");
    // The commercial category comes across with it, beside the kind.
    assert.equal(detail?.charges[0]?.category, "tax");
    assert.equal(detail?.charges[0]?.kind, "percentage");
    assert.equal(detail?.charges[0]?.value, 2100);
    // 200.00 net, 21% VAT = 42.00 — the existing arithmetic, unchanged.
    assert.equal(detail?.totals.netMinor, 20000);
    assert.equal(detail?.totals.chargesTotalMinor, 4200);
    assert.equal(detail?.totals.totalMinor, 24200);
  });

  it("uses the post-discount net for a percentage, and keeps tax out of the service value", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const quote = await draftQuote(alice, "Discounted");
    assert.deepEqual(
      await setQuoteDiscount(alice, quote.versionId, { kind: "percentage", value: 1000 }),
      { ok: true },
    );
    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: true,
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    // 200.00 less 10% = 180.00 net; 21% of that is 37.80; the net is the service revenue.
    assert.equal(detail?.totals.netMinor, 18000);
    assert.equal(detail?.totals.chargesTotalMinor, 3780);
    assert.equal(detail?.totals.totalMinor, 21780);
  });

  it("copies a fixed amount in the quote's own currency", async () => {
    const preset = await createTaxPreset(alice, RUSH);
    const quote = await draftQuote(alice, "Fixed fee");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: true,
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.charges[0]?.category, "fee");
    assert.equal(detail?.charges[0]?.kind, "fixed");
    assert.equal(detail?.charges[0]?.value, 5000);
    assert.equal(detail?.totals.chargesTotalMinor, 5000);
    assert.equal(detail?.totals.totalMinor, 25000);
  });

  it("leaves the charge and the totals alone when the preset is edited", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const quote = await draftQuote(alice, "Edited later");
    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: true,
    });

    assert.deepEqual(
      await updateTaxPreset(alice, preset.id, {
        label: "VAT (new rate)",
        category: "fee",
        kind: "fixed",
        value: 99900,
        currency: "EUR",
      }),
      { ok: true },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.charges[0]?.label, "VAT");
    assert.equal(detail?.charges[0]?.category, "tax");
    assert.equal(detail?.charges[0]?.kind, "percentage");
    assert.equal(detail?.charges[0]?.value, 2100);
    assert.equal(detail?.totals.totalMinor, 24200);
  });

  it("leaves the charge alone when the preset is deleted, before and after sending", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const draft = await draftQuote(alice, "Deleted while draft");
    const sent = await draftQuote(alice, "Deleted after sending");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, draft.versionId, preset.id), {
      ok: true,
    });
    assert.deepEqual(await addQuoteChargeFromPreset(alice, sent.versionId, preset.id), {
      ok: true,
    });
    assert.ok((await sendQuoteVersion(alice, sent.versionId, null, SENT_AT)).ok);

    assert.deepEqual(await deleteTaxPreset(alice, preset.id), { ok: true });

    const draftDetail = await getQuoteForDeal(alice, draft.dealId);
    assert.equal(draftDetail?.charges[0]?.label, "VAT");
    assert.equal(draftDetail?.totals.totalMinor, 24200);

    // The sent version reads its own stored snapshot, which never mentioned the preset.
    const sentDetail = await getQuoteForDeal(alice, sent.dealId);
    assert.equal(sentDetail?.charges[0]?.value, 2100);
    assert.equal(sentDetail?.totals.totalMinor, 24200);
  });

  it("refuses a fixed preset priced in another currency", async () => {
    const preset = await createTaxPreset(alice, RUSH);
    const quote = await draftQuote(alice, "Wrong currency", "JPY");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: false,
      reason: "currency-mismatch",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.charges.length, 0);
  });

  it("applies a percentage preset to any currency", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const quote = await draftQuote(alice, "Other currency", "JPY");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: true,
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.charges[0]?.value, 2100);
  });

  it("refuses a preset from another workspace", async () => {
    const preset = await createTaxPreset(bob, VAT);
    const quote = await draftQuote(alice, "Not Alice's preset");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: false,
      reason: "unknown-preset",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.charges.length, 0);
  });

  it("refuses a quote version in another workspace", async () => {
    const preset = await createTaxPreset(bob, VAT);
    const quote = await draftQuote(alice, "Alice's quote");

    assert.deepEqual(await addQuoteChargeFromPreset(bob, quote.versionId, preset.id), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.charges.length, 0);
  });

  it("refuses a version that has been sent", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const quote = await draftQuote(alice, "Already sent");
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: false,
      reason: "not-editable",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.charges.length, 0);
  });
});

describe("custom charges alongside the catalog", () => {
  it("still work, and total together with copied ones", async () => {
    const preset = await createTaxPreset(alice, VAT);
    const quote = await draftQuote(alice, "Mixed charges");

    assert.deepEqual(await addQuoteChargeFromPreset(alice, quote.versionId, preset.id), {
      ok: true,
    });
    assert.deepEqual(
      await addQuoteCharge(alice, quote.versionId, {
        label: "Handling",
        category: "tax",
        kind: "fixed",
        value: 1500,
      }),
      { ok: true },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.charges.length, 2);
    // 42.00 VAT + 15.00 handling on a 200.00 net.
    assert.equal(detail?.totals.chargesTotalMinor, 5700);
    assert.equal(detail?.totals.netMinor, 20000);
    assert.equal(detail?.totals.totalMinor, 25700);
  });
});
