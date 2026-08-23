/**
 * A revision is how a sent quote "changes" without changing: the client's version is left exactly
 * as they saw it, and the next one starts as a copy of its commercial content.
 *
 * These tests pin what must hold across that boundary:
 *
 *   - a revision only follows a change request, only from the current version, once;
 *   - the copy carries title, currency, discount, lines, and charges — and nothing that describes
 *     the old version's history: no sent timestamps, no totals snapshot, no shares, no decisions;
 *   - the previous version keeps its status, its numbers, its links, and its decision history;
 *   - "current" stays derived from the highest version number, with nothing else recording it;
 *   - only the new draft is editable, and sending it snapshots its own totals.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  decideSharedQuote,
  getSharedQuote,
  listQuoteShares,
  listVersionDecisions,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  createQuoteRevision,
  getQuoteForDeal,
  getQuoteVersionForDeal,
  listQuoteVersions,
  removeQuoteItem,
  sendQuoteVersion,
  setQuoteDiscount,
  setQuoteContent,
  updateQuoteItem,
} from "../lib/data/quotes.ts";
import { quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Design", description: null, unit: null, quantityThousandths: 2500, unitPriceMinor: 8000 };
const VAT = { label: "VAT", category: "tax", kind: "percentage", value: 2100 } as const;
const DISCOUNT = { kind: "percentage", value: 1000 } as const;

/** 2.5 × 80.00 = 200.00, less 10% = 180.00, plus 21% VAT = 217.80. */
const V1_TOTALS = {
  subtotalMinor: 20000,
  discountMinor: 2000,
  netMinor: 18000,
  chargesTotalMinor: 3780,
  totalMinor: 21780,
};

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const VALID_UNTIL = new Date("2026-09-30T23:59:59.999Z");
const DECIDED_AT = new Date("2026-09-02T11:30:00.000Z");
const REVISED_AT = new Date("2026-09-03T09:00:00.000Z");

let alice: string;
let bob: string;

type Prepared = { dealId: string; quoteId: string; versionId: string; token: string };

