/**
 * Branding is how a workspace presents itself on client-facing documents — and, like every other
 * reusable definition in QuoteFlow, it is copied when used rather than followed.
 *
 * PRODUCT.md §11: "changes to reusable branding must not silently alter historical commercial
 * documents". These tests pin that, and what surrounds it:
 *
 *   - one branding configuration per workspace, created with defaults on first use;
 *   - colours are hex triplets and typefaces come from a fixed set — no arbitrary CSS;
 *   - a logo is an untrusted file: small allowlist, size cap, magic-byte check, generated key;
 *   - sending a quote or a contract snapshots the branding onto that version;
 *   - changing branding afterwards leaves every sent document exactly as it was presented;
 *   - a draft has no snapshot, and a revision starts a fresh one;
 *   - one workspace's logo is not reachable through another's share.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { MAX_LOGO_BYTES } from "../lib/brand-logo.ts";
import {
  DEFAULT_BRAND_ACCENT_COLOR,
  DEFAULT_BRAND_PRIMARY_COLOR,
  DEFAULT_BRAND_TYPOGRAPHY,
  brandStyle,
  isBrandColor,
  isBrandTypography,
  readableTextColor,
} from "../lib/branding.ts";
import { readSharedContractLogo, readSharedQuoteLogo } from "../lib/data/brand-logos.ts";
import {
  getBranding,
  parseBrandingInput,
  readUploadedLogo,
  setBranding,
  setBrandLogo,
  clearBrandLogo,
} from "../lib/data/branding.ts";
import { createClient } from "../lib/data/clients.ts";
import { shareContractVersion } from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { getSharedContract } from "../lib/data/contract-shares.ts";
import { createDeal } from "../lib/data/deals.ts";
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
import { quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const CONTRACT_SENT_AT = new Date("2026-08-26T09:00:00.000Z");
const REVISED_AT = new Date("2026-08-27T09:00:00.000Z");

const BRAND = {
  name: "Alice Design Studio",
  primaryColor: "#1f2937",
  accentColor: "#4f46e5",
  typography: "serif",
} as const;

const REBRAND = {
  name: "Alice & Co",
  primaryColor: "#7c2d12",
  accentColor: "#f59e0b",
  typography: "mono",
} as const;

function pngBytes(size = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

const LOGO = { contentType: "image/png", bytes: pngBytes() } as const;

function logoForm(file: File): FormData {
  const formData = new FormData();
  formData.append("logo", file);
  return formData;
}

function brandingForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

let alice: string;
let bob: string;

/** A deal with a draft quote holding one line, ready to send. */
async function draftQuote(workspaceId: string, name: string) {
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

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

/** The same, sent and shared — a document a client can actually open. */
async function sharedQuote(workspaceId: string, name: string) {
  const quote = await draftQuote(workspaceId, name);
  assert.ok((await sendQuoteVersion(workspaceId, quote.versionId, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, quote.versionId);
  assert.ok(share.ok);

  return { ...quote, token: share.share.token };
}

/** A sent, shared contract on an accepted quote. */
async function sharedContract(workspaceId: string, name: string) {
  const quote = await sharedQuote(workspaceId, name);
  assert.ok((await decideSharedQuote(quote.token, "accepted", null, ACCEPTED_AT)).ok);

  const contract = await createContractForDeal(workspaceId, quote.dealId);
  assert.ok(contract.ok);
  assert.deepEqual(
    await updateContractDraft(workspaceId, contract.version.id, {
      title: `${name} agreement`,
      body: "1. Scope. 2. Terms.",
    }),
    { ok: true },
  );
  assert.ok(
    (await sendContractVersion(workspaceId, contract.version.id, CONTRACT_SENT_AT)).ok,
  );

  const share = await shareContractVersion(workspaceId, contract.version.id);
  assert.ok(share.ok);

  return { dealId: quote.dealId, versionId: contract.version.id, token: share.share.token };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the workspace's branding", () => {
  it("starts from defaults and saves an edit", async () => {
    const initial = await getBranding(alice);
    assert.equal(initial.name, "Alice Design");
    assert.equal(initial.primaryColor, DEFAULT_BRAND_PRIMARY_COLOR);
    assert.equal(initial.accentColor, DEFAULT_BRAND_ACCENT_COLOR);
    assert.equal(initial.typography, DEFAULT_BRAND_TYPOGRAPHY);
    assert.equal(initial.logoKey, null);

    assert.deepEqual(await setBranding(alice, BRAND), { ok: true });

    const saved = await getBranding(alice);
    assert.equal(saved.name, BRAND.name);
    assert.equal(saved.primaryColor, BRAND.primaryColor);
    assert.equal(saved.typography, "serif");
    // Still one row: asking again does not create a second configuration.
    assert.equal(saved.id, initial.id);
  });

  it("keeps each workspace's branding to itself", async () => {
    assert.deepEqual(await setBranding(alice, BRAND), { ok: true });

    const bobBranding = await getBranding(bob);
    assert.equal(bobBranding.name, "Bob Studio");
    assert.equal(bobBranding.primaryColor, DEFAULT_BRAND_PRIMARY_COLOR);
    assert.notEqual(bobBranding.id, (await getBranding(alice)).id);
  });

  it("accepts only hex colours and supported typefaces", () => {
    const parsed = parseBrandingInput(
      brandingForm({
        name: "Alice Design Studio",
        primaryColor: "#1F2937",
        accentColor: "#4f46e5",
        typography: "serif",
      }),
    );
    assert.ok(parsed.ok);
    // Normalized, so #1F2937 and #1f2937 are one value.
    assert.equal(parsed.value.primaryColor, "#1f2937");

    // Anything that is not a hex triplet is a field error, not something stored.
    for (const primaryColor of [
      "red",
      "rgb(255,0,0)",
      "var(--x)",
      "url(javascript:alert(1))",
      "#fff",
      "#1f2937; background: url(x)",
    ]) {
      const bad = parseBrandingInput(
        brandingForm({ name: "X", primaryColor, accentColor: "#4f46e5", typography: "sans" }),
      );
      assert.equal(bad.ok, false, primaryColor);
    }

    for (const typography of ["Comic Sans", "https://fonts.example/font.woff2", ""]) {
      const bad = parseBrandingInput(
        brandingForm({
          name: "X",
          primaryColor: "#1f2937",
          accentColor: "#4f46e5",
          typography,
        }),
      );
      assert.equal(bad.ok, false, typography);
    }

    const noName = parseBrandingInput(
      brandingForm({ primaryColor: "#1f2937", accentColor: "#4f46e5", typography: "sans" }),
    );
    assert.ok(!noName.ok);
    assert.ok(noName.fieldErrors.name);
  });

  it("renders only values that passed validation", () => {
    // A snapshot written before validation existed, or corrupted, still cannot inject CSS.
    const style = brandStyle({
      name: "X",
      logoUrl: null,
      primaryColor: "red; background: url(x)",
      accentColor: "#4f46e5",
      typography: "sans",
    });
    assert.equal(style["--brand-primary"], DEFAULT_BRAND_PRIMARY_COLOR);
    assert.equal(style["--brand-accent"], "#4f46e5");
    assert.ok(style["--brand-font"]?.includes("sans-serif"));

    assert.equal(isBrandColor("#1f2937"), true);
    assert.equal(isBrandColor("#1F2937"), false);
    assert.equal(isBrandTypography("serif"), true);
    assert.equal(isBrandTypography("Comic Sans"), false);
  });

  it("keeps text on the accent readable whatever colour was chosen", () => {
    // The accent is a background on client-facing documents, and any hex triplet is allowed —
    // fixed white text would vanish on a pale one.
    assert.equal(readableTextColor("#ffffff"), "#000000");
    assert.equal(readableTextColor("#fde047"), "#000000");
    assert.equal(readableTextColor("#000000"), "#ffffff");
    assert.equal(readableTextColor("#4f46e5"), "#ffffff");

    // A value that could not have been stored still produces a colour rather than nothing.
    assert.equal(readableTextColor("not a colour"), "#ffffff");

    const pale = brandStyle({
      name: "X",
      logoUrl: null,
      primaryColor: "#18181b",
      accentColor: "#fde047",
      typography: "sans",
    });
    assert.equal(pale["--brand-on-accent"], "#000000");
  });
});

describe("the logo", () => {
  it("accepts a small PNG and stores it under a generated key", async () => {
    const parsed = await readUploadedLogo(
      logoForm(new File([pngBytes()], "../../../.env", { type: "image/png" })),
    );
    assert.ok(parsed.ok);

    const stored = await setBrandLogo(alice, parsed.value);
    assert.ok(stored.ok);
    // The client's own filename decides nothing: the key is a uuid plus the allowlisted extension.
    assert.match(stored.logoKey, /^[0-9a-f-]{36}\.png$/);
    assert.equal((await getBranding(alice)).logoKey, stored.logoKey);
  });

  it("refuses anything but a small raster image", async () => {
    const missing = await readUploadedLogo(new FormData());
    assert.ok(!missing.ok);
    assert.ok(missing.fieldErrors.logo);

    for (const [name, type] of [
      ["logo.svg", "image/svg+xml"],
      ["logo.html", "text/html"],
      ["logo.pdf", "application/pdf"],
    ] as const) {
      const parsed = await readUploadedLogo(logoForm(new File([pngBytes()], name, { type })));
      assert.equal(parsed.ok, false, type);
    }

    // A renamed script announcing itself as a PNG gets no further than the magic bytes.
    const disguised = await readUploadedLogo(
      logoForm(new File(["<script>alert(1)</script>"], "logo.png", { type: "image/png" })),
    );
    assert.ok(!disguised.ok);

    const tooBig = await readUploadedLogo(
      logoForm(new File([pngBytes(MAX_LOGO_BYTES + 1)], "logo.png", { type: "image/png" })),
    );
    assert.ok(!tooBig.ok);
  });

  it("is reachable through a share that presents it, and not across workspaces", async () => {
    assert.ok((await setBrandLogo(alice, LOGO)).ok);
    const aliceQuote = await sharedQuote(alice, "Alice branded");
    const bobQuote = await sharedQuote(bob, "Bob unbranded");

    const served = await readSharedQuoteLogo(aliceQuote.token);
    assert.ok(served);
    assert.equal(served.contentType, "image/png");
    assert.deepEqual(served.bytes, LOGO.bytes);

    // Bob's workspace has no logo, so his share serves none — and no token but the right one
    // reaches Alice's.
    assert.equal(await readSharedQuoteLogo(bobQuote.token), null);
    assert.equal(await readSharedQuoteLogo("not-a-token"), null);
    assert.equal(await readSharedContractLogo(aliceQuote.token), null);
  });

  it("keeps serving on documents already sent after it is replaced or removed", async () => {
    assert.ok((await setBrandLogo(alice, LOGO)).ok);
    const quote = await sharedQuote(alice, "Logo frozen");
    const sentKey = (await getQuoteForDeal(alice, quote.dealId))?.version.brandLogoKey;
    assert.ok(sentKey);

    // Replace it, then remove it entirely.
    const replacement = { contentType: "image/png", bytes: pngBytes(128) } as const;
    assert.ok((await setBrandLogo(alice, replacement)).ok);
    assert.deepEqual(await clearBrandLogo(alice), { ok: true });
    assert.equal((await getBranding(alice)).logoKey, null);

    // The sent document still names — and still serves — the file it was presented with.
    assert.equal((await getQuoteForDeal(alice, quote.dealId))?.version.brandLogoKey, sentKey);
    const served = await readSharedQuoteLogo(quote.token);
    assert.deepEqual(served?.bytes, LOGO.bytes);
  });
});

describe("branding on a sent document", () => {
  it("is snapshotted onto a quote version when it is sent", async () => {
    assert.deepEqual(await setBranding(alice, BRAND), { ok: true });
    assert.ok((await setBrandLogo(alice, LOGO)).ok);

    const quote = await sharedQuote(alice, "Snapshotted");

    const stored = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);
    assert.equal(stored?.brandName, BRAND.name);
    assert.equal(stored?.brandPrimaryColor, BRAND.primaryColor);
    assert.equal(stored?.brandAccentColor, BRAND.accentColor);
    assert.equal(stored?.brandTypography, "serif");
    assert.ok(stored?.brandLogoKey);

    const view = await getSharedQuote(quote.token, SENT_AT);
    assert.equal(view?.brand.name, BRAND.name);
    assert.equal(view?.brand.primaryColor, BRAND.primaryColor);
    assert.equal(view?.brand.typography, "serif");
    assert.equal(view?.brand.logoUrl, `/q/${quote.token}/logo`);
    // The route is what a client gets — never the storage key.
    assert.ok(!JSON.stringify(view).includes(stored?.brandLogoKey ?? "never"));
  });

  it("is snapshotted onto a contract version when it is sent", async () => {
    assert.deepEqual(await setBranding(alice, BRAND), { ok: true });
    const contract = await sharedContract(alice, "Contract branded");

    const view = await getSharedContract(contract.token);
    assert.equal(view?.brand.name, BRAND.name);
    assert.equal(view?.brand.accentColor, BRAND.accentColor);
    assert.equal(view?.brand.typography, "serif");
  });

  it("does not change when the workspace rebrands afterwards", async () => {
    assert.deepEqual(await setBranding(alice, BRAND), { ok: true });
    const quote = await sharedQuote(alice, "Before rebrand");
    const contract = await sharedContract(alice, "Contract before rebrand");

    assert.deepEqual(await setBranding(alice, REBRAND), { ok: true });
    assert.equal((await getBranding(alice)).name, REBRAND.name);

    // PRODUCT.md §11: a document a client holds still presents what it was sent with.
    const quoteView = await getSharedQuote(quote.token, SENT_AT);
    assert.equal(quoteView?.brand.name, BRAND.name);
    assert.equal(quoteView?.brand.primaryColor, BRAND.primaryColor);
    assert.equal(quoteView?.brand.typography, "serif");

    const contractView = await getSharedContract(contract.token);
    assert.equal(contractView?.brand.name, BRAND.name);
    assert.equal(contractView?.brand.accentColor, BRAND.accentColor);
  });

  it("leaves a draft unsnapshotted, and gives a revision its own", async () => {
    assert.deepEqual(await setBranding(alice, BRAND), { ok: true });
    const draft = await draftQuote(alice, "Still a draft");

    // A draft carries no snapshot: it renders from the workspace's current branding.
    const beforeSending = await getQuoteForDeal(alice, draft.dealId);
    assert.equal(beforeSending?.version.brandName, null);
    assert.equal(beforeSending?.version.brandTypography, null);

    // A revision starts fresh too, and takes the branding current when *it* is sent.
    const quote = await sharedQuote(alice, "Then revised");
    assert.ok(
      (await decideSharedQuote(quote.token, "changes_requested", "Cheaper.", ACCEPTED_AT)).ok,
    );
    assert.deepEqual(await setBranding(alice, REBRAND), { ok: true });

    const revision = await createQuoteRevision(alice, quote.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.equal(revision.version.brandName, null);

    assert.deepEqual(await addQuoteItem(alice, revision.version.id, ITEM), { ok: true });
    assert.ok((await sendQuoteVersion(alice, revision.version.id, null, REVISED_AT)).ok);

    const stored = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, revision.version.id))
    ).at(0);
    assert.equal(stored?.brandName, REBRAND.name);
    assert.equal(stored?.brandTypography, "mono");

    // And version 1 still shows what it was sent with.
    const original = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);
    assert.equal(original?.brandName, BRAND.name);
  });

  it("falls back to defaults for a version sent before branding existed", async () => {
    const quote = await sharedQuote(bob, "No branding row");
    // Simulate a version stored before the snapshot columns were written.
    db.update(quoteVersions)
      .set({
        brandName: null,
        brandLogoKey: null,
        brandPrimaryColor: null,
        brandAccentColor: null,
        brandTypography: null,
      })
      .where(eq(quoteVersions.id, quote.versionId))
      .run();

    const view = await getSharedQuote(quote.token, SENT_AT);
    assert.equal(view?.brand.name, "Bob Studio");
    assert.equal(view?.brand.primaryColor, DEFAULT_BRAND_PRIMARY_COLOR);
    assert.equal(view?.brand.typography, DEFAULT_BRAND_TYPOGRAPHY);
    assert.equal(view?.brand.logoUrl, null);
  });
});
