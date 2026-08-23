import "server-only";

import { and, eq } from "drizzle-orm";

import { brandLogoContentType, readBrandLogo } from "../brand-logo";
import { db } from "../db";
import { contractShares, contractVersions, quoteShares, quoteVersions } from "../db/schema";
import { looksLikeShareToken } from "../share-token";

/** A stored logo, ready to be served: the bytes and the type its own key implies. */
export type BrandLogoFile = { bytes: Uint8Array<ArrayBuffer>; contentType: string };

async function readByKey(key: string | null): Promise<BrandLogoFile | null> {
  if (!key) return null;

  const contentType = brandLogoContentType(key);
  if (!contentType) return null;

  const bytes = await readBrandLogo(key);
  return bytes ? { bytes, contentType } : null;
}

/**
 * The logo a shared *quote* presents, resolved from the share token alone.
 *
 * The token is the credential, exactly as it is for the document itself: the share row names the
 * version, and the version's own snapshot names the file. Nothing about the storage key, the
 * workspace, or the freelancer's current branding is exposed — a revoked link stops serving the
 * image at the same moment it stops serving the quote.
 */
export async function readSharedQuoteLogo(token: string): Promise<BrandLogoFile | null> {
  if (!looksLikeShareToken(token)) return null;

  const row = (
    await db
      .select({ logoKey: quoteVersions.brandLogoKey })
      .from(quoteShares)
      .innerJoin(
        quoteVersions,
        and(
          eq(quoteVersions.id, quoteShares.quoteVersionId),
          eq(quoteVersions.workspaceId, quoteShares.workspaceId),
        ),
      )
      .where(eq(quoteShares.token, token))
      .limit(1)
  ).at(0);

  if (!row) return null;
  return readByKey(row.logoKey);
}

/** The same for a shared contract, through that boundary's own share table. */
export async function readSharedContractLogo(token: string): Promise<BrandLogoFile | null> {
  if (!looksLikeShareToken(token)) return null;

  const row = (
    await db
      .select({ logoKey: contractVersions.brandLogoKey })
      .from(contractShares)
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.id, contractShares.contractVersionId),
          eq(contractVersions.workspaceId, contractShares.workspaceId),
        ),
      )
      .where(eq(contractShares.token, token))
      .limit(1)
  ).at(0);

  if (!row) return null;
  return readByKey(row.logoKey);
}

/** The workspace's *current* logo, for the freelancer's own settings page. */
export async function readWorkspaceLogo(logoKey: string | null): Promise<BrandLogoFile | null> {
  return readByKey(logoKey);
}
