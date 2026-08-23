import "server-only";

import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  MAX_LOGO_BYTES,
  SUPPORTED_LOGO_LABELS,
  discardBrandLogo,
  isSupportedLogoType,
  looksLikeLogoType,
  storeBrandLogo,
  type SupportedLogoType,
} from "../brand-logo";
import {
  DEFAULT_BRAND_ACCENT_COLOR,
  DEFAULT_BRAND_PRIMARY_COLOR,
  DEFAULT_BRAND_TYPOGRAPHY,
  isBrandColor,
  isBrandTypography,
  normalizeBrandColor,
  type BrandTypography,
} from "../branding";
import { db } from "../db";
import { workspaceBranding, workspaces, type WorkspaceBranding } from "../db/schema";
import { readField, type Parsed } from "../form-state";

const MAX_NAME = 120;

export type BrandingInput = {
  name: string;
  primaryColor: string;
  accentColor: string;
  typography: BrandTypography;
};

export type UploadedLogo = {
  contentType: SupportedLogoType;
  bytes: Uint8Array;
};

/**
 * Validates a branding submission.
 *
 * Every value is narrowed against `lib/branding.ts`: a colour must be a hex triplet and a typeface
 * must be one of the three supported keys. Anything else is a field error rather than something
 * stored, because these end up in a stylesheet on a page shown to someone else's client — an
 * arbitrary string here would be arbitrary CSS there.
 *
 * The logo is not part of this: a file is uploaded separately (`readUploadedLogo`), so saving a
 * colour never has to carry an image with it.
 */
export function parseBrandingInput(formData: FormData): Parsed<BrandingInput> {
  const name = readField(formData, "name");
  const primaryColor = normalizeBrandColor(readField(formData, "primaryColor"));
  const accentColor = normalizeBrandColor(readField(formData, "accentColor"));
  const typographyRaw = readField(formData, "typography");
  const typography = isBrandTypography(typographyRaw) ? typographyRaw : null;

  const fieldErrors: Record<string, string> = {};

  if (!name) fieldErrors.name = "Business name is required.";
  else if (name.length > MAX_NAME) fieldErrors.name = `Name must be ${MAX_NAME} characters or fewer.`;

  if (!primaryColor) fieldErrors.primaryColor = "Primary colour is required.";
  else if (!isBrandColor(primaryColor)) {
    fieldErrors.primaryColor = "Enter a colour like #1f2937.";
  }

  if (!accentColor) fieldErrors.accentColor = "Accent colour is required.";
  else if (!isBrandColor(accentColor)) {
    fieldErrors.accentColor = "Enter a colour like #4f46e5.";
  }

  if (!typography) fieldErrors.typography = "Choose one of the supported typefaces.";

  if (!typography || Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return { ok: true, value: { name, primaryColor, accentColor, typography } };
}

/**
 * Validates an uploaded logo at the trust boundary, before a byte of it is stored.
 *
 * Async because reading the upload is. What is checked: that a file was attached, that its declared
 * type is on the allowlist in `lib/brand-logo.ts`, that it is within the size cap, and that its
 * leading bytes match the type it claims — a submitter chooses the filename and the content-type
 * header, and neither is evidence.
 */
export async function readUploadedLogo(formData: FormData): Promise<Parsed<UploadedLogo>> {
  const file = formData.get("logo");

  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, fieldErrors: { logo: "Choose an image to upload." } };
  }

  if (!isSupportedLogoType(file.type)) {
    return { ok: false, fieldErrors: { logo: `Upload a ${SUPPORTED_LOGO_LABELS} image.` } };
  }

  if (file.size > MAX_LOGO_BYTES) {
    return {
      ok: false,
      fieldErrors: { logo: `That image is too large. The limit is ${MAX_LOGO_BYTES / 1024}KB.` },
    };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  if (!looksLikeLogoType(bytes, file.type)) {
    return {
      ok: false,
      fieldErrors: { logo: "That file does not look like the image type it claims to be." },
    };
  }

  return { ok: true, value: { contentType: file.type, bytes } };
}

/**
 * The workspace's branding, creating the default row the first time it is asked for.
 *
 * A workspace always has branding — a document has to be presented *somehow* — so this returns a
 * row rather than null, seeded from the workspace's own name and the defaults in `lib/branding.ts`.
 * Creating it lazily means signing up needs to know nothing about branding.
 */
export async function getBranding(workspaceId: string): Promise<WorkspaceBranding> {
  const existing = (
    await db
      .select()
      .from(workspaceBranding)
      .where(eq(workspaceBranding.workspaceId, workspaceId))
      .limit(1)
  ).at(0);

  if (existing) return existing;

  const workspace = (
    await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
  ).at(0);

  const branding: WorkspaceBranding = {
    id: randomUUID(),
    workspaceId,
    name: workspace?.name ?? "",
    logoKey: null,
    primaryColor: DEFAULT_BRAND_PRIMARY_COLOR,
    accentColor: DEFAULT_BRAND_ACCENT_COLOR,
    typography: DEFAULT_BRAND_TYPOGRAPHY,
    updatedAt: new Date(),
  };

  await db.insert(workspaceBranding).values(branding);
  return branding;
}

/**
 * Saves the workspace's branding.
 *
 * This is the *current* presentation only. Documents already sent carry their own snapshot and do
 * not read this row, so nothing written here can change what a client was shown — PRODUCT.md §11's
 * rule about branding and historical documents is kept by the snapshot, not by restricting edits.
 */
export async function setBranding(
  workspaceId: string,
  input: BrandingInput,
): Promise<{ ok: true }> {
  await getBranding(workspaceId);

  await db
    .update(workspaceBranding)
    .set({
      name: input.name,
      primaryColor: input.primaryColor,
      accentColor: input.accentColor,
      typography: input.typography,
      updatedAt: new Date(),
    })
    .where(eq(workspaceBranding.workspaceId, workspaceId));

  return { ok: true };
}

/**
 * Stores a new logo and points the workspace at it.
 *
 * The previous file is deliberately left on disk: a document sent while it was current still names
 * it in its snapshot, and deleting it would blank the logo on a document a client already holds.
 */
export async function setBrandLogo(
  workspaceId: string,
  upload: UploadedLogo,
): Promise<{ ok: true; logoKey: string }> {
  await getBranding(workspaceId);

  const logoKey = await storeBrandLogo(upload.bytes, upload.contentType);

  // The key only exists once the bytes do, so the write has to come first. If the row that would
  // reference it fails, the file is named by nothing and is removed again — the one case where a
  // stored logo may be deleted, because it was never a logo any document was sent with.
  try {
    await db
      .update(workspaceBranding)
      .set({ logoKey, updatedAt: new Date() })
      .where(eq(workspaceBranding.workspaceId, workspaceId));
  } catch (error) {
    await discardBrandLogo(logoKey);
    throw error;
  }

  return { ok: true, logoKey };
}

/** Stops using a logo going forward. Snapshots that name the file keep presenting it. */
export async function clearBrandLogo(workspaceId: string): Promise<{ ok: true }> {
  await getBranding(workspaceId);

  await db
    .update(workspaceBranding)
    .set({ logoKey: null, updatedAt: new Date() })
    .where(eq(workspaceBranding.workspaceId, workspaceId));

  return { ok: true };
}
