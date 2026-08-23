/**
 * A service is a reusable starting point, not a live reference.
 *
 * PRODUCT.md §11: adding one to a quote copies its commercial information, and changing the
 * catalog afterwards must never reach a quote that already used it. These tests pin that, and the
 * rules around it:
 *
 *   - the catalog is workspace-scoped for every read and every write;
 *   - a copy takes the service's values *at that moment* and keeps no reference to the record;
 *   - editing and deleting a service leave every existing line exactly as it was;
 *   - a service may only be added to a quote written in the same currency — nothing converts;
 *   - a sent version refuses a service exactly as it refuses a hand-written line;
 *   - custom lines keep working unchanged, and the quote's arithmetic is untouched.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  addQuoteItem,
  addQuoteItemFromService,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
  updateQuoteItem,
} from "../lib/data/quotes.ts";
import {
  createService,
  deleteService,
  getService,
  listServices,
  parseServiceInput,
  updateService,
} from "../lib/data/services.ts";
import type { CurrencyCode } from "../lib/currency.ts";
import { createWorkspace } from "./support.ts";

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");

const DESIGN = {
  name: "UI design",
  description: "Internal note: covers two rounds of revisions.",
  unitPriceMinor: 8000,
  currency: "EUR",
  unit: "hour",
} as const;

let alice: string;
let bob: string;

/** A deal with an editable draft quote, in the currency the test needs. */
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

function serviceForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

const VALID_FIELDS = {
  name: "UI design",
  description: "Two rounds included.",
  unitPrice: "80.00",
  currency: "EUR",
  unit: "hour",
};

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the catalog", () => {
  it("creates, lists, edits, and removes a service", async () => {
    const created = await createService(alice, DESIGN);
    assert.equal(created.workspaceId, alice);
    assert.equal(created.unitPriceMinor, 8000);
    assert.equal(created.unit, "hour");

    assert.equal((await getService(alice, created.id))?.name, "UI design");

    assert.deepEqual(
      await updateService(alice, created.id, { ...DESIGN, name: "UX design", unitPriceMinor: 9500 }),
      { ok: true },
    );
    const edited = await getService(alice, created.id);
    assert.equal(edited?.name, "UX design");
    assert.equal(edited?.unitPriceMinor, 9500);

    assert.deepEqual(await deleteService(alice, created.id), { ok: true });
    assert.equal(await getService(alice, created.id), null);
  });

  it("parses a submission, and refuses a bad one", () => {
    const parsed = parseServiceInput(serviceForm(VALID_FIELDS));
    assert.ok(parsed.ok);
    // Amounts go through the money Source of Truth: 80.00 EUR is 8000 minor units.
    assert.deepEqual(parsed.value, {
      name: "UI design",
      description: "Two rounds included.",
      unitPriceMinor: 8000,
      currency: "EUR",
      unit: "hour",
    });

    // Optional fields really are optional.
    const minimal = parseServiceInput(
      serviceForm({ name: "Consulting", unitPrice: "150", currency: "EUR" }),
    );
    assert.ok(minimal.ok);
    assert.equal(minimal.value.description, null);
    assert.equal(minimal.value.unit, null);

    const missingName = parseServiceInput(serviceForm({ ...VALID_FIELDS, name: "" }));
    assert.ok(!missingName.ok);
    assert.ok(missingName.fieldErrors.name);

    const missingPrice = parseServiceInput(serviceForm({ ...VALID_FIELDS, unitPrice: "" }));
    assert.ok(!missingPrice.ok);
    assert.ok(missingPrice.fieldErrors.unitPrice);

    const badPrice = parseServiceInput(serviceForm({ ...VALID_FIELDS, unitPrice: "eighty" }));
    assert.ok(!badPrice.ok);
    assert.ok(badPrice.fieldErrors.unitPrice);

    const badCurrency = parseServiceInput(serviceForm({ ...VALID_FIELDS, currency: "XXX" }));
    assert.ok(!badCurrency.ok);
    assert.ok(badCurrency.fieldErrors.currency);
  });

  it("keeps each workspace's catalog to itself", async () => {
    const aliceService = await createService(alice, DESIGN);
    const bobService = await createService(bob, { ...DESIGN, name: "Bob's design" });

    assert.deepEqual(
      (await listServices(alice)).filter((service) => service.id === bobService.id),
      [],
    );
    assert.equal(await getService(bob, aliceService.id), null);

    // Bob can neither edit nor delete what he cannot read.
    assert.deepEqual(await updateService(bob, aliceService.id, { ...DESIGN, name: "Stolen" }), {
      ok: false,
      reason: "unknown-service",
    });
    assert.deepEqual(await deleteService(bob, aliceService.id), {
      ok: false,
      reason: "unknown-service",
    });
    assert.equal((await getService(alice, aliceService.id))?.name, "UI design");
  });
});

