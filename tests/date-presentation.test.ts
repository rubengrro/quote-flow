/**
 * A date the freelancer picked has to read back as the day they picked.
 *
 * `endOfLocalDay` turns "valid until the 30th" into the last instant of the 30th *where the
 * freelancer is*. Reading that instant back anywhere else can name a different day, which for a
 * validity date or a link expiry is a commercial statement that is simply untrue. `formatDate` is
 * the reverse of that conversion, and these tests pin the round trip and the two places it has to
 * agree with itself:
 *
 *   - the workspace, which knows its own timezone;
 *   - the client-facing share, which carries the sender's timezone so the page it renders and the
 *     PDF it offers cannot name different days.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import { createDeal } from "../lib/data/deals.ts";
import { getWorkspaceSetup } from "../lib/data/dashboard.ts";
import { getSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import {
  addQuoteItem,
  createQuoteForDeal,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import { createService } from "../lib/data/services.ts";
import { setWorkspaceSettings } from "../lib/data/workspace-settings.ts";
import { endOfLocalDay, formatDate, formatDateTime, parseCalendarDate } from "../lib/timezone.ts";
import { createWorkspace } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 1000,
  unitPriceMinor: 10000,
};

const AUCKLAND = "Pacific/Auckland";
const LOS_ANGELES = "America/Los_Angeles";

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");

let alice: string;
let bob: string;

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("reading a picked date back", () => {
  it("names the day that was picked, in the timezone it was picked in", () => {
    const date = parseCalendarDate("2026-09-30");
    assert.ok(date);

    for (const timezone of [AUCKLAND, LOS_ANGELES, "UTC", "Europe/Madrid"]) {
      const stored = endOfLocalDay(date, timezone);
      assert.equal(formatDate(stored, timezone), "Sep 30, 2026");
    }
  });

  it("would name a different day read in the wrong timezone, which is the bug it prevents", () => {
    const date = parseCalendarDate("2026-09-30");
    assert.ok(date);

    // The end of the 30th in Los Angeles is already the 1st in UTC. Formatting a stored instant
    // without the workspace's timezone is what used to show a client the wrong validity date.
    const stored = endOfLocalDay(date, LOS_ANGELES);
    assert.equal(formatDate(stored, LOS_ANGELES), "Sep 30, 2026");
    assert.equal(formatDate(stored, "UTC"), "Oct 1, 2026");
  });

  it("reads an event at the time of day it happened where the freelancer is", () => {
    const instant = new Date("2026-08-22T22:30:00.000Z");
    assert.equal(formatDateTime(instant, "UTC"), "Aug 22, 2026, 10:30 PM");
    assert.equal(formatDateTime(instant, AUCKLAND), "Aug 23, 2026, 10:30 AM");
  });
});

describe("the client-facing view", () => {
  it("carries the sender's timezone, so the page reads dates as the document does", async () => {
    await setWorkspaceSettings(alice, { timezone: LOS_ANGELES, defaultCurrency: "EUR" });

    const client = await createClient(alice, {
      name: "Late client",
      company: null,
      contactEmail: null,
    });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Timezone deal",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);

    const created = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(created.ok);
    assert.deepEqual(await addQuoteItem(alice, created.version.id, ITEM), { ok: true });

    const picked = parseCalendarDate("2026-09-30");
    assert.ok(picked);
    const validUntil = endOfLocalDay(picked, LOS_ANGELES);

    const sent = await sendQuoteVersion(alice, created.version.id, validUntil, SENT_AT);
    assert.ok(sent.ok);

    const shared = await shareQuoteVersion(alice, created.version.id);
    assert.ok(shared.ok);

    const view = await getSharedQuote(shared.share.token, SENT_AT);
    assert.ok(view);
    assert.equal(view.timezone, LOS_ANGELES);
    assert.ok(view.validUntil);
    // What the client reads is the day the freelancer chose, not the day it is in UTC.
    assert.equal(formatDate(view.validUntil, view.timezone), "Sep 30, 2026");
  });
});

describe("what a new workspace has", () => {
  it("counts only its own rows, so one workspace never sees another's setup", async () => {
    assert.deepEqual(await getWorkspaceSetup(bob), {
      clients: 0,
      deals: 0,
      services: 0,
      quoteTemplates: 0,
    });

    await createService(bob, {
      name: "Consulting",
      description: null,
      unitPriceMinor: 12000,
      currency: "EUR",
      unit: null,
    });
    const client = await createClient(bob, { name: "First", company: null, contactEmail: null });
    const deal = await createDeal(bob, {
      clientId: client.id,
      title: "First deal",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);

    assert.deepEqual(await getWorkspaceSetup(bob), {
      clients: 1,
      deals: 1,
      services: 1,
      quoteTemplates: 0,
    });
  });
});
