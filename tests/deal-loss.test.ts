/**
 * Losing a deal is the freelancer's decision, and the only way a deal ever becomes `lost`.
 *
 * PRODUCT.md §20 left open whether client actions should close a deal unsuccessfully; the answer
 * taken here is that they should not — a declined quote is one refused proposal, not the end of an
 * opportunity. These tests pin that, and the closure metrics that only became answerable once both
 * outcomes exist:
 *
 *   - only an open deal may be lost, once, with `closedAt` written at that moment;
 *   - the reason is a closed set and both fields are optional;
 *   - nothing about the quote, the contract, or the client's own records changes;
 *   - lost counts, close rate, and time to close read from those stored facts, per period and per
 *     workspace, and never mix currencies into them.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import { getDashboardKpis, listDashboardDeals } from "../lib/data/dashboard.ts";
import {
  createDeal,
  getDeal,
  listDeals,
  markDealLost,
  parseDealLossInput,
} from "../lib/data/deals.ts";
import { listNotifications } from "../lib/data/notifications.ts";
import {
  decideSharedQuote,
  listQuoteShares,
  listVersionDecisions,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import { acceptsLoss, isLossReason, LOSS_REASON_CODES } from "../lib/deal-status.ts";
import { quoteVersions } from "../lib/db/schema.ts";
import { shiftWeek, weekOf } from "../lib/week.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const IN_WEEK = new Date("2026-08-26T12:00:00.000Z");
const WEEK = weekOf(IN_WEEK, "UTC");
const PREVIOUS_WEEK = shiftWeek(WEEK, -1, "UTC");

const SENT_AT = new Date("2026-08-24T09:00:00.000Z");
const CLOSED_AT = new Date("2026-08-26T15:00:00.000Z");
const LAST_WEEK = new Date("2026-08-19T15:00:00.000Z");

let alice: string;
let bob: string;

/** A deal with a sent, shared quote — enough history to prove losing it changes none of it. */
async function sharedQuote(
  workspaceId: string,
  name: string,
  options: { currency?: "EUR" | "USD"; createdAt?: Date } = {},
) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: name,
    description: null,
    currency: options.currency ?? "EUR",
    contractRequired: false,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, quote.version.id, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, quote.version.id, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, quote.version.id);
  assert.ok(share.ok);

  return {
    dealId: deal.deal.id,
    versionId: quote.version.id,
    token: share.share.token,
    shareId: share.share.id,
  };
}

function lossForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("marking a deal lost", () => {
  it("closes it, with the reason, the note, and the moment", async () => {
    const quote = await sharedQuote(alice, "Lost with reason");

    assert.deepEqual(
      await markDealLost(
        alice,
        quote.dealId,
        { reason: "price", note: "Went with a cheaper studio." },
        CLOSED_AT,
      ),
      { ok: true },
    );

    const deal = await getDeal(alice, quote.dealId);
    assert.equal(deal?.status, "lost");
    assert.deepEqual(deal?.closedAt, CLOSED_AT);
    assert.equal(deal?.lossReason, "price");
    assert.equal(deal?.lossNote, "Went with a cheaper studio.");
  });

  it("records nothing it was not told", async () => {
    const quote = await sharedQuote(alice, "Lost without reason");

    assert.deepEqual(
      await markDealLost(alice, quote.dealId, { reason: null, note: null }, CLOSED_AT),
      { ok: true },
    );

    const deal = await getDeal(alice, quote.dealId);
    assert.equal(deal?.status, "lost");
    assert.deepEqual(deal?.closedAt, CLOSED_AT);
    // A freelancer who does not know why is not made to guess.
    assert.equal(deal?.lossReason, null);
    assert.equal(deal?.lossNote, null);
  });

  it("validates the reason against the canonical set", () => {
    for (const reason of LOSS_REASON_CODES) {
      const parsed = parseDealLossInput(lossForm({ reason }));
      assert.ok(parsed.ok, reason);
      assert.equal(parsed.value.reason, reason);
    }

    const none = parseDealLossInput(lossForm({}));
    assert.ok(none.ok);
    assert.deepEqual(none.value, { reason: null, note: null });

    const withNote = parseDealLossInput(lossForm({ reason: "timing", note: "  Next quarter.  " }));
    assert.ok(withNote.ok);
    assert.equal(withNote.value.note, "Next quarter.");

    const bogus = parseDealLossInput(lossForm({ reason: "vibes" }));
    assert.ok(!bogus.ok);
    assert.ok(bogus.fieldErrors.reason);

    const longNote = parseDealLossInput(lossForm({ note: "x".repeat(501) }));
    assert.ok(!longNote.ok);
    assert.ok(longNote.fieldErrors.note);

    assert.equal(isLossReason("price"), true);
    assert.equal(isLossReason("vibes"), false);
  });

  it("refuses a deal that is already closed, either way", async () => {
    const lost = await sharedQuote(alice, "Lost once");
    assert.deepEqual(
      await markDealLost(alice, lost.dealId, { reason: "no_response", note: null }, CLOSED_AT),
      { ok: true },
    );

    // A second attempt would move a `closedAt` that records when it actually ended.
    assert.deepEqual(
      await markDealLost(
        alice,
        lost.dealId,
        { reason: "price", note: "changed my mind" },
        LAST_WEEK,
      ),
      { ok: false, reason: "not-open" },
    );
    const stillLost = await getDeal(alice, lost.dealId);
    assert.deepEqual(stillLost?.closedAt, CLOSED_AT);
    assert.equal(stillLost?.lossReason, "no_response");

    // A won deal has an outcome the client produced; it is not the freelancer's to overwrite.
    const won = await sharedQuote(alice, "Won not lost");
    assert.ok((await decideSharedQuote(won.token, "accepted", null, CLOSED_AT)).ok);
    assert.equal((await getDeal(alice, won.dealId))?.status, "won");

    assert.deepEqual(
      await markDealLost(alice, won.dealId, { reason: "price", note: null }, LAST_WEEK),
      { ok: false, reason: "not-open" },
    );
    const stillWon = await getDeal(alice, won.dealId);
    assert.equal(stillWon?.status, "won");
    assert.deepEqual(stillWon?.closedAt, CLOSED_AT);

    assert.equal(acceptsLoss("open"), true);
    assert.equal(acceptsLoss("won"), false);
    assert.equal(acceptsLoss("lost"), false);
  });

  it("is not triggered by a client declining a quote", async () => {
    const quote = await sharedQuote(alice, "Declined but open");
    assert.ok((await decideSharedQuote(quote.token, "rejected", "No thanks.", CLOSED_AT)).ok);

    // The version records the rejection; the opportunity is still the freelancer's to judge.
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.version.status, "rejected");
    const deal = await getDeal(alice, quote.dealId);
    assert.equal(deal?.status, "open");
    assert.equal(deal?.closedAt, null);
  });

  it("refuses another workspace's deal", async () => {
    const quote = await sharedQuote(alice, "Not Bob's");

    assert.deepEqual(
      await markDealLost(bob, quote.dealId, { reason: "price", note: null }, CLOSED_AT),
      { ok: false, reason: "unknown-deal" },
    );
    assert.equal((await getDeal(alice, quote.dealId))?.status, "open");
    // And it does not appear in Bob's own list.
    assert.ok(!(await listDeals(bob)).some((deal) => deal.id === quote.dealId));
  });

  it("leaves the quote, its shares, and the client's records exactly as they were", async () => {
    const quote = await sharedQuote(alice, "History intact");
    assert.ok((await decideSharedQuote(quote.token, "rejected", "Too expensive.", CLOSED_AT)).ok);

    const versionBefore = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);
    const sharesBefore = await listQuoteShares(alice, quote.versionId);
    const decisionsBefore = await listVersionDecisions(alice, quote.versionId);
    const activityBefore = await listNotifications(alice);

    assert.deepEqual(
      await markDealLost(alice, quote.dealId, { reason: "price", note: null }, CLOSED_AT),
      { ok: true },
    );

    const versionAfter = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);
    assert.deepEqual(versionAfter, versionBefore);
    // Shares are not revoked in this iteration, and the client's record stands.
    assert.deepEqual(await listQuoteShares(alice, quote.versionId), sharesBefore);
    assert.deepEqual(await listVersionDecisions(alice, quote.versionId), decisionsBefore);
    assert.deepEqual(await listNotifications(alice), activityBefore);
  });
});