describe("adding a service to a quote", () => {
  it("copies the service's values onto a new line", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Copies");

    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: true,
    });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items.length, 1);
    const line = detail?.items[0];
    // The name labels the line and the unit labels the quantity. The catalog's own note does
    // *not* come across: the services form calls it "Notes" and promises it is for the freelancer
    // only, and a sent version is immutable, so copying it would put a private note permanently
    // into a document the client holds.
    assert.equal(line?.name, "UI design");
    assert.equal(line?.description, null);
    assert.equal(line?.unit, "hour");
    assert.equal(line?.unitPriceMinor, 8000);
    assert.equal(line?.quantityThousandths, 1000);
    assert.equal(detail?.totals.totalMinor, 8000);
  });

  it("leaves the line alone when the service is edited afterwards", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Edited later");
    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: true,
    });

    assert.deepEqual(
      await updateService(alice, service.id, {
        name: "Completely different",
        description: null,
        unitPriceMinor: 50000,
        currency: "EUR",
        unit: "day",
      }),
      { ok: true },
    );

    // PRODUCT.md §11: the quote is not rendered from the catalog, so nothing moved.
    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items[0]?.name, "UI design");
    assert.equal(detail?.items[0]?.description, null);
    assert.equal(detail?.items[0]?.unitPriceMinor, 8000);
    assert.equal(detail?.items[0]?.unit, "hour");
    assert.equal(detail?.totals.totalMinor, 8000);
  });

  it("leaves the line alone when the service is deleted", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Deleted later");
    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: true,
    });

    assert.deepEqual(await deleteService(alice, service.id), { ok: true });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.items[0]?.name, "UI design");
    assert.equal(detail?.items[0]?.unitPriceMinor, 8000);
    assert.equal(detail?.totals.totalMinor, 8000);
  });

  it("survives the service being deleted after the quote was sent", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Sent then deleted");
    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: true,
    });
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    assert.deepEqual(await deleteService(alice, service.id), { ok: true });

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items[0]?.name, "UI design");
    // The sent version still reads its own snapshot.
    assert.equal(detail?.totals.totalMinor, 8000);
  });

  it("stays editable as an ordinary line", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Editable copy");
    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: true,
    });

    const before = await getQuoteForDeal(alice, quote.dealId);
    const itemId = before?.items[0]?.id;
    assert.ok(itemId);

    assert.deepEqual(
      await updateQuoteItem(alice, itemId, {
        name: "UI design — extended",
        description: "Now including a third round.",
        unit: "day",
        quantityThousandths: 3000,
        unitPriceMinor: 8500,
      }),
      { ok: true },
    );

    const after = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(after?.items[0]?.name, "UI design — extended");
    assert.equal(after?.items[0]?.quantityThousandths, 3000);
    // The copied detail and unit are part of the edit, so a draft can change either.
    assert.equal(after?.items[0]?.description, "Now including a third round.");
    assert.equal(after?.items[0]?.unit, "day");
    assert.equal(after?.totals.totalMinor, 25500);

    // And clearing them really clears them.
    assert.deepEqual(
      await updateQuoteItem(alice, itemId, {
        name: "UI design — extended",
        description: null,
        unit: null,
        quantityThousandths: 3000,
        unitPriceMinor: 8500,
      }),
      { ok: true },
    );
    const cleared = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(cleared?.items[0]?.description, null);
    assert.equal(cleared?.items[0]?.unit, null);
  });

  it("refuses a service priced in another currency", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Wrong currency", "USD");

    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: false,
      reason: "currency-mismatch",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.items.length, 0);
  });

  it("refuses a service from another workspace", async () => {
    const service = await createService(bob, { ...DESIGN, name: "Bob's design" });
    const quote = await draftQuote(alice, "Not Alice's service");

    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: false,
      reason: "unknown-service",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.items.length, 0);
  });

  it("refuses a quote version in another workspace", async () => {
    const service = await createService(bob, { ...DESIGN, name: "Bob's own" });
    const quote = await draftQuote(alice, "Alice's quote");

    assert.deepEqual(await addQuoteItemFromService(bob, quote.versionId, service.id), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.items.length, 0);
  });

  it("refuses a version that has been sent", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Already sent");
    assert.deepEqual(await addQuoteItem(alice, quote.versionId, {
      name: "Something",
      description: null,
      unit: null,
      quantityThousandths: 1000,
      unitPriceMinor: 5000,
    }), { ok: true });
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: false,
      reason: "not-editable",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.items.length, 1);
  });
});

describe("custom lines alongside the catalog", () => {
  it("still work, and total together with copied ones", async () => {
    const service = await createService(alice, DESIGN);
    const quote = await draftQuote(alice, "Mixed");

    assert.deepEqual(await addQuoteItemFromService(alice, quote.versionId, service.id), {
      ok: true,
    });
    assert.deepEqual(
      await addQuoteItem(alice, quote.versionId, {
        name: "Hand-written extra",
        description: null,
        unit: null,
        quantityThousandths: 2000,
        unitPriceMinor: 2500,
      }),
      { ok: true },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.items.length, 2);
    // A hand-written line carries no unit label, and the arithmetic is unchanged: 80 + 2 × 25.
    assert.equal(detail?.items[1]?.unit, null);
    assert.equal(detail?.totals.subtotalMinor, 13000);
    assert.equal(detail?.totals.totalMinor, 13000);
  });
});
