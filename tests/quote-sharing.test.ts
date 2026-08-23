/**
 * Sending a quote crosses two lines that cannot be walked back: the version becomes history, and
 * commercial data becomes reachable without a session. These tests pin both.
 *
 *   - a sent version refuses every mutation, through the same guard the editor uses;
 *   - the totals a client is shown are the ones stored when the quote was sent;
 *   - a share token opens exactly one version and nothing else, in any workspace;
 *   - revoking a link makes it unusable, while an expired quote stays viewable.
 *
 * What the client may then *do* with that access lives in `quote-decisions.test.ts`.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  getSharedQuote,
  listQuoteShares,
  revokeQuoteShare,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  parseQuoteSendInput,
  removeQuoteItem,
  sendQuoteVersion,
  setQuoteDiscount,
  updateQuoteItem,
} from "../lib/data/quotes.ts";
import { calculateQuoteTotals } from "../lib/quote-totals.ts";
import { createWorkspace } from "./support.ts";

const ITEM = { name: "Design", description: null, unit: null, quantityThousandths: 2500, unitPriceMinor: 8000 };
const VAT = { label: "VAT", category: "tax", kind: "percentage", value: 2100 } as const;

/** 2.5 × 80.00 = 200.00, less 10% = 180.00, plus 21% VAT = 217.80. */
const EXPECTED_TOTALS = {
  subtotalMinor: 20000,
  discountMinor: 2000,
  netMinor: 18000,
  chargesTotalMinor: 3780,
  totalMinor: 21780,
};

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const VALID_UNTIL = new Date("2026-09-30T23:59:59.999Z");
const BEFORE_EXPIRY = new Date("2026-09-01T09:00:00.000Z");
const AFTER_EXPIRY = new Date("2026-10-01T09:00:00.000Z");

let alice: string;
let bob: string;

