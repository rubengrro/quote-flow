/**
 * Two lifecycles meet here: a document's and a deal's.
 *
 * A share decides whether a client can *see* something; the deal decides whether they can still
 * *do* something. PRODUCT.md §12 has nothing following won or lost, so a closed deal takes no
 * further client action — while §7 keeps access a separate, deliberately revoked thing, so the
 * document stays readable.
 *
 * The other half is when the selling actually started: a deal enters the pipeline when its first
 * quote is sent, which is the moment the sales cycle begins. These tests pin both:
 *
 *   - every consequential client action fails closed on a won or lost deal, and viewing does not;
 *   - pipeline start is written once, at the first successful send, and never moved;
 *   - a refused send records nothing;
 *   - time to close measures from that moment, and a deal that never entered the pipeline
 *     contributes no fabricated duration.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import {
  getSharedContract,
  requestContractChanges,
  shareContractVersion,
  signSharedContract,
  submitSignedDocument,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { getDashboardKpis } from "../lib/data/dashboard.ts";
import { createDeal, getDeal, markDealLost } from "../lib/data/deals.ts";
import {
  decideSharedQuote,
  getSharedQuote,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteItem,
  createQuoteForDeal,
  createQuoteRevision,
  getQuoteForDeal,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import { acceptsClientAction } from "../lib/deal-status.ts";
import { weekOf } from "../lib/week.ts";
import { createWorkspace } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const SENT_AT = new Date("2026-08-24T09:00:00.000Z");
const RESENT_AT = new Date("2026-08-27T09:00:00.000Z");
const ACTED_AT = new Date("2026-08-26T15:00:00.000Z");
const LATER = new Date("2026-08-28T15:00:00.000Z");

const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

function pdfBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(128);
  bytes.set([0x25, 0x50, 0x44, 0x46]);
  return bytes;
}

const UPLOAD = { fileName: "signed.pdf", contentType: "application/pdf", bytes: pdfBytes() } as const;

let alice: string;
let bob: string;

/** A deal and an unsent draft quote — nothing has entered the pipeline yet. */
async function draftQuote(workspaceId: string, name: string, contractRequired = false) {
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

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

/** The same, sent and shared. */
async function sharedQuote(workspaceId: string, name: string, contractRequired = false) {
  const draft = await draftQuote(workspaceId, name, contractRequired);
  assert.deepEqual(await addQuoteItem(workspaceId, draft.versionId, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, draft.versionId, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, draft.versionId);
  assert.ok(share.ok);

  return { ...draft, token: share.share.token };
}

/** A deal carried through to a sent, shared contract, with the deal still open. */
async function sharedContract(workspaceId: string, name: string) {
  const quote = await sharedQuote(workspaceId, name, true);
  assert.ok((await decideSharedQuote(quote.token, "accepted", null, ACTED_AT)).ok);

  const contract = await createContractForDeal(workspaceId, quote.dealId);
  assert.ok(contract.ok);
  assert.deepEqual(
    await updateContractDraft(workspaceId, contract.version.id, {
      title: `${name} agreement`,
      body: "1. Scope. 2. Terms.",
    }),
    { ok: true },
  );
  assert.ok((await sendContractVersion(workspaceId, contract.version.id, SENT_AT)).ok);

  const share = await shareContractVersion(workspaceId, contract.version.id);
  assert.ok(share.ok);

  return { ...quote, contractVersionId: contract.version.id, contractToken: share.share.token };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("a closed deal takes no further client action", () => {
  it("keeps a lost deal's quote readable and unactionable", async () => {
    const quote = await sharedQuote(alice, "Lost but readable");
    assert.deepEqual(
      await markDealLost(alice, quote.dealId, { reason: "price", note: null }, ACTED_AT),
      { ok: true },
    );

    // Access is untouched: the link was not revoked, so the client still sees what they were sent.
    const view = await getSharedQuote(quote.token, LATER);
    assert.ok(view);
    assert.equal(view.versionNumber, 1);
    assert.equal(view.status, "sent");

    // Commerce is closed: none of the three decisions can land.
    for (const decision of ["accepted", "rejected", "changes_requested"] as const) {
      assert.deepEqual(await decideSharedQuote(quote.token, decision, "…", LATER), {
        ok: false,
        reason: "not-decidable",
      });
    }

    // And the quote itself was not rewritten by the refusals.
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.version.status, "sent");
    assert.equal((await getDeal(alice, quote.dealId))?.status, "lost");
  });

  it("refuses further quote decisions once the deal is won", async () => {
    const quote = await sharedQuote(alice, "Won then asked again");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, ACTED_AT)).ok);
    assert.equal((await getDeal(alice, quote.dealId))?.status, "won");

    // The version is decided *and* the deal is closed; either alone would refuse.
    assert.deepEqual(await decideSharedQuote(quote.token, "changes_requested", "More", LATER), {
      ok: false,
      reason: "not-decidable",
    });
    assert.ok(await getSharedQuote(quote.token, LATER));
  });

  it("keeps a closed deal's contract readable but unsignable", async () => {
    const contract = await sharedContract(alice, "Closed contract");
    assert.deepEqual(
      await markDealLost(alice, contract.dealId, { reason: "timing", note: null }, ACTED_AT),
      { ok: true },
    );

    // Still readable through its own share.
    const view = await getSharedContract(contract.contractToken, LATER);
    assert.ok(view);
    assert.equal(view.status, "sent");

    // None of the contract's client actions may land.
    assert.deepEqual(await signSharedContract(contract.contractToken, SIGNER, LATER), {
      ok: false,
      reason: "not-signable",
    });
    assert.deepEqual(await requestContractChanges(contract.contractToken, "Shorter.", LATER), {
      ok: false,
      reason: "not-actionable",
    });
    assert.deepEqual(await submitSignedDocument(contract.contractToken, UPLOAD, LATER), {
      ok: false,
      reason: "not-uploadable",
    });

    // Nothing was recorded against the contract, and the deal stayed lost.
    assert.equal(view.signature, null);
    assert.deepEqual(view.submissions, []);
    assert.deepEqual(view.changeRequests, []);
    assert.equal((await getDeal(alice, contract.dealId))?.status, "lost");
  });

  it("refuses a returned document once the deal is won", async () => {
    const contract = await sharedContract(alice, "Won contract");
    assert.ok((await signSharedContract(contract.contractToken, SIGNER, ACTED_AT)).ok);
    assert.equal((await getDeal(alice, contract.dealId))?.status, "won");

    assert.deepEqual(await submitSignedDocument(contract.contractToken, UPLOAD, LATER), {
      ok: false,
      reason: "not-uploadable",
    });
    assert.deepEqual((await getSharedContract(contract.contractToken, LATER))?.submissions, []);
  });

  it("states the rule in one place", () => {
    assert.equal(acceptsClientAction("open"), true);
    assert.equal(acceptsClientAction("won"), false);
    assert.equal(acceptsClientAction("lost"), false);
  });

  it("keeps the gate workspace-scoped", async () => {
    const aliceQuote = await sharedQuote(alice, "Alice open");
    const bobQuote = await sharedQuote(bob, "Bob closed");

    assert.deepEqual(
      await markDealLost(bob, bobQuote.dealId, { reason: "price", note: null }, ACTED_AT),
      { ok: true },
    );

    // Bob closing his deal does not close Alice's: her client can still act.
    assert.deepEqual(await decideSharedQuote(aliceQuote.token, "accepted", null, LATER), {
      ok: true,
      status: "accepted",
    });
    assert.deepEqual(await decideSharedQuote(bobQuote.token, "accepted", null, LATER), {
      ok: false,
      reason: "not-decidable",
    });
  });
});

