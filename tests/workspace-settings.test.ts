/**
 * A workspace has two preferences, and both are about what happens *next*.
 *
 * The timezone decides what a calendar date means — a quote's validity, a link's expiry, the
 * dashboard's week — and never touches a stored instant. The default currency is a creation
 * convenience and can reach nothing that already exists.
 *
 * These tests pin both, and the line between them and history:
 *
 *   - only identifiers the runtime recognises, and only supported currencies;
 *   - a date resolves to the end of that day *where the freelancer is*;
 *   - weeks move with the timezone while the events inside them do not;
 *   - changing either setting leaves every existing record byte-identical;
 *   - existing workspaces fall back to documented defaults rather than a guess.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import { getDashboardKpis } from "../lib/data/dashboard.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import {
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  parseQuoteSendInput,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import { createService } from "../lib/data/services.ts";
import {
  DEFAULT_WORKSPACE_CURRENCY,
  parseWorkspaceSettingsInput,
  setWorkspaceSettings,
} from "../lib/data/workspace-settings.ts";
import { DEFAULT_TIMEZONE, endOfLocalDay, isTimezone, parseCalendarDate } from "../lib/timezone.ts";
import { quoteVersions, workspaces } from "../lib/db/schema.ts";
import { isWithinWeek, weekOf } from "../lib/week.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const NOW = new Date("2026-08-20T10:00:00.000Z");
const SENT_AT = new Date("2026-08-24T09:00:00.000Z");
const DECIDED_AT = new Date("2026-08-26T15:00:00.000Z");

const AUCKLAND = "Pacific/Auckland";
const LOS_ANGELES = "America/Los_Angeles";

let alice: string;
let bob: string;

function settingsForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

/** Reads the stored settings straight from the row. */
async function storedSettings(workspaceId: string) {
  const row = (await db.select().from(workspaces).where(eq(workspaces.id, workspaceId))).at(0);
  assert.ok(row);
  return { timezone: row.timezone, defaultCurrency: row.defaultCurrency };
}

/** A deal with a sent quote, for proving that settings changes leave history alone. */
async function sentQuote(workspaceId: string, name: string) {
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

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, quote.version.id, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, quote.version.id, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, quote.version.id);
  assert.ok(share.ok);

  return { dealId: deal.deal.id, versionId: quote.version.id, token: share.share.token };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the settings themselves", () => {
  it("starts every workspace on documented defaults", async () => {
    const fresh = createWorkspace("Fresh Studio");
    const settings = await storedSettings(fresh);

    // UTC is exactly how dates behaved before a workspace could have a timezone, so an existing
    // row inherits its own previous behaviour rather than a guess.
    assert.equal(settings.timezone, DEFAULT_TIMEZONE);
    assert.equal(settings.timezone, "UTC");
    assert.equal(settings.defaultCurrency, DEFAULT_WORKSPACE_CURRENCY);
  });

  it("accepts identifiers the runtime knows, and refuses the rest", () => {
    for (const timezone of [DEFAULT_TIMEZONE, AUCKLAND, LOS_ANGELES, "Europe/Madrid"]) {
      const parsed = parseWorkspaceSettingsInput(
        settingsForm({ timezone, defaultCurrency: "EUR" }),
      );
      assert.ok(parsed.ok, timezone);
      assert.equal(parsed.value.timezone, timezone);
      assert.equal(isTimezone(timezone), true);
    }

    for (const timezone of ["", "Mars/Olympus", "GMT+2", "Europe/Nowhere", "x".repeat(100)]) {
      const parsed = parseWorkspaceSettingsInput(
        settingsForm({ timezone, defaultCurrency: "EUR" }),
      );
      assert.equal(parsed.ok, false, timezone);
      assert.equal(isTimezone(timezone), false, timezone);
    }
  });

  it("accepts only supported currencies", () => {
    const parsed = parseWorkspaceSettingsInput(
      settingsForm({ timezone: "UTC", defaultCurrency: "JPY" }),
    );
    assert.ok(parsed.ok);
    assert.equal(parsed.value.defaultCurrency, "JPY");

    for (const defaultCurrency of ["", "XXX", "eur"]) {
      assert.equal(
        parseWorkspaceSettingsInput(settingsForm({ timezone: "UTC", defaultCurrency })).ok,
        false,
        defaultCurrency,
      );
    }
  });

  it("saves them per workspace", async () => {
    assert.deepEqual(
      await setWorkspaceSettings(alice, { timezone: AUCKLAND, defaultCurrency: "USD" }),
      { ok: true },
    );

    assert.deepEqual(await storedSettings(alice), {
      timezone: AUCKLAND,
      defaultCurrency: "USD",
    });
    // Bob's are untouched: these belong to a workspace, not to the product.
    assert.deepEqual(await storedSettings(bob), {
      timezone: "UTC",
      defaultCurrency: DEFAULT_WORKSPACE_CURRENCY,
    });
  });
});

