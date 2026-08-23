/**
 * A notification says that something happened. It never says what a document *is*.
 *
 * PRODUCT.md §5 defines one as an event needing the freelancer's attention, and §8 asks the product
 * to notify of meaningful client actions. These tests pin that, and the lines around it:
 *
 *   - each supported client action records exactly one notification, in the same transaction as
 *     the event itself, so a refused or raced action leaves none;
 *   - the workspace comes from the already-authorized share, never from anything a client sent;
 *   - reading is scoped to one workspace, and another's ids update nothing and reveal nothing;
 *   - read state touches the notification and nothing else — no deal, quote, or contract moves;
 *   - a client-facing payload never mentions notifications at all.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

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
  getContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../lib/data/notifications.ts";
import {
  decideSharedQuote,
  getSharedQuote,
  revokeQuoteShare,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import { notifications, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const DECIDED_AT = new Date("2026-08-25T10:00:00.000Z");
const LATER = new Date("2026-08-26T10:00:00.000Z");

const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

function pdfBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(256);
  bytes.set([0x25, 0x50, 0x44, 0x46]);
  return bytes;
}

const UPLOAD = {
  fileName: "signed.pdf",
  contentType: "application/pdf",
  bytes: pdfBytes(),
} as const;

let alice: string;
let bob: string;

/** A sent, shared quote — the state a client can act on. */
async function sharedQuote(workspaceId: string, name: string) {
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
    contractRequired: true,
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
    clientName: `${name} client`,
  };
}

/** The same, carried through to a sent, shared contract. */
async function sharedContract(workspaceId: string, name: string) {
  const quote = await sharedQuote(workspaceId, name);
  assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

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

  return {
    dealId: quote.dealId,
    versionId: contract.version.id,
    token: share.share.token,
    clientName: quote.clientName,
  };
}

