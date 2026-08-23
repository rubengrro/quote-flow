/**
 * The dashboard is a read model. It must agree with the documents, and never become a second
 * place where commercial truth lives.
 *
 * PRODUCT.md §8 asks for KPIs over a navigable period; §11 keeps taxes and fees out of service
 * revenue and forbids mixing currencies. These tests pin that, and the boundaries around it:
 *
 *   - a week is Monday-to-Monday, half-open, so an event belongs to exactly one period;
 *   - period figures are attributed by stored event times — a decision's own timestamp, and the
 *     deal's `closedAt` — never by when a row was last touched;
 *   - amounts come from sent snapshots, are the *service* value, and are never summed across
 *     currencies;
 *   - attention is derived from document state, so answering something removes it with nothing
 *     to clear;
 *   - every section is workspace-scoped.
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
  confirmContractSubmission,
  createContractForDeal,
  listContractSubmissions,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import {
  getDashboardKpis,
  getDashboardProcesses,
  listDashboardDeals,
} from "../lib/data/dashboard.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import { listNotifications } from "../lib/data/notifications.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  createQuoteRevision,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import type { CurrencyCode } from "../lib/currency.ts";
import {
  formatWeekStart,
  isWithinWeek,
  parseWeekStart,
  shiftWeek,
  startOfWeek,
  weekOf,
} from "../lib/week.ts";
import { createWorkspace } from "./support.ts";

/** 2.5 × 80.00 = 200.00 service value. */
const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const VAT = { label: "VAT", category: "tax", kind: "percentage", value: 2100 } as const;

// A Wednesday, and the Monday its week begins on.
const IN_WEEK = new Date("2026-08-26T12:00:00.000Z");
const WEEK = weekOf(IN_WEEK, "UTC");
const PREVIOUS_WEEK = shiftWeek(WEEK, -1, "UTC");

const SENT_AT = new Date("2026-08-24T09:00:00.000Z");
const DECIDED_AT = new Date("2026-08-26T15:00:00.000Z");
const LAST_WEEK = new Date("2026-08-19T15:00:00.000Z");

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

type Options = {
  currency?: CurrencyCode;
  contractRequired?: boolean;
  unitPriceMinor?: number;
  withVat?: boolean;
};

/** A deal whose quote has been sent and shared — the state a client can act on. */
async function sharedQuote(workspaceId: string, name: string, options: Options = {}) {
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
    contractRequired: options.contractRequired ?? false,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);
  assert.deepEqual(
    await addQuoteItem(workspaceId, quote.version.id, {
      ...ITEM,
      unitPriceMinor: options.unitPriceMinor ?? ITEM.unitPriceMinor,
    }),
    { ok: true },
  );
  if (options.withVat) {
    assert.deepEqual(await addQuoteCharge(workspaceId, quote.version.id, VAT), { ok: true });
  }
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