describe("entering the pipeline", () => {
  it("is not entered by creating a deal or drafting a quote", async () => {
    const draft = await draftQuote(alice, "Never quoted");

    const deal = await getDeal(alice, draft.dealId);
    assert.equal(deal?.pipelineStartedAt, null);
    assert.ok(deal?.createdAt);
  });

  it("records the moment the first quote is sent", async () => {
    const draft = await draftQuote(alice, "First send");
    assert.deepEqual(await addQuoteItem(alice, draft.versionId, ITEM), { ok: true });

    assert.ok((await sendQuoteVersion(alice, draft.versionId, null, SENT_AT)).ok);

    assert.deepEqual((await getDeal(alice, draft.dealId))?.pipelineStartedAt, SENT_AT);
  });

  it("records nothing when the send is refused", async () => {
    // A quote with no lines proposes nothing, so sending it is refused.
    const empty = await draftQuote(alice, "Nothing to send");
    assert.deepEqual(await sendQuoteVersion(alice, empty.versionId, null, SENT_AT), {
      ok: false,
      reason: "nothing-to-send",
    });
    assert.equal((await getDeal(alice, empty.dealId))?.pipelineStartedAt, null);

    // Nor when the version is not this workspace's to send.
    const other = await draftQuote(alice, "Not Bob's to send");
    assert.deepEqual(await addQuoteItem(alice, other.versionId, ITEM), { ok: true });
    assert.deepEqual(await sendQuoteVersion(bob, other.versionId, null, SENT_AT), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getDeal(alice, other.dealId))?.pipelineStartedAt, null);

    // And a version that has already been sent cannot be sent again to move it.
    const sent = await sharedQuote(alice, "Sent once");
    assert.deepEqual(await sendQuoteVersion(alice, sent.versionId, null, RESENT_AT), {
      ok: false,
      reason: "not-editable",
    });
    assert.deepEqual((await getDeal(alice, sent.dealId))?.pipelineStartedAt, SENT_AT);
  });

  it("is not moved by sending a revision", async () => {
    const quote = await sharedQuote(alice, "Revised later");
    assert.ok(
      (await decideSharedQuote(quote.token, "changes_requested", "Cheaper.", ACTED_AT)).ok,
    );

    const revision = await createQuoteRevision(alice, quote.versionId, ACTED_AT);
    assert.ok(revision.ok);
    assert.deepEqual(await addQuoteItem(alice, revision.version.id, ITEM), { ok: true });
    assert.ok((await sendQuoteVersion(alice, revision.version.id, null, RESENT_AT)).ok);

    // The second send is a later event in the same sales cycle, not a new one.
    assert.deepEqual((await getDeal(alice, quote.dealId))?.pipelineStartedAt, SENT_AT);
  });
});