/** Notifications for one deal, so a test reads only what it caused. */
async function forDeal(workspaceId: string, dealId: string) {
  const all = await listNotifications(workspaceId);
  const rows = await db.select().from(notifications).where(eq(notifications.dealId, dealId));
  const ids = new Set(rows.map((row) => row.id));
  return all.filter((notification) => ids.has(notification.id));
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("client actions a freelancer should see", () => {
  it("records one when a client accepts a quote", async () => {
    const quote = await sharedQuote(alice, "Accepted");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    const listed = await forDeal(alice, quote.dealId);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.message, `${quote.clientName} accepted the quote`);
    assert.equal(listed[0]?.href, `/deals/${quote.dealId}/quote`);
    assert.deepEqual(listed[0]?.createdAt, DECIDED_AT);
    assert.equal(listed[0]?.read, false);
  });

  it("records one when a client declines, and one when they ask for changes", async () => {
    const rejected = await sharedQuote(alice, "Declined");
    assert.ok((await decideSharedQuote(rejected.token, "rejected", "No thanks.", DECIDED_AT)).ok);

    const changes = await sharedQuote(alice, "Changes");
    assert.ok(
      (await decideSharedQuote(changes.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok,
    );

    assert.equal((await forDeal(alice, rejected.dealId))[0]?.message, `${rejected.clientName} declined the quote`);
    assert.equal(
      (await forDeal(alice, changes.dealId))[0]?.message,
      `${changes.clientName} asked for changes to the quote`,
    );
  });

  it("records one when a client signs a contract", async () => {
    const contract = await sharedContract(alice, "Signed");
    assert.ok((await signSharedContract(contract.token, SIGNER, LATER)).ok);

    const listed = await forDeal(alice, contract.dealId);
    // The quote acceptance that led here is its own notification; this is the second.
    assert.equal(listed.length, 2);
    assert.equal(listed[0]?.message, `${contract.clientName} signed the contract`);
    assert.equal(listed[0]?.href, `/deals/${contract.dealId}/contract`);
  });

  it("records one when a client asks for contract changes", async () => {
    const contract = await sharedContract(alice, "Contract changes");
    assert.ok((await requestContractChanges(contract.token, "Shorter term.", LATER)).ok);

    const listed = await forDeal(alice, contract.dealId);
    assert.equal(listed[0]?.message, `${contract.clientName} asked for changes to the contract`);
    assert.equal(listed[0]?.href, `/deals/${contract.dealId}/contract`);
  });

  it("records one when a client returns a signed document", async () => {
    const contract = await sharedContract(alice, "Returned");
    assert.ok((await submitSignedDocument(contract.token, UPLOAD, LATER)).ok);

    const listed = await forDeal(alice, contract.dealId);
    assert.equal(listed[0]?.message, `${contract.clientName} returned a signed contract`);
    assert.equal(listed[0]?.href, `/deals/${contract.dealId}/contract`);
  });
});

describe("what does not produce one", () => {
  it("stays silent when a client action is refused", async () => {
    const quote = await sharedQuote(alice, "Refused");
    assert.deepEqual(await revokeQuoteShare(alice, quote.shareId), { ok: true });

    // A revoked link cannot decide, so there is nothing to tell anyone about.
    assert.deepEqual(await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT), {
      ok: false,
      reason: "not-found",
    });
    assert.deepEqual(await forDeal(alice, quote.dealId), []);

    // Nor does an unknown token.
    assert.deepEqual(await decideSharedQuote("a".repeat(64), "accepted", null, DECIDED_AT), {
      ok: false,
      reason: "not-found",
    });
  });

  it("stays silent when a second decision loses the race", async () => {
    const quote = await sharedQuote(alice, "Decided once");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    // The version is decided; the double submit is refused and adds nothing.
    assert.deepEqual(await decideSharedQuote(quote.token, "rejected", null, LATER), {
      ok: false,
      reason: "not-decidable",
    });
    assert.equal((await forDeal(alice, quote.dealId)).length, 1);
  });

  it("says nothing about the freelancer's own work", async () => {
    // Sending a quote, sharing it, and drafting a contract are all freelancer actions.
    const contract = await sharedContract(alice, "Freelancer work");

    // Exactly one notification exists for this deal: the client's acceptance.
    const listed = await forDeal(alice, contract.dealId);
    assert.equal(listed.length, 1);
    assert.ok(listed[0]?.message.includes("accepted the quote"));
  });
});

describe("ownership", () => {
  it("belongs to the workspace behind the document, not to anything a client sent", async () => {
    const aliceQuote = await sharedQuote(alice, "Alice's");
    const bobQuote = await sharedQuote(bob, "Bob's");

    assert.ok((await decideSharedQuote(aliceQuote.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(bobQuote.token, "rejected", null, DECIDED_AT)).ok);

    const aliceRows = await listNotifications(alice);
    const bobRows = await listNotifications(bob);

    assert.ok(aliceRows.some((row) => row.message.includes("Alice's client")));
    assert.ok(!aliceRows.some((row) => row.message.includes("Bob's client")));
    assert.ok(bobRows.some((row) => row.message.includes("Bob's client")));
    assert.ok(!bobRows.some((row) => row.message.includes("Alice's client")));
  });

  it("refuses another workspace's notification id", async () => {
    const quote = await sharedQuote(alice, "Not Bob's notification");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    const listed = await forDeal(alice, quote.dealId);
    const id = listed[0]?.id;
    assert.ok(id);

    // Not found, never forbidden: Bob learns nothing about whether it exists.
    assert.deepEqual(await markNotificationRead(bob, id, LATER), {
      ok: false,
      reason: "unknown-notification",
    });
    assert.equal((await forDeal(alice, quote.dealId))[0]?.read, false);
  });

  it("never appears in a client-facing payload", async () => {
    const contract = await sharedContract(alice, "No leakage");
    assert.ok((await requestContractChanges(contract.token, "Shorter.", LATER)).ok);

    const contractView = JSON.stringify(await getSharedContract(contract.token, LATER));
    assert.ok(!contractView.includes("notification"));
    assert.ok(!contractView.includes("asked for changes to the contract"));

    const quote = await sharedQuote(alice, "Quote no leakage");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);
    const quoteView = JSON.stringify(await getSharedQuote(quote.token, DECIDED_AT));
    assert.ok(!quoteView.includes("notification"));
    assert.ok(!quoteView.includes("accepted the quote"));
  });
});

describe("read state", () => {
  it("counts unread, marks one read, and leaves the rest alone", async () => {
    const first = await sharedQuote(bob, "First unread");
    const second = await sharedQuote(bob, "Second unread");
    assert.ok((await decideSharedQuote(first.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(second.token, "rejected", null, DECIDED_AT)).ok);

    const before = await countUnreadNotifications(bob);
    assert.ok(before >= 2);

    const target = (await forDeal(bob, first.dealId))[0];
    assert.ok(target);
    assert.deepEqual(await markNotificationRead(bob, target.id, LATER), { ok: true });

    assert.equal(await countUnreadNotifications(bob), before - 1);
    assert.equal((await forDeal(bob, first.dealId))[0]?.read, true);
    assert.equal((await forDeal(bob, second.dealId))[0]?.read, false);

    // Marking it again is success, not an error.
    assert.deepEqual(await markNotificationRead(bob, target.id, LATER), { ok: true });
  });

  it("marks all read for this workspace only", async () => {
    const aliceQuote = await sharedQuote(alice, "Alice bulk");
    const bobQuote = await sharedQuote(bob, "Bob bulk");
    assert.ok((await decideSharedQuote(aliceQuote.token, "accepted", null, DECIDED_AT)).ok);
    assert.ok((await decideSharedQuote(bobQuote.token, "accepted", null, DECIDED_AT)).ok);

    const bobUnreadBefore = await countUnreadNotifications(bob);
    assert.ok(bobUnreadBefore > 0);

    const result = await markAllNotificationsRead(alice, LATER);
    assert.ok(result.ok);
    assert.equal(await countUnreadNotifications(alice), 0);
    // Bob's are untouched.
    assert.equal(await countUnreadNotifications(bob), bobUnreadBefore);
  });

  it("changes nothing about the deal or the documents", async () => {
    const contract = await sharedContract(alice, "State untouched");
    assert.ok((await signSharedContract(contract.token, SIGNER, LATER)).ok);

    const dealBefore = await getDeal(alice, contract.dealId);
    const quoteBefore = (
      await db
        .select()
        .from(quoteVersions)
        .where(eq(quoteVersions.id, (await getQuoteForDeal(alice, contract.dealId))!.version.id))
    ).at(0);
    const contractBefore = await getContractForDeal(alice, contract.dealId);

    await markAllNotificationsRead(alice, LATER);

    assert.deepEqual(await getDeal(alice, contract.dealId), dealBefore);
    assert.deepEqual(
      (
        await db
          .select()
          .from(quoteVersions)
          .where(eq(quoteVersions.id, quoteBefore!.id))
      ).at(0),
      quoteBefore,
    );
    assert.deepEqual(await getContractForDeal(alice, contract.dealId), contractBefore);
  });
});
