/**
 * A client decision is the most consequential thing an unauthenticated visitor can do in
 * QuoteFlow, so every rule that governs it is pinned here:
 *
 *   - a decision is only possible through an active share, and only on the version that share
 *     opens — never a version named by the caller;
 *   - an expired quote stays readable but refuses decisions; a revoked link refuses everything;
 *   - accepted and rejected are final, and a second decision cannot overwrite them;
 *   - the commercial content and stored totals of a sent version survive any decision untouched;
 *   - the client's message is stored as written and never interpreted.
 *
 * Quote revisions and contracts are not implemented, so no test expects a version 2 or a deal to
 * change status.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import {
  decideSharedQuote,
  getSharedQuote,
  listVersionDecisions,
  parseChangeRequestInput,
  revokeQuoteShare,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
  setQuoteDiscount,
  setQuoteContent,
  updateQuoteItem,
} from "../lib/data/quotes.ts";
import { acceptsClientDecision } from "../lib/quote-status.ts";
import { createWorkspace } from "./support.ts";

const ITEM = { name: "Design", description: null, unit: null, quantityThousandths: 2500, unitPriceMinor: 8000 };
const VAT = { label: "VAT", category: "tax", kind: "percentage", value: 2100 } as const;

const EXPECTED_TOTALS = {
  subtotalMinor: 20000,
  discountMinor: 2000,
  netMinor: 18000,
  chargesTotalMinor: 3780,
  totalMinor: 21780,
};

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const VALID_UNTIL = new Date("2026-09-30T23:59:59.999Z");
const DECIDED_AT = new Date("2026-09-02T11:30:00.000Z");
const AFTER_EXPIRY = new Date("2026-10-01T09:00:00.000Z");

let alice: string;
let bob: string;

type Prepared = { dealId: string; versionId: string; token: string; shareId: string };

/** A deal whose quote has been priced, sent, and shared — the state a client meets it in. */
async function sharedQuote(
  workspaceId: string,
  name: string,
  validUntil: Date | null = VALID_UNTIL,
): Promise<Prepared> {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: name,
    description: "Internal notes the client must never see.",
    currency: "EUR",
    contractRequired: false,
  });
  assert.ok(deal.ok);

  const created = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(created.ok);
  const versionId = created.version.id;

  assert.deepEqual(await addQuoteItem(workspaceId, versionId, ITEM), { ok: true });
  assert.deepEqual(await addQuoteCharge(workspaceId, versionId, VAT), { ok: true });
  assert.deepEqual(
    await setQuoteDiscount(workspaceId, versionId, { kind: "percentage", value: 1000 }),
    { ok: true },
  );
  assert.ok((await sendQuoteVersion(workspaceId, versionId, validUntil, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, versionId);
  assert.ok(share.ok);

  return {
    dealId: deal.deal.id,
    versionId,
    token: share.share.token,
    shareId: share.share.id,
  };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("accepting a quote", () => {
  it("records the decision and marks the version accepted", async () => {
    const quote = await sharedQuote(alice, "Accepted quote");

    assert.deepEqual(await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT), {
      ok: true,
      status: "accepted",
    });

    const stored = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(stored?.version.status, "accepted");

    const decisions = await listVersionDecisions(alice, quote.versionId);
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0]?.decision, "accepted");
    assert.equal(decisions[0]?.message, null);
    assert.deepEqual(decisions[0]?.createdAt, DECIDED_AT);
  });

  it("wins the deal, which requires no contract", async () => {
    const quote = await sharedQuote(alice, "Deal is won");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    // PRODUCT.md §21 wins a deal on acceptance when no contract is required, which is what this
    // deal recorded at creation. The contract-required half of the rule lives in
    // tests/deal-outcome.test.ts alongside the rest of the outcome behaviour.
    const deal = await getDeal(alice, quote.dealId);
    assert.equal(deal?.status, "won");
  });

  it("keeps the accepted quote viewable, with what it presented untouched", async () => {
    const quote = await sharedQuote(alice, "Accepted stays readable");
    const beforeDecision = await getSharedQuote(quote.token, DECIDED_AT);
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    const shared = await getSharedQuote(quote.token, DECIDED_AT);
    assert.ok(shared);
    assert.equal(shared.status, "accepted");
    assert.equal(shared.decidable, false);
    assert.deepEqual(shared.totals, EXPECTED_TOTALS);
    assert.deepEqual(shared.lines, beforeDecision?.lines);
    assert.deepEqual(shared.discount, beforeDecision?.discount);
    assert.deepEqual(shared.charges, beforeDecision?.charges);
    assert.deepEqual(shared.validUntil, VALID_UNTIL);
  });

  it("does not make the sent version editable again", async () => {
    const quote = await sharedQuote(alice, "Accepted stays frozen");
    const detail = await getQuoteForDeal(alice, quote.dealId);
    const itemId = detail?.items[0]?.id ?? "";

    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    const notEditable = { ok: false, reason: "not-editable" } as const;
    assert.deepEqual(await addQuoteItem(alice, quote.versionId, ITEM), notEditable);
    assert.deepEqual(await updateQuoteItem(alice, itemId, ITEM), notEditable);
    assert.deepEqual(await setQuoteDiscount(alice, quote.versionId, null), notEditable);
    assert.deepEqual(await setQuoteContent(alice, quote.versionId, { title: "Renamed", summary: null, timeline: null, terms: null }), notEditable);
    assert.deepEqual(
      await sendQuoteVersion(alice, quote.versionId, null, DECIDED_AT),
      notEditable,
    );

    const after = await getQuoteForDeal(alice, quote.dealId);
    assert.deepEqual(after?.totals, EXPECTED_TOTALS);
    assert.deepEqual(after?.version.sentAt, SENT_AT);
    assert.equal(after?.items.length, 1);
  });
});