/** A sent, shared contract on an accepted quote. */
async function sharedContract(workspaceId: string, name: string, at = DECIDED_AT) {
  const quote = await sharedQuote(workspaceId, name, { contractRequired: true });
  assert.ok((await decideSharedQuote(quote.token, "accepted", null, at)).ok);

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

function amountFor(entries: ReadonlyArray<{ currency: string; amountMinor: number }>, currency: string) {
  return entries.find((entry) => entry.currency === currency)?.amountMinor ?? 0;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the reporting period", () => {
  it("runs Monday to Monday, half-open, in the workspace timezone", () => {
    // 2026-08-26 is a Wednesday; its week starts on Monday the 24th.
    assert.equal(WEEK.start.toISOString(), "2026-08-24T00:00:00.000Z");
    assert.equal(WEEK.end.toISOString(), "2026-08-31T00:00:00.000Z");

    // Sunday belongs to the week that began six days earlier, not the next one.
    assert.deepEqual(startOfWeek(new Date("2026-08-30T23:59:59.999Z"), "UTC"), WEEK.startDate);
    assert.deepEqual(startOfWeek(new Date("2026-08-31T00:00:00.000Z"), "UTC"), {
      year: 2026,
      month: 8,
      day: 31,
    });

    // Half-open: the first instant is in, the last is in the next week.
    assert.equal(isWithinWeek(WEEK.start, WEEK), true);
    assert.equal(isWithinWeek(new Date(WEEK.end.getTime() - 1), WEEK), true);
    assert.equal(isWithinWeek(WEEK.end, WEEK), false);

    assert.equal(shiftWeek(WEEK, -1, "UTC").start.toISOString(), "2026-08-17T00:00:00.000Z");
    assert.equal(parseWeekStart("2026-08-26", "UTC")?.start.toISOString(), WEEK.start.toISOString());
    assert.equal(parseWeekStart("nonsense", "UTC"), null);
    assert.equal(parseWeekStart(undefined, "UTC"), null);
  });

  it("moves its boundaries with the workspace timezone", () => {
    // The same instant, in two timezones far apart. Monday midnight local is a different moment in
    // each — the window moves, the events inside it do not.
    const auckland = weekOf(IN_WEEK, "Pacific/Auckland");
    const losAngeles = weekOf(IN_WEEK, "America/Los_Angeles");

    // Auckland is ahead of UTC, so its week began earlier in absolute terms.
    assert.equal(auckland.start.toISOString(), "2026-08-23T12:00:00.000Z");
    assert.equal(auckland.end.toISOString(), "2026-08-30T12:00:00.000Z");

    // Los Angeles is behind, so its week began later.
    assert.equal(losAngeles.start.toISOString(), "2026-08-24T07:00:00.000Z");
    assert.equal(losAngeles.end.toISOString(), "2026-08-31T07:00:00.000Z");

    // Both call it the week of Monday the 24th.
    assert.equal(formatWeekStart(auckland), "2026-08-24");
    assert.equal(formatWeekStart(losAngeles), "2026-08-24");

    // So an instant can land in different weeks depending on the workspace: Sunday evening in
    // Los Angeles is already Monday in Auckland.
    const sundayEvening = new Date("2026-08-30T20:00:00.000Z");
    assert.equal(isWithinWeek(sundayEvening, losAngeles), true);
    assert.equal(isWithinWeek(sundayEvening, auckland), false);
    assert.equal(isWithinWeek(sundayEvening, weekOf(sundayEvening, "Pacific/Auckland")), true);
  });
});