/** A deal with a priced quote, ready to send. Returns its ids. */
async function preparedQuote(
  workspaceId: string,
  title: string,
  currency: "EUR" | "JPY" = "EUR",
): Promise<{ dealId: string; versionId: string }> {
  const client = await createClient(workspaceId, {
    name: `${title} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title,
    description: null,
    currency,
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

  return { dealId: deal.deal.id, versionId };
}

async function sendAndShare(
  workspaceId: string,
  versionId: string,
  validUntil: Date | null = VALID_UNTIL,
): Promise<{ token: string; shareId: string }> {
  const sent = await sendQuoteVersion(workspaceId, versionId, validUntil, SENT_AT);
  assert.ok(sent.ok);

  const shared = await shareQuoteVersion(workspaceId, versionId);
  assert.ok(shared.ok);
  return { token: shared.share.token, shareId: shared.share.id };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("sending a quote version", () => {
  it("records the totals it presented, taken from the one calculation", async () => {
    const { dealId, versionId } = await preparedQuote(alice, "Sent quote");
    const draft = await getQuoteForDeal(alice, dealId);
    assert.deepEqual(draft?.totals, EXPECTED_TOTALS);

    const sent = await sendQuoteVersion(alice, versionId, VALID_UNTIL, SENT_AT);
    assert.ok(sent.ok);
    assert.equal(sent.version.status, "sent");
    assert.deepEqual(sent.version.sentAt, SENT_AT);
    assert.deepEqual(sent.version.validUntil, VALID_UNTIL);

    const stored = await getQuoteForDeal(alice, dealId);
    assert.equal(stored?.version.status, "sent");
    assert.deepEqual(stored?.totals, EXPECTED_TOTALS);
    // The stored snapshot is what a reader gets back, not a fresh calculation.
    assert.equal(stored?.version.totalMinor, EXPECTED_TOTALS.totalMinor);
    assert.deepEqual(
      calculateQuoteTotals({
        lines: stored?.items ?? [],
        discount: { kind: "percentage", value: 1000 },
        charges: stored?.charges ?? [],
      }),
      EXPECTED_TOTALS,
    );
  });

  it("makes the version immutable, through the guard the editor already used", async () => {
    const { dealId, versionId } = await preparedQuote(alice, "Immutable after send");
    const before = await getQuoteForDeal(alice, dealId);
    const itemId = before?.items[0]?.id ?? "";

    assert.ok((await sendQuoteVersion(alice, versionId, null, SENT_AT)).ok);

    const notEditable = { ok: false, reason: "not-editable" } as const;
    assert.deepEqual(await addQuoteItem(alice, versionId, ITEM), notEditable);
    assert.deepEqual(await updateQuoteItem(alice, itemId, ITEM), notEditable);
    assert.deepEqual(await removeQuoteItem(alice, itemId), notEditable);
    assert.deepEqual(await addQuoteCharge(alice, versionId, VAT), notEditable);
    assert.deepEqual(await setQuoteDiscount(alice, versionId, null), notEditable);
    // Sending again would rewrite sentAt and the stored totals; the same guard refuses it.
    assert.deepEqual(await sendQuoteVersion(alice, versionId, null, SENT_AT), notEditable);

    const after = await getQuoteForDeal(alice, dealId);
    assert.equal(after?.items.length, 1);
    assert.deepEqual(after?.version.sentAt, SENT_AT);
    assert.deepEqual(after?.totals, EXPECTED_TOTALS);
  });

  it("refuses to send a quote that proposes nothing", async () => {
    const client = await createClient(alice, { name: "Empty", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Empty quote",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);
    const created = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(created.ok);

    assert.deepEqual(await sendQuoteVersion(alice, created.version.id, null, SENT_AT), {
      ok: false,
      reason: "nothing-to-send",
    });
  });

  it("refuses to send another workspace's quote", async () => {
    const { dealId, versionId } = await preparedQuote(alice, "Not Bob's to send");

    assert.deepEqual(await sendQuoteVersion(bob, versionId, null, SENT_AT), {
      ok: false,
      reason: "unknown-version",
    });

    const stored = await getQuoteForDeal(alice, dealId);
    assert.equal(stored?.version.status, "draft");
    assert.equal(stored?.version.sentAt, null);
  });
});

describe("the validity date submitted when sending", () => {
  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.append(key, value);
    return data;
  }

  it("is optional", () => {
    const parsed = parseQuoteSendInput(form({}), SENT_AT, "UTC");
    assert.deepEqual(parsed, { ok: true, value: null });
  });

  it("accepts a future day and keeps it valid through the end of it", () => {
    const parsed = parseQuoteSendInput(form({ validUntil: "2026-09-30" }), SENT_AT, "UTC");
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, VALID_UNTIL);
  });

  it("rejects a date that has passed, a malformed one, and a day that does not exist", () => {
    for (const validUntil of ["2026-08-01", "next friday", "2026-02-31", "2026-9-3"]) {
      assert.equal(parseQuoteSendInput(form({ validUntil }), SENT_AT, "UTC").ok, false, validUntil);
    }
  });
});

describe("client access through a share token", () => {
  let token: string;
  let shareId: string;
  let versionId: string;

  before(async () => {
    const prepared = await preparedQuote(alice, "Shared quote");
    versionId = prepared.versionId;
    ({ token, shareId } = await sendAndShare(alice, versionId));
  });

  it("shows the client the quote it was minted for", async () => {
    const shared = await getSharedQuote(token, BEFORE_EXPIRY);
    assert.ok(shared);
    assert.equal(shared.freelancerName, "Alice Design");
    assert.equal(shared.clientName, "Shared quote client");
    assert.equal(shared.title, "Shared quote");
    assert.equal(shared.versionNumber, 1);
    assert.equal(shared.status, "sent");
    assert.equal(shared.expired, false);
    assert.equal(shared.currency, "EUR");
    assert.equal(shared.lines.length, 1);
    assert.equal(shared.lines[0]?.lineTotalMinor, 20000);
    assert.deepEqual(shared.totals, EXPECTED_TOTALS);
    assert.equal(shared.discount?.amountMinor, 2000);
    assert.equal(shared.charges[0]?.amountMinor, 3780);
  });

  it("exposes no workspace, no ids, and nothing internal", async () => {
    const shared = await getSharedQuote(token, BEFORE_EXPIRY);
    assert.ok(shared);

    const serialized = JSON.stringify(shared);
    for (const leak of ["workspaceId", "quoteVersionId", "quoteId", "dealId", "token", "id"]) {
      assert.equal(serialized.includes(`"${leak}"`), false, `leaked ${leak}`);
    }
    assert.equal(serialized.includes(alice), false);
    assert.equal(serialized.includes(token), false);
  });

  it("refuses a token that is unknown, malformed, or absent", async () => {
    for (const attempt of ["", "   ", "not-a-real-token-but-long-enough-to-pass", "../../etc"]) {
      assert.equal(await getSharedQuote(attempt, BEFORE_EXPIRY), null, attempt);
    }
  });

  it("opens nothing else — a second quote needs its own token", async () => {
    const other = await preparedQuote(alice, "Other quote");
    const otherAccess = await sendAndShare(alice, other.versionId);

    const first = await getSharedQuote(token, BEFORE_EXPIRY);
    const second = await getSharedQuote(otherAccess.token, BEFORE_EXPIRY);

    assert.equal(first?.title, "Shared quote");
    assert.equal(second?.title, "Other quote");
    assert.equal(second?.clientName, "Other quote client");
  });

  it("cannot be minted for a draft, or by another workspace", async () => {
    const draft = await preparedQuote(alice, "Still a draft");

    assert.deepEqual(await shareQuoteVersion(alice, draft.versionId), {
      ok: false,
      reason: "not-sent",
    });
    assert.deepEqual(await shareQuoteVersion(bob, versionId), {
      ok: false,
      reason: "unknown-version",
    });
    assert.deepEqual(await listQuoteShares(bob, versionId), []);
  });

  it("stops working once the link is revoked", async () => {
    const revocable = await preparedQuote(alice, "Revoked quote");
    const access = await sendAndShare(alice, revocable.versionId);

    assert.ok(await getSharedQuote(access.token, BEFORE_EXPIRY));
    assert.deepEqual(await revokeQuoteShare(alice, access.shareId), { ok: true });
    assert.equal(await getSharedQuote(access.token, BEFORE_EXPIRY), null);

    // The revocation is recorded rather than the row vanishing.
    const shares = await listQuoteShares(alice, revocable.versionId);
    assert.equal(shares.length, 1);
    assert.notEqual(shares[0]?.revokedAt, null);
  });

  it("is not revocable by another workspace", async () => {
    assert.deepEqual(await revokeQuoteShare(bob, shareId), { ok: false, reason: "unknown-share" });
    assert.ok(await getSharedQuote(token, BEFORE_EXPIRY));
  });

  it("can be replaced by a new link after revocation", async () => {
    const replaceable = await preparedQuote(alice, "Replaced link");
    const first = await sendAndShare(alice, replaceable.versionId);
    assert.deepEqual(await revokeQuoteShare(alice, first.shareId), { ok: true });

    const second = await shareQuoteVersion(alice, replaceable.versionId);
    assert.ok(second.ok);
    assert.notEqual(second.share.token, first.token);
    assert.equal(await getSharedQuote(first.token, BEFORE_EXPIRY), null);
    assert.ok(await getSharedQuote(second.share.token, BEFORE_EXPIRY));
  });
});

describe("expiry and revocation are separate", () => {
  it("keeps an expired quote viewable, marked as no longer active", async () => {
    const prepared = await preparedQuote(alice, "Expiring quote");
    const { token } = await sendAndShare(alice, prepared.versionId, VALID_UNTIL);

    const active = await getSharedQuote(token, BEFORE_EXPIRY);
    assert.equal(active?.status, "sent");
    assert.equal(active?.expired, false);

    const expired = await getSharedQuote(token, AFTER_EXPIRY);
    assert.ok(expired, "an expired quote must remain viewable");
    assert.equal(expired.status, "expired");
    assert.equal(expired.expired, true);
    assert.deepEqual(expired.validUntil, VALID_UNTIL);
    // Expiry changes nothing about what was proposed.
    assert.deepEqual(expired.totals, EXPECTED_TOTALS);
  });

  it("never expires a quote sent without a validity date", async () => {
    const prepared = await preparedQuote(alice, "No expiry");
    const { token } = await sendAndShare(alice, prepared.versionId, null);

    const shared = await getSharedQuote(token, AFTER_EXPIRY);
    assert.equal(shared?.status, "sent");
    assert.equal(shared?.expired, false);
  });

  it("still refuses a revoked link for an expired quote", async () => {
    const prepared = await preparedQuote(alice, "Expired and revoked");
    const { token, shareId } = await sendAndShare(alice, prepared.versionId, VALID_UNTIL);

    assert.ok(await getSharedQuote(token, AFTER_EXPIRY));
    assert.deepEqual(await revokeQuoteShare(alice, shareId), { ok: true });
    assert.equal(await getSharedQuote(token, AFTER_EXPIRY), null);
  });
});
