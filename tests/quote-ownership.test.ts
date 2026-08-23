/**
 * Quote data is the most sensitive thing in the product — negotiated prices — so the isolation
 * rule has to hold for every one of its entry points, including the ones that reach a quote
 * indirectly through a line item or charge id.
 *
 * Also pins the mutability guard: only a draft version may be edited in place. Sending does not
 * exist yet, so this is the test that will notice if that guard is ever removed before it does.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  parseQuoteItemInput,
  removeQuoteCharge,
  removeQuoteItem,
  setQuoteDiscount,
  updateQuoteItem,
} from "../lib/data/quotes.ts";
import { quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Consulting", description: null, unit: null, quantityThousandths: 2500, unitPriceMinor: 8000 };

let alice: string;
let bob: string;
let aliceDealId: string;
let bobDealId: string;
let aliceVersionId: string;
let aliceItemId: string;
let aliceChargeId: string;

async function newDeal(workspaceId: string, title: string, currency: "EUR" | "JPY") {
  const client = await createClient(workspaceId, { name: title, company: null, contactEmail: null });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title,
    description: null,
    currency,
    contractRequired: false,
  });
  assert.ok(deal.ok);
  return deal.deal.id;
}

before(async () => {
  alice = createWorkspace("Alice");
  bob = createWorkspace("Bob");

  aliceDealId = await newDeal(alice, "Alice deal", "EUR");
  bobDealId = await newDeal(bob, "Bob deal", "JPY");

  const created = await createQuoteForDeal(alice, aliceDealId);
  assert.ok(created.ok);
  aliceVersionId = created.version.id;

  assert.deepEqual(await addQuoteItem(alice, aliceVersionId, ITEM), { ok: true });
  assert.deepEqual(
    await addQuoteCharge(alice, aliceVersionId, { label: "VAT", category: "tax", kind: "percentage", value: 2100 }),
    { ok: true },
  );

  const detail = await getQuoteForDeal(alice, aliceDealId);
  assert.ok(detail);
  aliceItemId = detail.items[0]?.id ?? "";
  aliceChargeId = detail.charges[0]?.id ?? "";
});

describe("quote ownership", () => {
  it("does not return another workspace's quote", async () => {
    assert.equal(await getQuoteForDeal(bob, aliceDealId), null);
  });

  it("refuses to start a quote on another workspace's deal", async () => {
    assert.deepEqual(await createQuoteForDeal(bob, aliceDealId), {
      ok: false,
      reason: "unknown-deal",
    });
  });

  it("refuses to add a line item to another workspace's quote version", async () => {
    assert.deepEqual(await addQuoteItem(bob, aliceVersionId, ITEM), {
      ok: false,
      reason: "unknown-version",
    });
  });

  it("refuses to reach a quote through a line item id it does not own", async () => {
    assert.deepEqual(await updateQuoteItem(bob, aliceItemId, ITEM), {
      ok: false,
      reason: "unknown-item",
    });
    assert.deepEqual(await removeQuoteItem(bob, aliceItemId), {
      ok: false,
      reason: "unknown-item",
    });
  });

  it("refuses to reach a quote through a charge id it does not own", async () => {
    assert.deepEqual(await removeQuoteCharge(bob, aliceChargeId), {
      ok: false,
      reason: "unknown-charge",
    });
  });

  it("refuses to discount another workspace's quote", async () => {
    assert.deepEqual(
      await setQuoteDiscount(bob, aliceVersionId, { kind: "percentage", value: 5000 }),
      { ok: false, reason: "unknown-version" },
    );
  });

  it("leaves the quote untouched after all of that", async () => {
    const detail = await getQuoteForDeal(alice, aliceDealId);
    assert.equal(detail?.items.length, 1);
    assert.equal(detail?.charges.length, 1);
    assert.equal(detail?.version.discountKind, null);
  });
});

describe("one quote process per deal", () => {
  it("refuses a second quote for the same deal", async () => {
    assert.deepEqual(await createQuoteForDeal(alice, aliceDealId), {
      ok: false,
      reason: "already-exists",
    });
  });
});

describe("quote currency", () => {
  it("is taken from the deal, not from the request", async () => {
    const created = await createQuoteForDeal(bob, bobDealId);
    assert.ok(created.ok);
    assert.equal(created.version.currency, "JPY");

    const detail = await getQuoteForDeal(alice, aliceDealId);
    assert.equal(detail?.version.currency, "EUR");
  });
});

describe("draft mutability", () => {
  it("refuses every mutation once the version is no longer a draft", async () => {
    const dealId = await newDeal(alice, "Already sent", "EUR");
    const created = await createQuoteForDeal(alice, dealId);
    assert.ok(created.ok);
    const versionId = created.version.id;

    assert.deepEqual(await addQuoteItem(alice, versionId, ITEM), { ok: true });
    const before = await getQuoteForDeal(alice, dealId);
    const itemId = before?.items[0]?.id ?? "";

    // Sending is not implemented; move the version's status directly to stand in for it.
    db.update(quoteVersions).set({ status: "sent" }).where(eq(quoteVersions.id, versionId)).run();

    const notEditable = { ok: false, reason: "not-editable" } as const;
    assert.deepEqual(await addQuoteItem(alice, versionId, ITEM), notEditable);
    assert.deepEqual(await updateQuoteItem(alice, itemId, ITEM), notEditable);
    assert.deepEqual(await removeQuoteItem(alice, itemId), notEditable);
    assert.deepEqual(
      await addQuoteCharge(alice, versionId, { label: "VAT", category: "tax", kind: "percentage", value: 2100 }),
      notEditable,
    );
    assert.deepEqual(await setQuoteDiscount(alice, versionId, null), notEditable);

    const after = await getQuoteForDeal(alice, dealId);
    assert.equal(after?.items.length, 1);
  });
});

describe("submitted amounts", () => {
  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.append(key, value);
    return data;
  }

  it("accepts a well-formed line", () => {
    const parsed = parseQuoteItemInput(
      form({ name: "Design", quantity: "2,5", unitPrice: "80" }),
      "EUR",
    );
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, {
      name: "Design",
      description: null,
      unit: null,
      quantityThousandths: 2500,
      unitPriceMinor: 8000,
    });
  });

  it("rejects a zero or negative quantity", () => {
    for (const quantity of ["0", "-1"]) {
      const parsed = parseQuoteItemInput(
        form({ name: "Design", quantity, unitPrice: "80" }),
        "EUR",
      );
      assert.equal(parsed.ok, false, `quantity: ${quantity}`);
    }
  });

  it("rejects an amount with more precision than the currency has", () => {
    const parsed = parseQuoteItemInput(
      form({ name: "Design", quantity: "1", unitPrice: "80.5" }),
      "JPY",
    );
    assert.equal(parsed.ok, false);
  });

  it("rejects amounts beyond the safe-arithmetic bounds", () => {
    const parsed = parseQuoteItemInput(
      form({ name: "Design", quantity: "1", unitPrice: "99999999" }),
      "EUR",
    );
    assert.equal(parsed.ok, false);
  });
});
