/**
 * The commercial content of a quote version: what it is called, what is proposed, when, and on
 * what terms.
 *
 * PRODUCT.md §8 lists scope, timing, and commercial terms as things a quote defines, and §11
 * freezes them with the rest of a sent version. These tests pin that, and what surrounds it:
 *
 *   - a draft may edit all four fields, and clearing an optional one really clears it;
 *   - a sent version refuses every edit through the existing guard;
 *   - a revision carries the content forward, because it continues the same proposal;
 *   - the client sees these fields and never the deal's own title or description;
 *   - every charge carries a category as well as a kind, hand-written ones included;
 *   - none of it changes a total.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { decideSharedQuote, getSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  createQuoteRevision,
  getQuoteForDeal,
  parseQuoteChargeInput,
  parseQuoteContentInput,
  sendQuoteVersion,
  setQuoteContent,
} from "../lib/data/quotes.ts";
import { createWorkspace } from "./support.ts";

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const DECIDED_AT = new Date("2026-08-25T10:00:00.000Z");
const REVISED_AT = new Date("2026-08-26T10:00:00.000Z");

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const CONTENT = {
  title: "Brand identity proposal",
  summary: "Logo, palette, and a one-page brand guide.",
  timeline: "Four weeks from kickoff.",
  terms: "50% up front. Payment within 14 days of invoice.",
};

/** Internal deal text that must never reach a client. */
const DEAL_TITLE = "Acme — Q3 rebrand (internal)";
const DEAL_DESCRIPTION = "Client is price sensitive; do not mention the earlier bid.";

let alice: string;
let bob: string;

/** A deal with an editable draft quote holding one line. */
async function draftQuote(workspaceId: string, name: string) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: `${DEAL_TITLE} ${name}`,
    description: DEAL_DESCRIPTION,
    currency: "EUR",
    contractRequired: false,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, quote.version.id, ITEM), { ok: true });

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

function contentForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("editing a draft's commercial content", () => {
  it("starts empty beside the seeded title, then saves all four fields", async () => {
    const quote = await draftQuote(alice, "Editable");

    const before = await getQuoteForDeal(alice, quote.dealId);
    // The title is seeded from the deal; nothing else is, because the deal's description is
    // internal and is not a client-facing summary.
    assert.equal(before?.version.summary, null);
    assert.equal(before?.version.timeline, null);
    assert.equal(before?.version.terms, null);

    assert.deepEqual(await setQuoteContent(alice, quote.versionId, CONTENT), { ok: true });

    const after = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(after?.version.title, CONTENT.title);
    assert.equal(after?.version.summary, CONTENT.summary);
    assert.equal(after?.version.timeline, CONTENT.timeline);
    assert.equal(after?.version.terms, CONTENT.terms);
    // Content is not money: the totals are exactly what they were.
    assert.equal(after?.totals.totalMinor, 20000);
  });

  it("clears an optional field when it is submitted empty", async () => {
    const quote = await draftQuote(alice, "Cleared");
    assert.deepEqual(await setQuoteContent(alice, quote.versionId, CONTENT), { ok: true });

    assert.deepEqual(
      await setQuoteContent(alice, quote.versionId, {
        title: CONTENT.title,
        summary: null,
        timeline: null,
        terms: null,
      }),
      { ok: true },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.version.summary, null);
    assert.equal(detail?.version.timeline, null);
    assert.equal(detail?.version.terms, null);
  });

  it("requires a title and bounds the rest", () => {
    const parsed = parseQuoteContentInput(
      contentForm({
        title: CONTENT.title,
        summary: CONTENT.summary,
        timeline: CONTENT.timeline,
        terms: CONTENT.terms,
      }),
    );
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, CONTENT);

    // Empty optional fields become null rather than "".
    const minimal = parseQuoteContentInput(contentForm({ title: "Just a title" }));
    assert.ok(minimal.ok);
    assert.deepEqual(minimal.value, {
      title: "Just a title",
      summary: null,
      timeline: null,
      terms: null,
    });

    const noTitle = parseQuoteContentInput(contentForm({ summary: "Something" }));
    assert.ok(!noTitle.ok);
    assert.ok(noTitle.fieldErrors.title);

    const tooLong = parseQuoteContentInput(
      contentForm({ title: "Fine", terms: "x".repeat(4001) }),
    );
    assert.ok(!tooLong.ok);
    assert.ok(tooLong.fieldErrors.terms);
  });

  it("refuses a version in another workspace", async () => {
    const quote = await draftQuote(alice, "Not Bob's");

    assert.deepEqual(await setQuoteContent(bob, quote.versionId, CONTENT), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.version.summary, null);
  });
});