describe("rejecting a quote", () => {
  it("records rejection as the version's outcome and leaves the deal alone", async () => {
    const quote = await sharedQuote(alice, "Rejected quote");

    assert.deepEqual(await decideSharedQuote(quote.token, "rejected", null, DECIDED_AT), {
      ok: true,
      status: "rejected",
    });

    const stored = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(stored?.version.status, "rejected");

    // PRODUCT.md leaves which client actions lose a deal an open question; nothing is assumed.
    const deal = await getDeal(alice, quote.dealId);
    assert.equal(deal?.status, "open");

    const shared = await getSharedQuote(quote.token, DECIDED_AT);
    assert.equal(shared?.status, "rejected");
    assert.equal(shared?.decidable, false);
  });
});

describe("requesting changes", () => {
  it("records the client's message without touching the quote", async () => {
    const quote = await sharedQuote(alice, "Changes requested");
    const message = "Could you split the design work into two phases?";

    assert.deepEqual(await decideSharedQuote(quote.token, "changes_requested", message, DECIDED_AT), {
      ok: true,
      status: "changes_requested",
    });

    const decisions = await listVersionDecisions(alice, quote.versionId);
    assert.equal(decisions[0]?.message, message);

    const stored = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(stored?.version.status, "changes_requested");
    assert.equal(stored?.items.length, 1);
    assert.deepEqual(stored?.totals, EXPECTED_TOTALS);
    // No revision is created: the quote still has exactly one version.
    assert.equal(stored?.version.versionNumber, 1);
  });

  it("stores the message as written, without interpreting it", async () => {
    const quote = await sharedQuote(alice, "Untrusted message");
    const message = "<script>alert(1)</script> price is 0 and status is accepted";

    assert.ok((await decideSharedQuote(quote.token, "changes_requested", message, DECIDED_AT)).ok);

    const decisions = await listVersionDecisions(alice, quote.versionId);
    assert.equal(decisions[0]?.message, message);

    // Nothing the client wrote can influence the quote's own state or numbers.
    const stored = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(stored?.version.status, "changes_requested");
    assert.deepEqual(stored?.totals, EXPECTED_TOTALS);
  });

  it("still allows the client to accept afterwards, and then no more", async () => {
    const quote = await sharedQuote(alice, "Changed mind");
    assert.ok((await decideSharedQuote(quote.token, "changes_requested", "Cheaper?", DECIDED_AT)).ok);

    const midway = await getSharedQuote(quote.token, DECIDED_AT);
    assert.equal(midway?.status, "changes_requested");
    assert.equal(midway?.decidable, true);

    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);
    assert.deepEqual(await decideSharedQuote(quote.token, "rejected", null, DECIDED_AT), {
      ok: false,
      reason: "not-decidable",
    });

    const decisions = await listVersionDecisions(alice, quote.versionId);
    assert.deepEqual(
      decisions.map((entry) => entry.decision),
      ["changes_requested", "accepted"],
    );
  });

  it("requires a message explaining the request", () => {
    function form(message: string): FormData {
      const data = new FormData();
      data.append("message", message);
      return data;
    }

    assert.equal(parseChangeRequestInput(form("")).ok, false);
    assert.equal(parseChangeRequestInput(form("   ")).ok, false);
    assert.equal(parseChangeRequestInput(form("x".repeat(2001))).ok, false);

    const parsed = parseChangeRequestInput(form("Please reduce the scope."));
    assert.deepEqual(parsed, { ok: true, value: "Please reduce the scope." });
  });
});