/** A quote sent, shared, and returned by the client with a change request. */
async function quoteAwaitingRevision(workspaceId: string, name: string): Promise<Prepared> {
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
    contractRequired: false,
  });
  assert.ok(deal.ok);

  const created = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(created.ok);
  const versionId = created.version.id;

  assert.deepEqual(await setQuoteContent(workspaceId, versionId, { title: `${name} proposal`, summary: null, timeline: null, terms: null }), { ok: true });
  assert.deepEqual(await addQuoteItem(workspaceId, versionId, ITEM), { ok: true });
  assert.deepEqual(await addQuoteCharge(workspaceId, versionId, VAT), { ok: true });
  assert.deepEqual(await setQuoteDiscount(workspaceId, versionId, DISCOUNT), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, versionId, VALID_UNTIL, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, versionId);
  assert.ok(share.ok);
  assert.ok(
    (await decideSharedQuote(share.share.token, "changes_requested", "Cheaper, please.", DECIDED_AT))
      .ok,
  );

  return {
    dealId: deal.deal.id,
    quoteId: created.quote.id,
    versionId,
    token: share.share.token,
  };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("creating a revision", () => {
  it("starts the next version of the same quote as an editable draft", async () => {
    const quote = await quoteAwaitingRevision(alice, "Revised");

    const revision = await createQuoteRevision(alice, quote.versionId);
    assert.ok(revision.ok);
    assert.equal(revision.version.quoteId, quote.quoteId);
    assert.equal(revision.version.versionNumber, 2);
    assert.equal(revision.version.status, "draft");
    assert.notEqual(revision.version.id, quote.versionId);

    // Nothing that describes the previous version's history comes along.
    assert.equal(revision.version.sentAt, null);
    assert.equal(revision.version.validUntil, null);
    assert.equal(revision.version.totalMinor, null);
    assert.equal(revision.version.subtotalMinor, null);
    assert.equal(revision.version.netMinor, null);
  });

  it("copies the commercial content as new rows", async () => {
    const quote = await quoteAwaitingRevision(alice, "Copied");
    const before = await getQuoteVersionForDeal(alice, quote.dealId, 1);
    assert.ok((await createQuoteRevision(alice, quote.versionId)).ok);

    const draft = await getQuoteForDeal(alice, quote.dealId);
    assert.ok(draft);
    assert.equal(draft.version.versionNumber, 2);
    assert.equal(draft.version.title, "Copied proposal");
    assert.equal(draft.version.currency, "EUR");
    assert.equal(draft.version.discountKind, "percentage");
    assert.equal(draft.version.discountValue, 1000);

    assert.deepEqual(
      draft.items.map((item) => ({
        position: item.position,
        description: item.description,
        quantityThousandths: item.quantityThousandths,
        unitPriceMinor: item.unitPriceMinor,
      })),
      before?.items.map((item) => ({
        position: item.position,
        description: item.description,
        quantityThousandths: item.quantityThousandths,
        unitPriceMinor: item.unitPriceMinor,
      })),
    );
    assert.deepEqual(
      draft.charges.map((charge) => ({
        position: charge.position,
        label: charge.label,
        kind: charge.kind,
        value: charge.value,
      })),
      before?.charges.map((charge) => ({
        position: charge.position,
        label: charge.label,
        kind: charge.kind,
        value: charge.value,
      })),
    );

    // Copies, not the same rows: editing one must never reach the other.
    assert.notEqual(draft.items[0]?.id, before?.items[0]?.id);
    assert.notEqual(draft.charges[0]?.id, before?.charges[0]?.id);
    assert.equal(draft.items[0]?.quoteVersionId, draft.version.id);
    assert.equal(draft.charges[0]?.quoteVersionId, draft.version.id);

    // A draft calculates its totals; it did not inherit the sent snapshot.
    assert.deepEqual(draft.totals, V1_TOTALS);
  });

  it("carries over no share links and no decisions", async () => {
    const quote = await quoteAwaitingRevision(alice, "Nothing carried");
    const revision = await createQuoteRevision(alice, quote.versionId);
    assert.ok(revision.ok);

    assert.deepEqual(await listQuoteShares(alice, revision.version.id), []);
    assert.deepEqual(await listVersionDecisions(alice, revision.version.id), []);

    // The old version keeps both.
    assert.equal((await listQuoteShares(alice, quote.versionId)).length, 1);
    assert.equal((await listVersionDecisions(alice, quote.versionId)).length, 1);
  });

  it("leaves the previous version exactly as the client saw it", async () => {
    const quote = await quoteAwaitingRevision(alice, "Untouched");
    const before = await getQuoteVersionForDeal(alice, quote.dealId, 1);
    assert.ok((await createQuoteRevision(alice, quote.versionId)).ok);

    const after = await getQuoteVersionForDeal(alice, quote.dealId, 1);
    assert.ok(after);
    assert.equal(after.version.status, "changes_requested");
    assert.deepEqual(after.version.sentAt, SENT_AT);
    assert.deepEqual(after.version.validUntil, VALID_UNTIL);
    assert.deepEqual(after.totals, V1_TOTALS);
    assert.deepEqual(after.items, before?.items);
    assert.deepEqual(after.charges, before?.charges);

    const decisions = await listVersionDecisions(alice, quote.versionId);
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0]?.decision, "changes_requested");
    assert.equal(decisions[0]?.message, "Cheaper, please.");
  });
});