describe("closure metrics", () => {
  it("counts lost deals in the week they closed", async () => {
    const workspace = createWorkspace("Lost Counting");
    const thisWeek = await sharedQuote(workspace, "Lost now");
    const lastWeek = await sharedQuote(workspace, "Lost before");

    assert.deepEqual(
      await markDealLost(workspace, thisWeek.dealId, { reason: "timing", note: null }, CLOSED_AT),
      { ok: true },
    );
    assert.deepEqual(
      await markDealLost(workspace, lastWeek.dealId, { reason: "price", note: null }, LAST_WEEK),
      { ok: true },
    );

    const current = await getDashboardKpis(workspace, WEEK);
    assert.equal(current.lostDeals, 1);
    assert.equal(current.wonDeals, 0);
    assert.equal(current.openDeals, 0);

    const previous = await getDashboardKpis(workspace, PREVIOUS_WEEK);
    assert.equal(previous.lostDeals, 1);
  });

  it("computes close rate over everything closed in the period", async () => {
    const workspace = createWorkspace("Close Rate");
    const wonOne = await sharedQuote(workspace, "Won one");
    const wonTwo = await sharedQuote(workspace, "Won two");
    const lost = await sharedQuote(workspace, "Lost one");
    await sharedQuote(workspace, "Still open");

    assert.ok((await decideSharedQuote(wonOne.token, "accepted", null, CLOSED_AT)).ok);
    assert.ok((await decideSharedQuote(wonTwo.token, "accepted", null, CLOSED_AT)).ok);
    assert.deepEqual(
      await markDealLost(workspace, lost.dealId, { reason: "price", note: null }, CLOSED_AT),
      { ok: true },
    );

    const kpis = await getDashboardKpis(workspace, WEEK);
    assert.equal(kpis.wonDeals, 2);
    assert.equal(kpis.lostDeals, 1);
    // Two of three closed deals were won. The still-open one is not in the denominator.
    assert.ok(kpis.closeRate !== null);
    assert.ok(Math.abs(kpis.closeRate - 2 / 3) < 1e-9);
    assert.equal(kpis.openDeals, 1);
  });

  it("has no close rate or average when nothing closed", async () => {
    const workspace = createWorkspace("Nothing Closed");
    await sharedQuote(workspace, "Open only");

    const kpis = await getDashboardKpis(workspace, WEEK);
    // Unknown, not zero: a rate with no denominator says nothing.
    assert.equal(kpis.closeRate, null);
    assert.equal(kpis.averageTimeToCloseMs, null);
    assert.equal(kpis.lostDeals, 0);
  });

  it("averages time to close from the pipeline start, over both outcomes", async () => {
    const workspace = createWorkspace("Time To Close");
    const first = await sharedQuote(workspace, "Closed fast");
    const second = await sharedQuote(workspace, "Closed slower");

    // Both entered the pipeline when their quote was sent.
    assert.deepEqual((await getDeal(workspace, first.dealId))?.pipelineStartedAt, SENT_AT);
    assert.deepEqual((await getDeal(workspace, second.dealId))?.pipelineStartedAt, SENT_AT);

    const firstClosed = new Date(SENT_AT.getTime() + 2 * 24 * 60 * 60 * 1000);
    const secondClosed = new Date(SENT_AT.getTime() + 4 * 24 * 60 * 60 * 1000);
    assert.ok((await decideSharedQuote(first.token, "accepted", null, firstClosed)).ok);
    assert.deepEqual(
      await markDealLost(workspace, second.dealId, { reason: "timing", note: null }, secondClosed),
      { ok: true },
    );

    const kpis = await getDashboardKpis(workspace, weekOf(firstClosed, "UTC"));
    assert.equal(kpis.wonDeals, 1);
    assert.equal(kpis.lostDeals, 1);
    // Two days and four days from the send, averaged across won and lost alike.
    assert.equal(kpis.averageTimeToCloseMs, 3 * 24 * 60 * 60 * 1000);
    assert.equal(kpis.timeToCloseSample, 2);
  });

  it("keeps closure metrics currency-independent while money stays grouped", async () => {
    const workspace = createWorkspace("Mixed Closure");
    const euros = await sharedQuote(workspace, "Euro won");
    const dollars = await sharedQuote(workspace, "Dollar won", { currency: "USD" });
    const lost = await sharedQuote(workspace, "Euro lost");

    assert.ok((await decideSharedQuote(euros.token, "accepted", null, CLOSED_AT)).ok);
    assert.ok((await decideSharedQuote(dollars.token, "accepted", null, CLOSED_AT)).ok);
    assert.deepEqual(
      await markDealLost(workspace, lost.dealId, { reason: "other", note: null }, CLOSED_AT),
      { ok: true },
    );

    const kpis = await getDashboardKpis(workspace, WEEK);
    // Counts and the rate are plain numbers across both currencies...
    assert.equal(kpis.wonDeals, 2);
    assert.equal(kpis.lostDeals, 1);
    assert.ok(Math.abs((kpis.closeRate ?? 0) - 2 / 3) < 1e-9);
    // ...while money stays in its own currency, exactly as before.
    assert.equal(kpis.wonValue.length, 2);
    assert.deepEqual(
      kpis.wonValue.map((entry) => entry.currency),
      ["EUR", "USD"],
    );
    assert.equal(kpis.wonValue.find((entry) => entry.currency === "EUR")?.amountMinor, 20000);
  });

  it("keeps every workspace's closure metrics to itself", async () => {
    const aliceLost = await sharedQuote(alice, "Alice lost");
    const bobLost = await sharedQuote(bob, "Bob lost");

    assert.deepEqual(
      await markDealLost(alice, aliceLost.dealId, { reason: "price", note: null }, CLOSED_AT),
      { ok: true },
    );
    assert.deepEqual(
      await markDealLost(bob, bobLost.dealId, { reason: "timing", note: null }, CLOSED_AT),
      { ok: true },
    );

    const aliceKpis = await getDashboardKpis(alice, WEEK);
    const bobKpis = await getDashboardKpis(bob, WEEK);
    assert.ok(aliceKpis.lostDeals >= 1);
    assert.equal(bobKpis.lostDeals, 1);

    const bobDeals = await listDashboardDeals(bob, WEEK);
    assert.ok(!bobDeals.some((deal) => deal.id === aliceLost.dealId));
    assert.ok(bobDeals.some((deal) => deal.id === bobLost.dealId && deal.status === "lost"));
  });

  it("still reports the won metrics it did before", async () => {
    const workspace = createWorkspace("Won Still Right");
    const won = await sharedQuote(workspace, "Won deal");
    const lost = await sharedQuote(workspace, "Lost deal");

    assert.ok((await decideSharedQuote(won.token, "accepted", null, CLOSED_AT)).ok);
    assert.deepEqual(
      await markDealLost(workspace, lost.dealId, { reason: "price", note: null }, CLOSED_AT),
      { ok: true },
    );

    const kpis = await getDashboardKpis(workspace, WEEK);
    // A lost deal contributes to counts and the rate, never to money won.
    assert.deepEqual(kpis.wonValue, [{ currency: "EUR", amountMinor: 20000, deals: 1 }]);
    assert.deepEqual(kpis.averageWonValue, [{ currency: "EUR", amountMinor: 20000 }]);
    assert.deepEqual(kpis.acceptedValue, [{ currency: "EUR", amountMinor: 20000 }]);
    assert.deepEqual(kpis.openPipeline, []);
  });
});