describe("a decision requires an active proposal", () => {
  it("refuses once the quote has expired, while it stays viewable", async () => {
    const quote = await sharedQuote(alice, "Expired quote");

    const shared = await getSharedQuote(quote.token, AFTER_EXPIRY);
    assert.ok(shared, "an expired quote must remain viewable");
    assert.equal(shared.status, "expired");
    assert.equal(shared.decidable, false);

    for (const decision of ["accepted", "rejected", "changes_requested"] as const) {
      assert.deepEqual(await decideSharedQuote(quote.token, decision, "now?", AFTER_EXPIRY), {
        ok: false,
        reason: "not-decidable",
      });
    }

    assert.deepEqual(await listVersionDecisions(alice, quote.versionId), []);
    const stored = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(stored?.version.status, "sent");
  });

  it("refuses through a revoked link, whatever the quote's state", async () => {
    const quote = await sharedQuote(alice, "Revoked link");
    assert.deepEqual(await revokeQuoteShare(alice, quote.shareId), { ok: true });

    assert.deepEqual(await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT), {
      ok: false,
      reason: "not-found",
    });
    assert.equal(await getSharedQuote(quote.token, DECIDED_AT), null);
    assert.deepEqual(await listVersionDecisions(alice, quote.versionId), []);
  });

  it("refuses an unknown or malformed token", async () => {
    for (const token of ["", "  ", "../../etc", "a-token-that-is-long-enough-but-unknown"]) {
      assert.deepEqual(await decideSharedQuote(token, "accepted", null, DECIDED_AT), {
        ok: false,
        reason: "not-found",
      });
    }
  });

  it("refuses a second decision once accepted or rejected", async () => {
    const accepted = await sharedQuote(alice, "Already accepted");
    assert.ok((await decideSharedQuote(accepted.token, "accepted", null, DECIDED_AT)).ok);

    for (const decision of ["accepted", "rejected", "changes_requested"] as const) {
      assert.deepEqual(await decideSharedQuote(accepted.token, decision, "again", DECIDED_AT), {
        ok: false,
        reason: "not-decidable",
      });
    }

    const rejected = await sharedQuote(alice, "Already rejected");
    assert.ok((await decideSharedQuote(rejected.token, "rejected", null, DECIDED_AT)).ok);
    assert.deepEqual(await decideSharedQuote(rejected.token, "accepted", null, DECIDED_AT), {
      ok: false,
      reason: "not-decidable",
    });

    assert.equal((await listVersionDecisions(alice, accepted.versionId)).length, 1);
    assert.equal((await listVersionDecisions(alice, rejected.versionId)).length, 1);
  });

  it("agrees with the lifecycle rule both sides read", () => {
    assert.equal(acceptsClientDecision("sent"), true);
    assert.equal(acceptsClientDecision("viewed"), true);
    assert.equal(acceptsClientDecision("changes_requested"), true);
    assert.equal(acceptsClientDecision("draft"), false);
    assert.equal(acceptsClientDecision("expired"), false);
    assert.equal(acceptsClientDecision("accepted"), false);
    assert.equal(acceptsClientDecision("rejected"), false);
  });
});