describe("commercial KPIs", () => {
  it("counts nothing for an empty workspace", async () => {
    const empty = createWorkspace("Empty Studio");
    const kpis = await getDashboardKpis(empty, WEEK);

    assert.deepEqual(kpis.openPipeline, []);
    assert.deepEqual(kpis.acceptedValue, []);
    assert.deepEqual(kpis.wonValue, []);
    assert.deepEqual(kpis.averageWonValue, []);
    assert.equal(kpis.openDeals, 0);
    assert.equal(kpis.wonDeals, 0);

    assert.deepEqual(await listDashboardDeals(empty, WEEK), []);
    const processes = await getDashboardProcesses(empty, IN_WEEK);
    assert.deepEqual(processes.needsAttention, []);
    assert.deepEqual(processes.quotesAwaitingClient, []);
  });

  it("counts the live proposal on each open deal as pipeline, excluding tax", async () => {
    const workspace = createWorkspace("Pipeline Studio");
    await sharedQuote(workspace, "Sent one", { withVat: true });
    await sharedQuote(workspace, "Sent two", { unitPriceMinor: 4000 });

    // A deal whose quote is still a draft proposes nothing yet.
    const client = await createClient(workspace, { name: "Draft", company: null, contactEmail: null });
    const draftDeal = await createDeal(workspace, {
      clientId: client.id,
      title: "Draft only",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(draftDeal.ok);
    assert.ok((await createQuoteForDeal(workspace, draftDeal.deal.id)).ok);

    const kpis = await getDashboardKpis(workspace, WEEK);
    // 200.00 + 100.00 of *service* value: the 21% VAT on the first quote is not revenue.
    assert.deepEqual(kpis.openPipeline, [{ currency: "EUR", amountMinor: 30000 }]);
    assert.equal(kpis.openDeals, 3);
  });

  it("attributes accepted value to the week the client decided", async () => {
    const workspace = createWorkspace("Accepted Studio");
    const thisWeek = await sharedQuote(workspace, "Accepted now");
    const lastWeek = await sharedQuote(workspace, "Accepted before");

    assert.ok((await decideSharedQuote(thisWeek.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(lastWeek.token, "accepted", null, LAST_WEEK)).ok);

    const current = await getDashboardKpis(workspace, WEEK);
    assert.deepEqual(current.acceptedValue, [{ currency: "EUR", amountMinor: 20000 }]);

    // The other one is in its own week, and neither leaks into the other.
    const previous = await getDashboardKpis(workspace, PREVIOUS_WEEK);
    assert.deepEqual(previous.acceptedValue, [{ currency: "EUR", amountMinor: 20000 }]);
    assert.equal(current.acceptedValue.length, 1);
  });

  it("attributes won value and count to the week the deal closed", async () => {
    const workspace = createWorkspace("Won Studio");
    const thisWeek = await sharedQuote(workspace, "Won now");
    const lastWeek = await sharedQuote(workspace, "Won before", { unitPriceMinor: 4000 });

    // No contract required, so acceptance closes the deal — and stamps `closedAt`.
    assert.ok((await decideSharedQuote(thisWeek.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(lastWeek.token, "accepted", null, LAST_WEEK)).ok);

    assert.deepEqual((await getDeal(workspace, thisWeek.dealId))?.closedAt, DECIDED_AT);
    assert.deepEqual((await getDeal(workspace, lastWeek.dealId))?.closedAt, LAST_WEEK);

    const current = await getDashboardKpis(workspace, WEEK);
    assert.deepEqual(current.wonValue, [{ currency: "EUR", amountMinor: 20000, deals: 1 }]);
    assert.equal(current.wonDeals, 1);
    assert.equal(current.openDeals, 0);

    const previous = await getDashboardKpis(workspace, PREVIOUS_WEEK);
    assert.deepEqual(previous.wonValue, [{ currency: "EUR", amountMinor: 10000, deals: 1 }]);
    assert.equal(previous.wonDeals, 1);
  });

  it("averages won value per currency", async () => {
    const workspace = createWorkspace("Average Studio");
    const first = await sharedQuote(workspace, "Won A");
    const second = await sharedQuote(workspace, "Won B", { unitPriceMinor: 4000 });

    assert.ok((await decideSharedQuote(first.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(second.token, "accepted", null, DECIDED_AT)).ok);

    const kpis = await getDashboardKpis(workspace, WEEK);
    // (200.00 + 100.00) / 2 = 150.00.
    assert.deepEqual(kpis.averageWonValue, [{ currency: "EUR", amountMinor: 15000 }]);
    assert.equal(kpis.wonDeals, 2);
  });

  it("never combines currencies", async () => {
    const workspace = createWorkspace("Multi Studio");
    const euros = await sharedQuote(workspace, "In euros");
    const dollars = await sharedQuote(workspace, "In dollars", {
      currency: "USD",
      unitPriceMinor: 4000,
    });
    await sharedQuote(workspace, "Open in yen", { currency: "JPY", unitPriceMinor: 5000 });

    assert.ok((await decideSharedQuote(euros.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(dollars.token, "accepted", null, DECIDED_AT)).ok);

    const kpis = await getDashboardKpis(workspace, WEEK);

    // Three separate figures, and no total across them anywhere.
    assert.deepEqual(kpis.openPipeline, [{ currency: "JPY", amountMinor: 12500 }]);
    assert.equal(kpis.acceptedValue.length, 2);
    assert.equal(amountFor(kpis.acceptedValue, "EUR"), 20000);
    assert.equal(amountFor(kpis.acceptedValue, "USD"), 10000);
    assert.equal(kpis.wonValue.length, 2);
    assert.equal(amountFor(kpis.wonValue, "EUR"), 20000);
    assert.equal(amountFor(kpis.wonValue, "USD"), 10000);
    // Averages stay per currency too.
    assert.equal(amountFor(kpis.averageWonValue, "EUR"), 20000);
    assert.equal(amountFor(kpis.averageWonValue, "USD"), 10000);
  });

  it("uses the sent snapshot, not a recomputation", async () => {
    const workspace = createWorkspace("Snapshot Studio");
    const quote = await sharedQuote(workspace, "Snapshotted");
    assert.ok(
      (await decideSharedQuote(quote.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok,
    );

    // A revision is a new draft at a different price; the sent version keeps its own value.
    const revision = await createQuoteRevision(workspace, quote.versionId, DECIDED_AT);
    assert.ok(revision.ok);
    assert.deepEqual(
      await addQuoteItem(workspace, revision.version.id, { ...ITEM, unitPriceMinor: 99900 }),
      { ok: true },
    );

    // The draft revision is not a live proposal, so pipeline reflects nothing until it is sent.
    const kpis = await getDashboardKpis(workspace, WEEK);
    assert.deepEqual(kpis.openPipeline, []);
    assert.equal(kpis.openDeals, 1);
  });
});

describe("processes and attention", () => {
  it("separates what is waiting on the client from what is waiting on the freelancer", async () => {
    const workspace = createWorkspace("Process Studio");
    await sharedQuote(workspace, "Out with client");
    const asked = await sharedQuote(workspace, "Client asked");
    assert.ok((await decideSharedQuote(asked.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok);

    const processes = await getDashboardProcesses(workspace, IN_WEEK);

    assert.equal(processes.quotesAwaitingClient.length, 1);
    assert.ok(processes.quotesAwaitingClient[0]?.detail.includes("awaiting a decision"));

    assert.equal(processes.needsAttention.length, 1);
    assert.equal(processes.needsAttention[0]?.dealId, asked.dealId);
    assert.equal(processes.needsAttention[0]?.target, "quote");
    assert.ok(processes.needsAttention[0]?.detail.includes("asked for changes"));
  });

  it("derives contract attention from a change request, and clears it with a revision", async () => {
    const workspace = createWorkspace("Contract Attention");
    const contract = await sharedContract(workspace, "Contract asked");
    assert.ok((await requestContractChanges(contract.contractToken, "Shorter.", DECIDED_AT)).ok);

    const before = await getDashboardProcesses(workspace, IN_WEEK);
    assert.equal(before.needsAttention.length, 1);
    assert.equal(before.needsAttention[0]?.target, "contract");

    // Answering it is an ordinary domain change; nothing dashboard-specific is cleared.
    const { createContractRevision } = await import("../lib/data/contracts.ts");
    assert.ok((await createContractRevision(workspace, contract.contractVersionId, DECIDED_AT)).ok);

    const after = await getDashboardProcesses(workspace, IN_WEEK);
    assert.deepEqual(after.needsAttention, []);
  });

  it("derives attention from an unconfirmed returned document, and clears it on confirmation", async () => {
    const workspace = createWorkspace("Returned Attention");
    const contract = await sharedContract(workspace, "Returned doc");
    assert.ok((await submitSignedDocument(contract.contractToken, UPLOAD, DECIDED_AT)).ok);

    const before = await getDashboardProcesses(workspace, IN_WEEK);
    assert.equal(before.needsAttention.length, 1);
    assert.ok(before.needsAttention[0]?.detail.includes("signed.pdf"));

    const submissions = await listContractSubmissions(workspace, contract.contractVersionId);
    const submissionId = submissions[0]?.id;
    assert.ok(submissionId);
    assert.ok((await confirmContractSubmission(workspace, submissionId, DECIDED_AT)).ok);

    // Confirmed: the query no longer matches it, and there was no flag to unset.
    const after = await getDashboardProcesses(workspace, IN_WEEK);
    assert.deepEqual(after.needsAttention, []);
  });

  it("lists contracts out for signature, and drops them once signed", async () => {
    const workspace = createWorkspace("Signature Studio");
    const contract = await sharedContract(workspace, "Out for signing");

    const before = await getDashboardProcesses(workspace, IN_WEEK);
    assert.equal(before.contractsAwaitingClient.length, 1);
    assert.ok(before.contractsAwaitingClient[0]?.detail.includes("awaiting signature"));

    assert.ok((await signSharedContract(contract.contractToken, SIGNER, DECIDED_AT)).ok);

    // Signing wins the deal, so it is no longer an open process at all.
    const after = await getDashboardProcesses(workspace, IN_WEEK);
    assert.deepEqual(after.contractsAwaitingClient, []);
    assert.deepEqual(after.needsAttention, []);
    assert.deepEqual((await getDeal(workspace, contract.dealId))?.closedAt, DECIDED_AT);
  });
});

describe("activity and the deal list", () => {
  it("shows recent client activity from the existing notifications", async () => {
    const workspace = createWorkspace("Activity Studio");
    const quote = await sharedQuote(workspace, "Activity");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    const activity = await listNotifications(workspace, 8);
    assert.equal(activity.length, 1);
    assert.ok(activity[0]?.message.includes("accepted the quote"));
    assert.equal(activity[0]?.href, `/deals/${quote.dealId}/quote`);
  });

  it("lists open deals plus those closed in the selected week", async () => {
    const workspace = createWorkspace("Deal List Studio");
    const open = await sharedQuote(workspace, "Still open");
    const wonNow = await sharedQuote(workspace, "Won this week");
    const wonBefore = await sharedQuote(workspace, "Won last week");

    assert.ok((await decideSharedQuote(wonNow.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(wonBefore.token, "accepted", null, LAST_WEEK)).ok);

    const listed = await listDashboardDeals(workspace, WEEK);
    const ids = listed.map((deal) => deal.id);
    assert.ok(ids.includes(open.dealId));
    assert.ok(ids.includes(wonNow.dealId));
    // Closed in another week, so it is not part of this week's picture.
    assert.ok(!ids.includes(wonBefore.dealId));

    const previous = await listDashboardDeals(workspace, PREVIOUS_WEEK);
    assert.ok(previous.map((deal) => deal.id).includes(wonBefore.dealId));

    // The amount shown is the same snapshot the KPIs use.
    assert.equal(listed.find((deal) => deal.id === open.dealId)?.netMinor, 20000);
    assert.equal(listed.find((deal) => deal.id === open.dealId)?.quoteStatus, "sent");
  });
});

describe("workspace isolation", () => {
  it("keeps every section to its own workspace", async () => {
    const aliceQuote = await sharedQuote(alice, "Alice open");
    const aliceWon = await sharedQuote(alice, "Alice won");
    assert.ok((await decideSharedQuote(aliceWon.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok(
      (await decideSharedQuote(aliceQuote.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok,
    );

    const bobQuote = await sharedQuote(bob, "Bob open", { currency: "USD" });
    assert.ok((await decideSharedQuote(bobQuote.token, "accepted", null, DECIDED_AT)).ok);

    const aliceKpis = await getDashboardKpis(alice, WEEK);
    const bobKpis = await getDashboardKpis(bob, WEEK);

    // Alice's figures are euros only; Bob's are dollars only.
    assert.deepEqual(aliceKpis.wonValue, [{ currency: "EUR", amountMinor: 20000, deals: 1 }]);
    assert.deepEqual(bobKpis.wonValue, [{ currency: "USD", amountMinor: 20000, deals: 1 }]);
    assert.equal(aliceKpis.wonDeals, 1);
    assert.equal(bobKpis.wonDeals, 1);

    // Attention, deals, and activity are scoped the same way.
    const aliceProcesses = await getDashboardProcesses(alice, IN_WEEK);
    const bobProcesses = await getDashboardProcesses(bob, IN_WEEK);
    assert.equal(aliceProcesses.needsAttention.length, 1);
    assert.equal(aliceProcesses.needsAttention[0]?.dealId, aliceQuote.dealId);
    assert.deepEqual(bobProcesses.needsAttention, []);

    const bobDealIds = (await listDashboardDeals(bob, WEEK)).map((deal) => deal.id);
    assert.ok(!bobDealIds.includes(aliceQuote.dealId));
    assert.ok(!bobDealIds.includes(aliceWon.dealId));

    const bobActivity = JSON.stringify(await listNotifications(bob, 8));
    assert.ok(!bobActivity.includes("Alice open client"));
  });

  it("does not leak dashboard data into a client-facing payload", async () => {
    const contract = await sharedContract(alice, "No leakage");
    const view = JSON.stringify(await getSharedContract(contract.contractToken, DECIDED_AT));

    assert.ok(!view.includes("pipeline"));
    assert.ok(!view.includes("needsAttention"));
    assert.ok(!view.includes("closedAt"));
  });
});
