/**
 * A quote is a process; a quote *version* is the thing that gets drafted, sent, and then frozen.
 * These tests pin the parts of that model the draft editor already depends on:
 *
 *   - a quote never exists without version 1, and version 1 is the editable draft;
 *   - a version owns the content and the currency, so its financial calculation is its own;
 *   - the current proposal is the highest-numbered version, and reading it leaves the earlier
 *     one exactly as it was.
 *
 * Creating a revision is not implemented. The last test inserts a second version directly to
 * stand in for one, which is the only way to check that "current" really is derived from the
 * history rather than assumed to be the only row.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, it } from "node:test";

import { and, eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  setQuoteDiscount,
  FIRST_VERSION_NUMBER,
} from "../lib/data/quotes.ts";
import { quoteItems, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

let workspaceId: string;
let dealId: string;
let quoteId: string;
let versionOneId: string;

before(async () => {
  workspaceId = createWorkspace("Versions");

  const client = await createClient(workspaceId, {
    name: "Client",
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: "Rebrand",
    description: null,
    currency: "EUR",
    contractRequired: false,
  });
  assert.ok(deal.ok);
  dealId = deal.deal.id;

  const created = await createQuoteForDeal(workspaceId, dealId);
  assert.ok(created.ok);
  quoteId = created.quote.id;
  versionOneId = created.version.id;

  // 2.5 x 80.00 EUR = 200.00, less 10% = 180.00, plus 21% VAT = 217.80.
  assert.deepEqual(
    await addQuoteItem(workspaceId, versionOneId, {
      name: "Design",
      description: null,
      unit: null,
      quantityThousandths: 2500,
      unitPriceMinor: 8000,
    }),
    { ok: true },
  );
  assert.deepEqual(
    await addQuoteCharge(workspaceId, versionOneId, {
      label: "VAT",
      category: "tax",
      kind: "percentage",
      value: 2100,
    }),
    { ok: true },
  );
  assert.deepEqual(
    await setQuoteDiscount(workspaceId, versionOneId, { kind: "percentage", value: 1000 }),
    { ok: true },
  );
});

describe("the first version", () => {
  it("is created with the quote, as an editable draft in the deal's currency", async () => {
    const detail = await getQuoteForDeal(workspaceId, dealId);
    assert.ok(detail);
    assert.equal(detail.quote.id, quoteId);
    assert.equal(detail.version.id, versionOneId);
    assert.equal(detail.version.versionNumber, FIRST_VERSION_NUMBER);
    assert.equal(detail.version.status, "draft");
    assert.equal(detail.version.currency, "EUR");
  });

  it("owns the content the editor writes", async () => {
    const detail = await getQuoteForDeal(workspaceId, dealId);
    assert.equal(detail?.items[0]?.quoteVersionId, versionOneId);
    assert.equal(detail?.charges[0]?.quoteVersionId, versionOneId);
    assert.equal(detail?.version.discountKind, "percentage");
    assert.equal(detail?.version.discountValue, 1000);
  });

  it("totals its own content, taxes kept out of the service value", async () => {
    const detail = await getQuoteForDeal(workspaceId, dealId);
    assert.deepEqual(detail?.totals, {
      subtotalMinor: 20000,
      discountMinor: 2000,
      netMinor: 18000,
      chargesTotalMinor: 3780,
      totalMinor: 21780,
    });
  });
});

describe("the current version", () => {
  it("is the highest-numbered one, and reading it does not disturb the earlier one", async () => {
    // Stands in for a revision, which is not implemented.
    db.insert(quoteVersions)
      .values({
        id: randomUUID(),
        workspaceId,
        quoteId,
        versionNumber: FIRST_VERSION_NUMBER + 1,
        currency: "EUR",
        status: "draft",
        discountKind: null,
        discountValue: null,
        createdAt: new Date(),
      })
      .run();

    const detail = await getQuoteForDeal(workspaceId, dealId);
    assert.equal(detail?.version.versionNumber, FIRST_VERSION_NUMBER + 1);
    assert.equal(detail?.items.length, 0);
    assert.equal(detail?.totals.totalMinor, 0);

    const keptOnVersionOne = db
      .select()
      .from(quoteItems)
      .where(
        and(eq(quoteItems.workspaceId, workspaceId), eq(quoteItems.quoteVersionId, versionOneId)),
      )
      .all();
    assert.equal(keptOnVersionOne.length, 1);
  });

  it("cannot be a second version 1", () => {
    assert.throws(() =>
      db
        .insert(quoteVersions)
        .values({
          id: randomUUID(),
          workspaceId,
          quoteId,
          versionNumber: FIRST_VERSION_NUMBER,
          currency: "EUR",
          status: "draft",
          discountKind: null,
          discountValue: null,
          createdAt: new Date(),
        })
        .run(),
    );
  });
});