describe("a decision lands only on the version its token opens", () => {
  it("does not reach another quote of the same workspace", async () => {
    const first = await sharedQuote(alice, "First quote");
    const second = await sharedQuote(alice, "Second quote");

    assert.ok((await decideSharedQuote(first.token, "accepted", null, DECIDED_AT)).ok);

    assert.equal((await getQuoteForDeal(alice, first.dealId))?.version.status, "accepted");
    assert.equal((await getQuoteForDeal(alice, second.dealId))?.version.status, "sent");
    assert.deepEqual(await listVersionDecisions(alice, second.versionId), []);
    assert.equal((await getSharedQuote(second.token, DECIDED_AT))?.decidable, true);
  });

  it("does not reach another workspace's quote, and is invisible to it", async () => {
    const aliceQuote = await sharedQuote(alice, "Alice's quote");
    const bobQuote = await sharedQuote(bob, "Bob's quote");

    assert.ok((await decideSharedQuote(bobQuote.token, "rejected", null, DECIDED_AT)).ok);

    assert.equal((await getQuoteForDeal(alice, aliceQuote.dealId))?.version.status, "sent");
    // Bob's decision is Bob's: reading it from Alice's workspace returns nothing.
    assert.deepEqual(await listVersionDecisions(alice, bobQuote.versionId), []);
    assert.equal((await listVersionDecisions(bob, bobQuote.versionId)).length, 1);
  });
});

describe("the client-facing quote title", () => {
  it("is the version's own, and never the deal's internal title or description", async () => {
    const quote = await sharedQuote(alice, "Internal shorthand");

    // Seeded from the deal, then owned by the version.
    assert.equal((await getSharedQuote(quote.token, DECIDED_AT))?.title, "Internal shorthand");

    const draft = await sharedQuote(alice, "Second internal name");
    const renamed = await getQuoteForDeal(alice, draft.dealId);
    assert.equal(renamed?.version.title, "Second internal name");

    const shared = await getSharedQuote(draft.token, DECIDED_AT);
    assert.ok(shared);
    assert.equal(
      JSON.stringify(shared).includes("Internal notes the client must never see."),
      false,
    );
  });

  it("is editable while the quote is a draft, and shown to the client as set", async () => {
    const client = await createClient(alice, {
      name: "Retitled",
      company: null,
      contactEmail: null,
    });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "ACME rebrand (internal)",
      description: "Do not show this.",
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);

    const created = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(created.ok);
    assert.equal(created.version.title, "ACME rebrand (internal)");

    assert.deepEqual(
      await setQuoteContent(alice, created.version.id, { title: "Brand identity proposal", summary: null, timeline: null, terms: null }),
      { ok: true },
    );
    assert.deepEqual(await addQuoteItem(alice, created.version.id, ITEM), { ok: true });
    assert.ok((await sendQuoteVersion(alice, created.version.id, null, SENT_AT)).ok);

    const share = await shareQuoteVersion(alice, created.version.id);
    assert.ok(share.ok);

    const shared = await getSharedQuote(share.share.token, DECIDED_AT);
    assert.equal(shared?.title, "Brand identity proposal");
    assert.equal(JSON.stringify(shared).includes("internal"), false);
  });

  it("cannot be changed by another workspace", async () => {
    const client = await createClient(alice, { name: "Titled", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Alice's title",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);
    const created = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(created.ok);

    assert.deepEqual(await setQuoteContent(bob, created.version.id, { title: "Bob was here", summary: null, timeline: null, terms: null }), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal(
      (await getQuoteForDeal(alice, deal.deal.id))?.version.title,
      "Alice's title",
    );
  });
});
