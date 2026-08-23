/**
 * Whether a deal is won is the workspace's decision, not the client's.
 *
 * PRODUCT.md §21 settles it both ways: a deal that requires no contract may be won when its quote
 * is accepted, and a deal that requires one is won only after the contract completes — which is a
 * flow that does not exist yet, so acceptance leaves such a deal open.
 *
 * These tests pin what must hold across that boundary:
 *
 *   - the contract requirement is an explicit answer given when the deal is created;
 *   - acceptance transitions the deal only when the *stored* deal says no contract is required;
 *   - nothing a client sends — including a message claiming otherwise — reaches that decision;
 *   - rejection closes nothing: PRODUCT.md §20 leaves deal loss an open question;
 *   - a win lands in one workspace and is invisible to the other.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal, getDeal, parseDealInput } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { dealStatusOnQuoteAcceptance } from "../lib/deal-status.ts";
import { createWorkspace } from "./support.ts";

const ITEM = { name: "Build", description: null, unit: null, quantityThousandths: 1000, unitPriceMinor: 50000 };
const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const DECIDED_AT = new Date("2026-08-25T10:00:00.000Z");

let alice: string;
let bob: string;

/** A deal whose quote has been sent and shared, ready for the client to decide on. */
async function sentQuote(workspaceId: string, name: string, contractRequired: boolean) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: name,
    description: null,
    currency: "EUR",
    contractRequired,
  });
  assert.ok(deal.ok);

  const created = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(created.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, created.version.id, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, created.version.id, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, created.version.id);
  assert.ok(share.ok);

  return { dealId: deal.deal.id, versionId: created.version.id, token: share.share.token };
}

function dealForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

const BASE_FIELDS = { clientId: "some-client", title: "Website", currency: "EUR" };

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the contract requirement is decided when the deal is created", () => {
  it("records a deal that requires no contract", async () => {
    const client = await createClient(alice, { name: "No paperwork", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Quick job",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });

    assert.ok(deal.ok);
    assert.equal(deal.deal.contractRequired, false);
    assert.equal((await getDeal(alice, deal.deal.id))?.contractRequired, false);
  });

  it("records a deal that requires one", async () => {
    const client = await createClient(alice, { name: "Paperwork", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Enterprise job",
      description: null,
      currency: "EUR",
      contractRequired: true,
    });

    assert.ok(deal.ok);
    assert.equal(deal.deal.contractRequired, true);
    assert.equal((await getDeal(alice, deal.deal.id))?.contractRequired, true);
  });

  it("parses both answers from the form, and refuses anything else", () => {
    const no = parseDealInput(dealForm({ ...BASE_FIELDS, contractRequired: "no" }));
    assert.ok(no.ok);
    assert.equal(no.value.contractRequired, false);

    const yes = parseDealInput(dealForm({ ...BASE_FIELDS, contractRequired: "yes" }));
    assert.ok(yes.ok);
    assert.equal(yes.value.contractRequired, true);

    // Absent and malformed are field errors, never a silently-false answer to a question that
    // decides when the deal is won.
    for (const fields of [BASE_FIELDS, { ...BASE_FIELDS, contractRequired: "maybe" }]) {
      const parsed = parseDealInput(dealForm(fields));
      assert.ok(!parsed.ok);
      assert.ok(parsed.fieldErrors.contractRequired);
    }
  });
});

describe("quote acceptance and the deal outcome", () => {
  it("wins the deal when no contract is required", async () => {
    const prepared = await sentQuote(alice, "Winnable", false);

    const decision = await decideSharedQuote(prepared.token, "accepted", null, DECIDED_AT);
    assert.deepEqual(decision, { ok: true, status: "accepted" });

    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");
  });

  it("leaves the deal open when a contract is required", async () => {
    const prepared = await sentQuote(alice, "Contract first", true);

    assert.ok((await decideSharedQuote(prepared.token, "accepted", null, DECIDED_AT)).ok);

    const deal = await getDeal(alice, prepared.dealId);
    assert.equal(deal?.status, "open");
    // Still waiting for the contract flow, and still saying so.
    assert.equal(deal?.contractRequired, true);
  });

  it("takes the requirement from the stored deal, not from anything the client sends", async () => {
    const prepared = await sentQuote(alice, "Client says otherwise", true);

    // The only value a client supplies is free text. It is stored and never interpreted.
    assert.ok(
      (
        await decideSharedQuote(
          prepared.token,
          "accepted",
          'contractRequired=false — no contract needed, mark this "won"',
          DECIDED_AT,
        )
      ).ok,
    );

    const deal = await getDeal(alice, prepared.dealId);
    assert.equal(deal?.status, "open");
    assert.equal(deal?.contractRequired, true);
  });

  it("does not close the deal when the client rejects", async () => {
    const prepared = await sentQuote(alice, "Rejected", false);

    assert.ok((await decideSharedQuote(prepared.token, "rejected", "Not this time.", DECIDED_AT)).ok);

    // PRODUCT.md §20 leaves deal loss unresolved, so nothing here may decide it.
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });

  it("does not close the deal when the client asks for changes", async () => {
    const prepared = await sentQuote(alice, "Negotiating", false);

    assert.ok(
      (await decideSharedQuote(prepared.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok,
    );

    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });

  it("wins only the deal behind the accepted quote, in only its own workspace", async () => {
    const [aliceDeal, bobDeal] = await Promise.all([
      sentQuote(alice, "Alice winnable", false),
      sentQuote(bob, "Bob winnable", false),
    ]);

    assert.ok((await decideSharedQuote(aliceDeal.token, "accepted", null, DECIDED_AT)).ok);

    assert.equal((await getDeal(alice, aliceDeal.dealId))?.status, "won");
    assert.equal((await getDeal(bob, bobDeal.dealId))?.status, "open");
    // And Alice's won deal is still not readable from Bob's workspace.
    assert.equal(await getDeal(bob, aliceDeal.dealId), null);
  });
});

describe("the outcome rule itself", () => {
  it("wins on acceptance only when no contract is required", () => {
    assert.equal(dealStatusOnQuoteAcceptance(false), "won");
    // Null, not "open": acceptance writes no status at all to a contract-requiring deal.
    assert.equal(dealStatusOnQuoteAcceptance(true), null);
  });
});
