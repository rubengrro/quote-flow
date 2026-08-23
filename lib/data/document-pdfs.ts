import "server-only";

import { and, eq } from "drizzle-orm";

import {
  DEFAULT_BRAND_ACCENT_COLOR,
  DEFAULT_BRAND_PRIMARY_COLOR,
  DEFAULT_BRAND_TYPOGRAPHY,
  type BrandPresentation,
  type BrandTypography,
} from "../branding";
import { brandLogoContentType, readBrandLogo } from "../brand-logo";
import { db } from "../db";
import {
  clients,
  contracts,
  deals,
  quoteVersions,
  quotes,
  workspaces,
  type QuoteCharge,
  type QuoteItem,
  type QuoteVersion,
} from "../db/schema";
import { renderContractPdf } from "../pdf/contract-pdf";
import type { PdfImageInput } from "../pdf/document";
import { renderQuotePdf } from "../pdf/quote-pdf";
import { adjustmentAmountMinor, lineTotalMinor } from "../quote-totals";
import { formatDate } from "../timezone";
import { getContractSignature } from "./contract-shares";
import { getContractForDeal, getContractVersionForDeal } from "./contracts";
import { getQuoteForDeal, getQuoteVersionForDeal, loadVersionContent, readDiscount } from "./quotes";

/**
 * Assembling the PDFs, from the versions that already exist.
 *
 * A PDF is a *derived artifact* and nothing here is allowed to make it anything else: no row is
 * written, no total is recalculated, no catalog is consulted. Every figure comes from the version's
 * own content through `loadVersionContent` — which reads a sent version's stored snapshot — and
 * every presentation choice comes from the branding snapshotted onto that version when it was sent.
 *
 * That is what makes generation repeatable: rendering the same immutable version twice produces the
 * same document however much the services, presets, templates, or workspace branding have moved on,
 * because none of them is reachable from here.
 */

/** How a document's own snapshot becomes a presentation, falling back for pre-branding versions. */
function brandFromSnapshot(
  version: {
    brandName: string | null;
    brandPrimaryColor: string | null;
    brandAccentColor: string | null;
    brandTypography: BrandTypography | null;
  },
  freelancerName: string,
): BrandPresentation {
  return {
    name: version.brandName ?? freelancerName,
    // The PDF draws the logo from `historicalLogo()` below, not from a URL: nothing client-facing
    // ever learns the storage key, and a document is a file rather than a page that fetches one.
    logoUrl: null,
    primaryColor: version.brandPrimaryColor ?? DEFAULT_BRAND_PRIMARY_COLOR,
    accentColor: version.brandAccentColor ?? DEFAULT_BRAND_ACCENT_COLOR,
    typography: version.brandTypography ?? DEFAULT_BRAND_TYPOGRAPHY,
  };
}

/**
 * The logo a *version* was sent with, read from that version's own snapshotted key.
 *
 * This is the only place a PDF resolves an image, and it deliberately cannot reach the workspace's
 * current branding: the key comes from the version row. `lib/brand-logo.ts` never deletes a stored
 * logo, so changing or removing the workspace's logo leaves every already-sent document rendering
 * exactly what it was sent with. The key stays server-side and is never returned to a caller.
 */
async function historicalLogo(logoKey: string | null): Promise<PdfImageInput | null> {
  if (!logoKey) return null;

  const contentType = brandLogoContentType(logoKey);
  if (!contentType) return null;

  const bytes = await readBrandLogo(logoKey);
  if (!bytes) return null;

  return { bytes, contentType };
}

/** A date formatter bound to one workspace's timezone, so the renderer holds no opinion. */
function dateFormatter(timezone: string): (value: Date) => string {
  return (value) => formatDate(value, timezone);
}

export type PdfFile = { bytes: Uint8Array<ArrayBuffer>; filename: string };

/**
 * The workspace's *current* name, used only where a version has no branding snapshot of its own —
 * a document sent before branding existed. A snapshotted name always wins.
 */
async function currentWorkspaceName(workspaceId: string): Promise<string> {
  const row = (
    await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  ).at(0);

  return row?.name ?? "";
}

/**
 * The quote PDF for one version of one deal's quote.
 *
 * `versionNumber` selects a historical version; omitting it means the current one. Both paths go
 * through the workspace-scoped loaders in `lib/data/quotes.ts`, so another workspace's quote is
 * simply not found.
 */
export async function renderQuoteVersionPdf(
  workspaceId: string,
  dealId: string,
  versionNumber: number | null,
  timezone: string,
): Promise<PdfFile | null> {
  const detail =
    versionNumber === null
      ? await getQuoteForDeal(workspaceId, dealId)
      : await getQuoteVersionForDeal(workspaceId, dealId, versionNumber);

  if (!detail) return null;

  const context = (
    await db
      .select({ clientName: clients.name, clientCompany: clients.company })
      .from(deals)
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .where(and(eq(deals.workspaceId, workspaceId), eq(deals.id, dealId)))
      .limit(1)
  ).at(0);

  if (!context) return null;

  return {
    bytes: await buildQuotePdf(
      detail,
      context.clientName,
      context.clientCompany,
      await currentWorkspaceName(workspaceId),
      timezone,
    ),
    filename: `quote-v${detail.version.versionNumber}.pdf`,
  };
}

