/**
 * Protects the invariant the whole product rests on: data belonging to one freelancer must
 * never be reachable from another freelancer's workspace.
 *
 * These run against the real query functions and the real generated migrations, so a query
 * that loses its workspace scope — or a write that starts trusting a submitted id — fails here.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient, getClient, listClients } from "../lib/data/clients.ts";
import { createDeal, getDeal, listDeals } from "../lib/data/deals.ts";
import { createWorkspace } from "./support.ts";

let alice: string;
let bob: string;
let aliceClientId: string;
let bobClientId: string;
let aliceDealId: string;
let bobDealId: string;

before(async () => {
  alice = createWorkspace("Alice");
  bob = createWorkspace("Bob");

  const aliceClient = await createClient(alice, {
    name: "Acme Inc.",
    company: "Acme",
    contactEmail: "buyer@acme.test",
  });
  aliceClientId = aliceClient.id;

  const bobClient = await createClient(bob, {
    name: "Globex",
    company: null,
    contactEmail: null,
  });
  bobClientId = bobClient.id;

  const aliceDeal = await createDeal(alice, {
    clientId: aliceClientId,
    title: "Website redesign",
    description: null,
    currency: "EUR",
    contractRequired: false,
  });
  assert.ok(aliceDeal.ok);
  aliceDealId = aliceDeal.deal.id;

  const bobDeal = await createDeal(bob, {
    clientId: bobClientId,
    title: "API integration",
    description: null,
    currency: "USD",
    contractRequired: false,
  });
  assert.ok(bobDeal.ok);
  bobDealId = bobDeal.deal.id;
});

describe("clients", () => {
  it("lists only the workspace's own clients", async () => {
    const forAlice = await listClients(alice);
    assert.deepEqual(
      forAlice.map((client) => client.name),
      ["Acme Inc."],
    );

    const forBob = await listClients(bob);
    assert.deepEqual(
      forBob.map((client) => client.name),
      ["Globex"],
    );
  });

  it("does not return another workspace's client by id", async () => {
    assert.equal(await getClient(bob, aliceClientId), null);
    assert.equal(await getClient(alice, bobClientId), null);
  });

  it("still finds the client in its own workspace", async () => {
    const client = await getClient(alice, aliceClientId);
    assert.equal(client?.name, "Acme Inc.");
  });
});

describe("deals", () => {
  it("lists only the workspace's own deals", async () => {
    const forAlice = await listDeals(alice);
    assert.deepEqual(
      forAlice.map((deal) => deal.title),
      ["Website redesign"],
    );

    const forBob = await listDeals(bob);
    assert.deepEqual(
      forBob.map((deal) => deal.title),
      ["API integration"],
    );
  });

  it("does not return another workspace's deal by id", async () => {
    assert.equal(await getDeal(bob, aliceDealId), null);
    assert.equal(await getDeal(alice, bobDealId), null);
  });

  it("still finds the deal in its own workspace", async () => {
    const deal = await getDeal(alice, aliceDealId);
    assert.equal(deal?.title, "Website redesign");
    assert.equal(deal?.clientName, "Acme Inc.");
  });

  it("refuses to create a deal against a client from another workspace", async () => {
    const result = await createDeal(bob, {
      clientId: aliceClientId,
      title: "Stolen opportunity",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });

    assert.deepEqual(result, { ok: false, reason: "unknown-client" });
    // And nothing was written.
    assert.equal((await listDeals(bob)).length, 1);
  });
});

describe("deal creation", () => {
  it("records the currency chosen for the deal and starts it open", async () => {
    const deal = await getDeal(bob, bobDealId);
    assert.equal(deal?.currency, "USD");
    assert.equal(deal?.status, "open");
    // Alice's deal keeps its own currency: nothing normalises across deals.
    assert.equal((await getDeal(alice, aliceDealId))?.currency, "EUR");
  });
});