describe("which version is current", () => {
  it("is the new draft, derived from the highest number", async () => {
    const quote = await quoteAwaitingRevision(alice, "Current moves");
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.version.versionNumber, 1);

    const revision = await createQuoteRevision(alice, quote.versionId);
    assert.ok(revision.ok);

    const current = await getQuoteForDeal(alice, quote.dealId);
    assert.equal(current?.version.versionNumber, 2);
    assert.equal(current?.version.id, revision.version.id);

    const history = await listQuoteVersions(alice, quote.quoteId);
    assert.deepEqual(
      history.map((entry) => ({
        versionNumber: entry.versionNumber,
        status: entry.status,
        current: entry.current,
      })),
      [
        { versionNumber: 2, status: "draft", current: true },
        { versionNumber: 1, status: "changes_requested", current: false },
      ],
    );
    // The version the client asked to change stays identifiable as such.
    assert.equal(history[1]?.totalMinor, V1_TOTALS.totalMinor);
    assert.equal(history[0]?.totalMinor, null);
  });

  it("sequences further revisions from the version being revised", async () => {
    const quote = await quoteAwaitingRevision(alice, "Twice revised");
    const second = await createQuoteRevision(alice, quote.versionId);
    assert.ok(second.ok);

    // v2 goes out and comes back with another change request.
    assert.ok((await sendQuoteVersion(alice, second.version.id, null, SENT_AT)).ok);
    const share = await shareQuoteVersion(alice, second.version.id);
    assert.ok(share.ok);
    assert.ok(
      (await decideSharedQuote(share.share.token, "changes_requested", "Once more", DECIDED_AT)).ok,
    );

    const third = await createQuoteRevision(alice, second.version.id);
    assert.ok(third.ok);
    assert.equal(third.version.versionNumber, 3);

    assert.deepEqual(
      (await listQuoteVersions(alice, quote.quoteId)).map((entry) => entry.versionNumber),
      [3, 2, 1],
    );
  });
});

describe("editing across versions", () => {
  it("makes only the new draft editable", async () => {
    const quote = await quoteAwaitingRevision(alice, "Only the draft");
    const previous = await getQuoteVersionForDeal(alice, quote.dealId, 1);
    const oldItemId = previous?.items[0]?.id ?? "";

    const revision = await createQuoteRevision(alice, quote.versionId);
    assert.ok(revision.ok);
    const draft = await getQuoteForDeal(alice, quote.dealId);
    const newItemId = draft?.items[0]?.id ?? "";

    const notEditable = { ok: false, reason: "not-editable" } as const;
    assert.deepEqual(await addQuoteItem(alice, quote.versionId, ITEM), notEditable);
    assert.deepEqual(await updateQuoteItem(alice, oldItemId, ITEM), notEditable);
    assert.deepEqual(await removeQuoteItem(alice, oldItemId), notEditable);
    assert.deepEqual(await setQuoteContent(alice, quote.versionId, { title: "Rewritten", summary: null, timeline: null, terms: null }), notEditable);
    assert.deepEqual(await setQuoteDiscount(alice, quote.versionId, null), notEditable);

    assert.deepEqual(
      await updateQuoteItem(alice, newItemId, { ...ITEM, unitPriceMinor: 6000 }),
      { ok: true },
    );
    assert.deepEqual(await setQuoteContent(alice, revision.version.id, { title: "Revised proposal", summary: null, timeline: null, terms: null }), {
      ok: true,
    });

    // Editing the draft changed nothing about the version the client holds.
    const historical = await getQuoteVersionForDeal(alice, quote.dealId, 1);
    assert.equal(historical?.items[0]?.unitPriceMinor, 8000);
    assert.equal(historical?.version.title, "Only the draft proposal");
    assert.deepEqual(historical?.totals, V1_TOTALS);
  });

  it("sends the new version with its own snapshot", async () => {
    const quote = await quoteAwaitingRevision(alice, "Second send");
    const revision = await createQuoteRevision(alice, quote.versionId);
    assert.ok(revision.ok);

    const draft = await getQuoteForDeal(alice, quote.dealId);
    assert.deepEqual(
      await updateQuoteItem(alice, draft?.items[0]?.id ?? "", { ...ITEM, unitPriceMinor: 6000 }),
      { ok: true },
    );

    const sent = await sendQuoteVersion(alice, revision.version.id, null, REVISED_AT);
    assert.ok(sent.ok);

    // 2.5 × 60.00 = 150.00, less 10% = 135.00, plus 21% = 163.35.
    const expected = {
      subtotalMinor: 15000,
      discountMinor: 1500,
      netMinor: 13500,
      chargesTotalMinor: 2835,
      totalMinor: 16335,
    };
    assert.deepEqual((await getQuoteForDeal(alice, quote.dealId))?.totals, expected);
    assert.deepEqual(sent.version.sentAt, REVISED_AT);

    // The first version's stored figures were not recomputed.
    assert.deepEqual((await getQuoteVersionForDeal(alice, quote.dealId, 1))?.totals, V1_TOTALS);
  });
});

