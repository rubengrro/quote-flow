/**
 * What the freelancer writes for themselves must never reach the client.
 *
 * Three fields in this product are private by promise, not by accident:
 *
 *   - a **service's note** — the services form calls it "Notes" and says "for you only";
 *   - a **deal's description** — internal, and never seeded into a quote's summary.
 *
 * A deal's *title* is a deliberate exception and not a leak: it seeds the quote's own title so a
 * quote is never untitled, the freelancer edits it in the field the client will read, and the
 * hint on that field says so. What must hold is that once they set a title, the deal's wording is
 * gone — which is what the last test pins.
 *
 * A freelancer puts margin, negotiating position, and opinions about the client in these. Leaking
 * one is not a display bug: a sent quote version is immutable and the client holds a link to it,
 * so a note that travels is permanently in a document that cannot be corrected.
 *
 * These assert at the client boundary — the narrowed view `lib/data/quote-shares.ts` hands to the
 * unauthenticated page — because that is the surface where being wrong actually costs something.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import { getSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import {
  addQuoteItemFromService,
  applyQuoteTemplate,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
  setQuoteContent,
} from "../lib/data/quotes.ts";
import { addTemplateItemFromService, createQuoteTemplate } from "../lib/data/quote-templates.ts";
import { createService } from "../lib/data/services.ts";
import { createWorkspace } from "./support.ts";

const PRIVATE_NOTE = "Margin is thin here; do not go below 6000.";
const INTERNAL_TITLE = "Acme — chase, they always haggle";
const INTERNAL_DESCRIPTION = "Client was slow to pay last time.";

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");

let alice: string;

before(() => {
  alice = createWorkspace("Alice Design");
});

/** A deal whose internal fields are all set to something a client must never read. */
async function internalDeal(name: string) {
  const client = await createClient(alice, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });

  const deal = await createDeal(alice, {
    clientId: client.id,
    title: INTERNAL_TITLE,
    description: INTERNAL_DESCRIPTION,
    currency: "EUR",
    contractRequired: false,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(alice, deal.deal.id);
  assert.ok(quote.ok);

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

async function serviceWithNote() {
  return createService(alice, {
    name: "UI design",
    description: PRIVATE_NOTE,
    unitPriceMinor: 8000,
    currency: "EUR",
    unit: "hour",
  });
}

/** Sends and shares, then returns everything the client can actually read, as one string. */
async function whatTheClientSees(dealId: string, versionId: string): Promise<string> {
  assert.ok((await sendQuoteVersion(alice, versionId, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(alice, versionId);
  assert.ok(share.ok);

  const view = await getSharedQuote(share.share.token, SENT_AT);
  assert.ok(view);

  void dealId;
  return JSON.stringify(view);
}

describe("a service's private note", () => {
  it("does not travel onto a line added from the catalog", async () => {
    const service = await serviceWithNote();
    const { dealId, versionId } = await internalDeal("Direct");

    assert.deepEqual(await addQuoteItemFromService(alice, versionId, service.id), { ok: true });

    const draft = await getQuoteForDeal(alice, dealId);
    assert.equal(draft?.items[0]?.name, "UI design");
    assert.equal(draft?.items[0]?.unit, "hour");
    // The commercial facts come across. The note does not.
    assert.equal(draft?.items[0]?.description, null);

    assert.ok(!(await whatTheClientSees(dealId, versionId)).includes(PRIVATE_NOTE));
  });

  it("does not travel through a template either", async () => {
    // The longer route to the same place: service → template → quote. Both hops copy, so both
    // hops have to drop the note, or it arrives anyway.
    const service = await serviceWithNote();

    const template = await createQuoteTemplate(alice, {
      name: "Standard",
      content: { title: "Proposal", summary: null, timeline: null, terms: null },
      currency: "EUR",
    });
    assert.deepEqual(await addTemplateItemFromService(alice, template.id, service.id), {
      ok: true,
    });

    const { dealId, versionId } = await internalDeal("Templated");
    assert.deepEqual(await applyQuoteTemplate(alice, versionId, template.id), { ok: true });

    const draft = await getQuoteForDeal(alice, dealId);
    assert.equal(draft?.items[0]?.name, "UI design");
    assert.equal(draft?.items[0]?.description, null);

    assert.ok(!(await whatTheClientSees(dealId, versionId)).includes(PRIVATE_NOTE));
  });
});

describe("a deal's internal fields", () => {
  it("never reach the client-facing view", async () => {
    const service = await serviceWithNote();
    const { dealId, versionId } = await internalDeal("Internal");
    assert.deepEqual(await addQuoteItemFromService(alice, versionId, service.id), { ok: true });

    // The quote carries its own title, so the deal's internal wording is replaced rather than sent.
    assert.deepEqual(
      await setQuoteContent(alice, versionId, {
        title: "Website design",
        summary: null,
        timeline: null,
        terms: null,
      }),
      { ok: true },
    );

    const seen = await whatTheClientSees(dealId, versionId);

    assert.ok(!seen.includes(INTERNAL_TITLE));
    assert.ok(!seen.includes(INTERNAL_DESCRIPTION));
    assert.ok(!seen.includes(PRIVATE_NOTE));
    // Nor any identifier that would let a holder of one link reason about anything else.
    assert.ok(!seen.includes(dealId));
    assert.ok(!seen.includes(alice));
  });
});