describe("a sent version's content is immutable", () => {
  it("refuses every edit once sent", async () => {
    const quote = await draftQuote(alice, "Frozen");
    assert.deepEqual(await setQuoteContent(alice, quote.versionId, CONTENT), { ok: true });
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    assert.deepEqual(
      await setQuoteContent(alice, quote.versionId, {
        title: "Rewritten",
        summary: "Different scope entirely.",
        timeline: null,
        terms: null,
      }),
      { ok: false, reason: "not-editable" },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.version.title, CONTENT.title);
    assert.equal(detail?.version.summary, CONTENT.summary);
    assert.equal(detail?.version.terms, CONTENT.terms);
  });
});

describe("a revision continues the same proposal", () => {
  it("copies the commercial content forward", async () => {
    const quote = await draftQuote(alice, "Revised");
    assert.deepEqual(await setQuoteContent(alice, quote.versionId, CONTENT), { ok: true });
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    const share = await shareQuoteVersion(alice, quote.versionId);
    assert.ok(share.ok);
    assert.ok(
      (await decideSharedQuote(share.share.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok,
    );

    const revision = await createQuoteRevision(alice, quote.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.equal(revision.version.title, CONTENT.title);
    assert.equal(revision.version.summary, CONTENT.summary);
    assert.equal(revision.version.timeline, CONTENT.timeline);
    assert.equal(revision.version.terms, CONTENT.terms);

    // And the new draft may change it, while the sent one may not.
    assert.deepEqual(
      await setQuoteContent(alice, revision.version.id, {
        ...CONTENT,
        timeline: "Six weeks from kickoff.",
      }),
      { ok: true },
    );
    const current = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(current?.version.timeline, "Six weeks from kickoff.");
  });
});

describe("what the client is shown", () => {
  it("exposes the commercial content and nothing internal", async () => {
    const quote = await draftQuote(alice, "Shared");
    assert.deepEqual(await setQuoteContent(alice, quote.versionId, CONTENT), { ok: true });
    assert.deepEqual(
      await addQuoteCharge(alice, quote.versionId, {
        label: "VAT",
        category: "tax",
        kind: "percentage",
        value: 2100,
      }),
      { ok: true },
    );
    assert.ok((await sendQuoteVersion(alice, quote.versionId, null, SENT_AT)).ok);

    const share = await shareQuoteVersion(alice, quote.versionId);
    assert.ok(share.ok);

    const view = await getSharedQuote(share.share.token, SENT_AT);
    assert.ok(view);
    assert.equal(view.title, CONTENT.title);
    assert.equal(view.summary, CONTENT.summary);
    assert.equal(view.timeline, CONTENT.timeline);
    assert.equal(view.terms, CONTENT.terms);
    // The charge tells the client what kind of amount it is.
    assert.equal(view.charges[0]?.category, "tax");

    // The deal's own title and description are internal and appear nowhere.
    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes(DEAL_TITLE));
    assert.ok(!serialized.includes(DEAL_DESCRIPTION));
  });
});

describe("every charge says what it is", () => {
  it("requires a category on a hand-written charge", () => {
    const missing = parseQuoteChargeInput(
      contentForm({ label: "VAT", valueKind: "percentage", value: "21" }),
      "EUR",
    );
    assert.ok(!missing.ok);
    assert.ok(missing.fieldErrors.category);

    const bogus = parseQuoteChargeInput(
      contentForm({ label: "VAT", category: "levy", valueKind: "percentage", value: "21" }),
      "EUR",
    );
    assert.ok(!bogus.ok);
    assert.ok(bogus.fieldErrors.category);

    const parsed = parseQuoteChargeInput(
      contentForm({ label: "VAT", category: "tax", valueKind: "percentage", value: "21" }),
      "EUR",
    );
    assert.ok(parsed.ok);
    // Two axes, both explicit: what it is, and how it is expressed.
    assert.deepEqual(parsed.value, {
      label: "VAT",
      category: "tax",
      kind: "percentage",
      value: 2100,
    });
  });

  it("stores the category and leaves the arithmetic alone", async () => {
    const quote = await draftQuote(alice, "Categorised");

    assert.deepEqual(
      await addQuoteCharge(alice, quote.versionId, {
        label: "VAT",
        category: "tax",
        kind: "percentage",
        value: 2100,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await addQuoteCharge(alice, quote.versionId, {
        label: "Rush fee",
        category: "fee",
        kind: "fixed",
        value: 5000,
      }),
      { ok: true },
    );

    const detail = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(detail?.charges[0]?.category, "tax");
    assert.equal(detail?.charges[1]?.category, "fee");
    // 200.00 net, 21% = 42.00, plus a 50.00 fee. Taxes and fees stay out of the net.
    assert.equal(detail?.totals.netMinor, 20000);
    assert.equal(detail?.totals.chargesTotalMinor, 9200);
    assert.equal(detail?.totals.totalMinor, 29200);
  });
});