describe("which versions may be revised", () => {
  /** A quote sent with the given validity, with a share the client can decide through. */
  async function sentQuote(name: string, validUntil: Date | null) {
    const client = await createClient(alice, { name, company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: name,
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);
    const created = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(created.ok);
    assert.deepEqual(await addQuoteItem(alice, created.version.id, ITEM), { ok: true });
    assert.ok((await sendQuoteVersion(alice, created.version.id, validUntil, SENT_AT)).ok);

    const share = await shareQuoteVersion(alice, created.version.id);
    assert.ok(share.ok);

    return { quoteId: created.quote.id, versionId: created.version.id, token: share.share.token };
  }

  it("revises a sent version the client has not answered", async () => {
    const quote = await sentQuote("Sent, improving it anyway", VALID_UNTIL);

    const revision = await createQuoteRevision(alice, quote.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.equal(revision.version.versionNumber, 2);
    assert.equal(revision.version.status, "draft");

    // And the version the client holds is untouched by it: still sent, no longer current.
    const versions = await listQuoteVersions(alice, quote.quoteId);
    assert.deepEqual(
      versions.map((entry) => [entry.versionNumber, entry.status, entry.current]),
      [
        [2, "draft", true],
        [1, "sent", false],
      ],
    );
  });

  it("revises a version whose validity has run out", async () => {
    const quote = await sentQuote("Expired", VALID_UNTIL);
    const afterExpiry = new Date(VALID_UNTIL.getTime() + 1);

    // PRODUCT.md §11: changing the validity of a sent quote is a revision, not an edit.
    const revision = await createQuoteRevision(alice, quote.versionId, afterExpiry);
    assert.ok(revision.ok);
    assert.equal(revision.version.versionNumber, 2);
    assert.equal(revision.version.validUntil, null);
  });

  it("revises a version the client asked to change", async () => {
    const quote = await quoteAwaitingRevision(alice, "Asked to change");

    const revision = await createQuoteRevision(alice, quote.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.equal(revision.version.versionNumber, 2);
  });

  it("refuses a draft, which is edited in place instead", async () => {
    const client = await createClient(alice, { name: "Draft", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Still a draft",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);
    const created = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(created.ok);
    assert.deepEqual(await addQuoteItem(alice, created.version.id, ITEM), { ok: true });

    assert.deepEqual(await createQuoteRevision(alice, created.version.id, REVISED_AT), {
      ok: false,
      reason: "not-revisable",
    });
    assert.equal((await listQuoteVersions(alice, created.quote.id)).length, 1);
  });

  it("refuses an accepted version", async () => {
    const quote = await sentQuote("Accepted", VALID_UNTIL);
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    assert.deepEqual(await createQuoteRevision(alice, quote.versionId, REVISED_AT), {
      ok: false,
      reason: "not-revisable",
    });
    assert.equal((await listQuoteVersions(alice, quote.quoteId)).length, 1);
  });

  it("refuses a rejected version", async () => {
    const quote = await sentQuote("Rejected", VALID_UNTIL);
    assert.ok((await decideSharedQuote(quote.token, "rejected", "No.", DECIDED_AT)).ok);

    assert.deepEqual(await createQuoteRevision(alice, quote.versionId, REVISED_AT), {
      ok: false,
      reason: "not-revisable",
    });
    assert.equal((await listQuoteVersions(alice, quote.quoteId)).length, 1);
  });

  it("refuses an accepted version even after its validity has run out", async () => {
    const quote = await sentQuote("Accepted then expired", VALID_UNTIL);
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    // An outcome outlasts the validity date: expiry never re-opens a decided version.
    assert.deepEqual(
      await createQuoteRevision(alice, quote.versionId, new Date(VALID_UNTIL.getTime() + 1)),
      { ok: false, reason: "not-revisable" },
    );
  });

  it("refuses a second revision of the same version", async () => {
    const quote = await quoteAwaitingRevision(alice, "Revised once");
    assert.ok((await createQuoteRevision(alice, quote.versionId)).ok);

    assert.deepEqual(await createQuoteRevision(alice, quote.versionId), {
      ok: false,
      reason: "not-current",
    });
    assert.equal((await listQuoteVersions(alice, quote.quoteId)).length, 2);
  });

  it("refuses to revise a version that is no longer the current one", async () => {
    const quote = await quoteAwaitingRevision(alice, "Superseded already");

    // Stands in for another request that got there first.
    db.insert(quoteVersions)
      .values({
        id: "concurrent-version-id",
        workspaceId: alice,
        quoteId: quote.quoteId,
        versionNumber: 2,
        title: "Concurrent",
        currency: "EUR",
        status: "draft",
        discountKind: null,
        discountValue: null,
        createdAt: REVISED_AT,
        sentAt: null,
        validUntil: null,
        subtotalMinor: null,
        discountMinor: null,
        netMinor: null,
        chargesTotalMinor: null,
        totalMinor: null,
      })
      .run();

    assert.deepEqual(await createQuoteRevision(alice, quote.versionId), {
      ok: false,
      reason: "not-current",
    });
    assert.equal((await listQuoteVersions(alice, quote.quoteId)).length, 2);

    db.delete(quoteVersions).where(eq(quoteVersions.id, "concurrent-version-id")).run();
  });

  it("refuses to revise another workspace's quote", async () => {
    const quote = await quoteAwaitingRevision(alice, "Not Bob's");

    assert.deepEqual(await createQuoteRevision(bob, quote.versionId), {
      ok: false,
      reason: "unknown-version",
    });
    assert.deepEqual(await listQuoteVersions(bob, quote.quoteId), []);
    assert.equal((await listQuoteVersions(alice, quote.quoteId)).length, 1);
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.version.status, "changes_requested");
  });
});

describe("the client's link after a revision", () => {
  it("still shows the version it was minted for, and no longer accepts a decision", async () => {
    const quote = await quoteAwaitingRevision(alice, "Old link");
    const before = await getSharedQuote(quote.token, DECIDED_AT);
    assert.equal(before?.decidable, true);
    assert.equal(before?.superseded, false);

    assert.ok((await createQuoteRevision(alice, quote.versionId)).ok);

    const shared = await getSharedQuote(quote.token, DECIDED_AT);
    assert.ok(shared, "the client keeps the copy they were sent");
    assert.equal(shared.versionNumber, 1);
    assert.equal(shared.title, "Old link proposal");
    assert.deepEqual(shared.totals, V1_TOTALS);
    assert.equal(shared.superseded, true);
    assert.equal(shared.decidable, false);

    // PRODUCT.md §11: only the current version is the active proposal.
    assert.deepEqual(await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT), {
      ok: false,
      reason: "not-decidable",
    });
    assert.equal((await listVersionDecisions(alice, quote.versionId)).length, 1);
  });

  it("never reaches the new draft", async () => {
    const quote = await quoteAwaitingRevision(alice, "Draft stays private");
    const revision = await createQuoteRevision(alice, quote.versionId);
    assert.ok(revision.ok);
    assert.deepEqual(await setQuoteContent(alice, revision.version.id, { title: "Secret rework", summary: null, timeline: null, terms: null }), {
      ok: true,
    });

    const shared = await getSharedQuote(quote.token, DECIDED_AT);
    assert.equal(shared?.versionNumber, 1);
    assert.equal(JSON.stringify(shared).includes("Secret rework"), false);
  });
});