describe("time to close", () => {
  it("measures from the pipeline start, not from when the deal was registered", async () => {
    const workspace = createWorkspace("Cycle Studio");
    const quote = await sharedQuote(workspace, "Quoted then won");

    // The deal was registered before the quote went out; only the selling counts.
    const deal = await getDeal(workspace, quote.dealId);
    assert.ok(deal?.createdAt.getTime() ?? 0);
    assert.deepEqual(deal?.pipelineStartedAt, SENT_AT);

    const closedAt = new Date(SENT_AT.getTime() + 3 * 24 * 60 * 60 * 1000);
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, closedAt)).ok);

    const kpis = await getDashboardKpis(workspace, weekOf(closedAt, "UTC"));
    assert.equal(kpis.averageTimeToCloseMs, 3 * 24 * 60 * 60 * 1000);
    assert.equal(kpis.timeToCloseSample, 1);
  });

  it("excludes deals closed before they ever entered the pipeline", async () => {
    const workspace = createWorkspace("Never Quoted Studio");

    // One never quoted, lost anyway...
    const unquoted = await draftQuote(workspace, "Lost unquoted");
    const closedAt = new Date(SENT_AT.getTime() + 2 * 24 * 60 * 60 * 1000);
    assert.deepEqual(
      await markDealLost(workspace, unquoted.dealId, { reason: "no_response", note: null }, closedAt),
      { ok: true },
    );

    const onlyUnquoted = await getDashboardKpis(workspace, weekOf(closedAt, "UTC"));
    assert.equal(onlyUnquoted.lostDeals, 1);
    // It closed, but it has no sales cycle: unknown, not zero.
    assert.equal(onlyUnquoted.averageTimeToCloseMs, null);
    assert.equal(onlyUnquoted.timeToCloseSample, 0);

    // ...and one that was quoted, four days before closing.
    const quoted = await sharedQuote(workspace, "Lost after quoting");
    const quotedClosedAt = new Date(SENT_AT.getTime() + 4 * 24 * 60 * 60 * 1000);
    assert.deepEqual(
      await markDealLost(workspace, quoted.dealId, { reason: "price", note: null }, quotedClosedAt),
      { ok: true },
    );

    const both = await getDashboardKpis(workspace, weekOf(closedAt, "UTC"));
    assert.equal(both.lostDeals, 2);
    // Averaged over the one deal that actually had a cycle — the other is not counted as zero.
    assert.equal(both.averageTimeToCloseMs, 4 * 24 * 60 * 60 * 1000);
    assert.equal(both.timeToCloseSample, 1);
  });

  it("keeps the average to its own workspace", async () => {
    // Fresh workspaces: an average is only meaningful over a known set of deals.
    const first = createWorkspace("Cycle A");
    const second = createWorkspace("Cycle B");
    const aliceQuote = await sharedQuote(first, "First cycle");
    const bobQuote = await sharedQuote(second, "Second cycle");

    const aliceClosed = new Date(SENT_AT.getTime() + 2 * 24 * 60 * 60 * 1000);
    const bobClosed = new Date(SENT_AT.getTime() + 6 * 24 * 60 * 60 * 1000);
    assert.ok((await decideSharedQuote(aliceQuote.token, "accepted", null, aliceClosed)).ok);
    assert.ok((await decideSharedQuote(bobQuote.token, "accepted", null, bobClosed)).ok);

    const week = weekOf(aliceClosed, "UTC");
    const aliceKpis = await getDashboardKpis(first, week);
    const bobKpis = await getDashboardKpis(second, week);

    // Each sees only its own cycle, never an average across both.
    assert.equal(aliceKpis.averageTimeToCloseMs, 2 * 24 * 60 * 60 * 1000);
    assert.equal(bobKpis.averageTimeToCloseMs, 6 * 24 * 60 * 60 * 1000);
  });
});