/** Exactly what the renderer needs: one version and its own content. */
type QuoteContent = {
  version: QuoteVersion;
  items: QuoteItem[];
  charges: QuoteCharge[];
  totals: Awaited<ReturnType<typeof loadVersionContent>>["totals"];
};

async function buildQuotePdf(
  detail: QuoteContent,
  clientName: string,
  clientCompany: string | null,
  freelancerName: string,
  timezone: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const { version, items, charges, totals } = detail;
  const discount = readDiscount(version);

  return await renderQuotePdf({
    brand: brandFromSnapshot(version, freelancerName),
    logo: await historicalLogo(version.brandLogoKey),
    clientName,
    clientCompany,
    title: version.title,
    summary: version.summary,
    timeline: version.timeline,
    terms: version.terms,
    versionNumber: version.versionNumber,
    status: version.status,
    currency: version.currency,
    sentAt: version.sentAt,
    validUntil: version.validUntil,
    lines: items.map((item) => ({
      name: item.name,
      description: item.description,
      unit: item.unit,
      quantityThousandths: item.quantityThousandths,
      unitPriceMinor: item.unitPriceMinor,
      // The one implementation of line arithmetic, shared with every other view.
      lineTotalMinor: lineTotalMinor(item),
    })),
    discount: discount
      ? {
          label: "Discount",
          category: null,
          kind: discount.kind,
          value: discount.value,
          amountMinor: totals.discountMinor,
        }
      : null,
    charges: charges.map((charge) => ({
      label: charge.label,
      category: charge.category,
      kind: charge.kind,
      value: charge.value,
      amountMinor: adjustmentAmountMinor(charge, totals.netMinor),
    })),
    totals,
    formatDate: dateFormatter(timezone),
  });
}

/** The same, for the client-facing side: the share has already resolved which version. */
export async function renderSharedQuotePdf(
  workspaceId: string,
  quoteVersionId: string,
  timezone: string,
): Promise<PdfFile | null> {
  const version = (
    await db
      .select()
      .from(quoteVersions)
      .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, quoteVersionId)))
      .limit(1)
  ).at(0);

  if (!version) return null;

  const context = (
    await db
      .select({ clientName: clients.name, clientCompany: clients.company })
      .from(quotes)
      .innerJoin(deals, eq(deals.id, quotes.dealId))
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .where(and(eq(quotes.workspaceId, workspaceId), eq(quotes.id, version.quoteId)))
      .limit(1)
  ).at(0);

  if (!context) return null;

  const content = await loadVersionContent(version);

  return {
    bytes: await buildQuotePdf(
      content,
      context.clientName,
      context.clientCompany,
      await currentWorkspaceName(workspaceId),
      timezone,
    ),
    filename: `quote-v${version.versionNumber}.pdf`,
  };
}

/**
 * The contract PDF for one version of one deal's contract.
 *
 * The accepted quote's figures come from the reference the contract has always held, so the
 * document names the exact version the client agreed to — never today's.
 */
export async function renderContractVersionPdf(
  workspaceId: string,
  dealId: string,
  versionNumber: number | null,
  timezone: string,
): Promise<PdfFile | null> {
  const detail =
    versionNumber === null
      ? await getContractForDeal(workspaceId, dealId)
      : await getContractVersionForDeal(workspaceId, dealId, versionNumber);

  if (!detail) return null;

  const context = (
    await db
      .select({ clientName: clients.name, clientCompany: clients.company })
      .from(contracts)
      .innerJoin(deals, eq(deals.id, contracts.dealId))
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, detail.contract.id)))
      .limit(1)
  ).at(0);

  if (!context) return null;

  const signature = await getContractSignature(workspaceId, detail.version.id);

  return {
    bytes: await renderContractPdf({
      brand: brandFromSnapshot(detail.version, await currentWorkspaceName(workspaceId)),
      logo: await historicalLogo(detail.version.brandLogoKey),
      clientName: context.clientName,
      clientCompany: context.clientCompany,
      title: detail.version.title,
      body: detail.version.body,
      versionNumber: detail.version.versionNumber,
      status: detail.version.status,
      sentAt: detail.version.sentAt,
      quote: {
        versionNumber: detail.quote.versionNumber,
        title: detail.quote.title,
        currency: detail.quote.currency,
        totalMinor: detail.quote.totals.totalMinor,
      },
      signature: signature
        ? {
            signerName: signature.signerName,
            signerEmail: signature.signerEmail,
            signature: signature.signature,
            confirmationStatement: signature.confirmationStatement,
            signedAt: signature.signedAt,
          }
        : null,
      formatDate: dateFormatter(timezone),
    }),
    filename: `contract-v${detail.version.versionNumber}.pdf`,
  };
}