describe("what a calendar date means", () => {
  it("ends a quote's validity at the local end of day", () => {
    const date = parseCalendarDate("2026-08-31");
    assert.ok(date);

    // The same date is a different instant in each workspace, because "the 31st" is local.
    assert.equal(endOfLocalDay(date, "UTC").toISOString(), "2026-08-31T23:59:59.999Z");
    assert.equal(endOfLocalDay(date, AUCKLAND).toISOString(), "2026-08-31T11:59:59.999Z");
    assert.equal(endOfLocalDay(date, LOS_ANGELES).toISOString(), "2026-09-01T06:59:59.999Z");

    // And that is what a submitted validity date resolves to.
    const form = new FormData();
    form.append("validUntil", "2026-08-31");

    const utc = parseQuoteSendInput(form, NOW, "UTC");
    assert.ok(utc.ok);
    assert.equal(utc.value?.toISOString(), "2026-08-31T23:59:59.999Z");

    const auckland = parseQuoteSendInput(form, NOW, AUCKLAND);
    assert.ok(auckland.ok);
    assert.equal(auckland.value?.toISOString(), "2026-08-31T11:59:59.999Z");
  });

  it("refuses a date that does not exist, in any timezone", () => {
    assert.equal(parseCalendarDate("2026-02-31"), null);
    assert.equal(parseCalendarDate("2026-13-01"), null);
    assert.equal(parseCalendarDate("31-08-2026"), null);

    const form = new FormData();
    form.append("validUntil", "2026-02-31");
    assert.equal(parseQuoteSendInput(form, NOW, AUCKLAND).ok, false);
  });

  it("moves dashboard weeks with the timezone, without moving any event", async () => {
    const workspace = createWorkspace("Week Timezone Studio");
    const quote = await sentQuote(workspace, "Closed Sunday evening");

    // Sunday 20:00 UTC — still Sunday in Los Angeles, already Monday in Auckland.
    const closedAt = new Date("2026-08-30T20:00:00.000Z");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, closedAt)).ok);

    // The stored instant is the same for everyone.
    assert.deepEqual((await getDeal(workspace, quote.dealId))?.closedAt, closedAt);

    const laWeek = weekOf(closedAt, LOS_ANGELES);
    const aucklandWeek = weekOf(closedAt, AUCKLAND);
    assert.equal(isWithinWeek(closedAt, laWeek), true);
    assert.equal(isWithinWeek(closedAt, aucklandWeek), true);
    // Different windows, though: they do not start at the same moment.
    assert.notEqual(laWeek.start.toISOString(), aucklandWeek.start.toISOString());

    // The deal is counted in the week each workspace would call it.
    assert.equal((await getDashboardKpis(workspace, laWeek)).wonDeals, 1);
    assert.equal((await getDashboardKpis(workspace, aucklandWeek)).wonDeals, 1);
    // ...and not in the neighbouring Auckland week, which had already ended.
    const previousAuckland = weekOf(new Date("2026-08-26T00:00:00.000Z"), AUCKLAND);
    assert.equal((await getDashboardKpis(workspace, previousAuckland)).wonDeals, 0);
  });
});

describe("changing settings changes nothing that exists", () => {
  it("leaves sent quotes and closed deals exactly as they were", async () => {
    const workspace = createWorkspace("History Studio");
    const quote = await sentQuote(workspace, "Already sent");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, DECIDED_AT)).ok);

    const versionBefore = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);
    const dealBefore = await getDeal(workspace, quote.dealId);

    assert.deepEqual(
      await setWorkspaceSettings(workspace, {
        timezone: LOS_ANGELES,
        defaultCurrency: "JPY",
      }),
      { ok: true },
    );

    const versionAfter = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);

    // Every instant and every amount is byte-identical: the currency is a creation default, and
    // the timezone changes what a *future* date means, not what a stored one was.
    assert.deepEqual(versionAfter, versionBefore);
    assert.deepEqual(await getDeal(workspace, quote.dealId), dealBefore);
    assert.equal(versionAfter?.currency, "EUR");
    assert.deepEqual(dealBefore?.closedAt, DECIDED_AT);
  });

  it("leaves existing services and their currencies alone", async () => {
    const workspace = createWorkspace("Catalog Studio");
    const service = await createService(workspace, {
      name: "UI design",
      description: null,
      unitPriceMinor: 8000,
      currency: "EUR",
      unit: "hour",
    });

    assert.deepEqual(
      await setWorkspaceSettings(workspace, { timezone: "UTC", defaultCurrency: "USD" }),
      { ok: true },
    );

    const { getService } = await import("../lib/data/services.ts");
    assert.deepEqual(await getService(workspace, service.id), service);
  });

  it("is a creation default only, so a new deal starts in it", async () => {
    const workspace = createWorkspace("Default Currency Studio");
    assert.deepEqual(
      await setWorkspaceSettings(workspace, { timezone: "UTC", defaultCurrency: "JPY" }),
      { ok: true },
    );

    // The form preselects it; a deal still fixes its own currency, and may be told otherwise.
    const settings = await storedSettings(workspace);
    assert.equal(settings.defaultCurrency, "JPY");

    const client = await createClient(workspace, {
      name: "Yen client",
      company: null,
      contactEmail: null,
    });
    const inDefault = await createDeal(workspace, {
      clientId: client.id,
      title: "Priced in the default",
      description: null,
      currency: settings.defaultCurrency,
      contractRequired: false,
    });
    assert.ok(inDefault.ok);
    assert.equal(inDefault.deal.currency, "JPY");

    const overridden = await createDeal(workspace, {
      clientId: client.id,
      title: "Priced in something else",
      description: null,
      currency: "GBP",
      contractRequired: false,
    });
    assert.ok(overridden.ok);
    assert.equal(overridden.deal.currency, "GBP");

    // Changing the default afterwards does not touch either.
    assert.deepEqual(
      await setWorkspaceSettings(workspace, { timezone: "UTC", defaultCurrency: "EUR" }),
      { ok: true },
    );
    assert.equal((await getDeal(workspace, inDefault.deal.id))?.currency, "JPY");
    assert.equal((await getDeal(workspace, overridden.deal.id))?.currency, "GBP");
    assert.equal((await getQuoteForDeal(workspace, inDefault.deal.id)), null);
  });
});
