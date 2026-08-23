/**
 * SOT: brand logo upload, logo file types, logo storage
 *
 * WHAT:
 * What a freelancer may upload as a logo, and where such a file is kept.
 *
 * WHY:
 * A logo is an uploaded file, which makes it the same class of input as a returned signed contract
 * (`lib/contract-documents.ts`), and it is answered the same way rather than through a shared
 * abstraction over both: a tiny allowlist checked against the file's own leading bytes, a size cap,
 * a generated storage key, and a directory outside `public/` and `app/`.
 *
 * The two modules stay separate because the rules differ where it matters — a signed contract may
 * be a PDF and is private to one workspace; a logo must be an image and is shown to clients — and
 * merging them would mean one allowlist serving two audiences. This is not an asset framework and
 * must not become one.
 *
 * No SVG: it is a document format that can carry script, and it would be served to unauthenticated
 * visitors. Raster only.
 *
 * A stored logo is never deleted, because a document sent while it was current still presents it.
 * Replacing a logo writes a new file and repoints the workspace; the old key stays valid for the
 * snapshots that name it.
 *
 * WHERE:
 * `lib/data/branding.ts` validates an upload with `readUploadedLogo` and stores it with
 * `storeBrandLogo`; the routes that serve a logo read it back with `readBrandLogo`.
 */
import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { brandLogoRoot } from "./persistence-paths";

const SUPPORTED_LOGOS = {
  "image/png": { extension: "png", magic: [0x89, 0x50, 0x4e, 0x47], label: "PNG" },
  "image/jpeg": { extension: "jpg", magic: [0xff, 0xd8, 0xff], label: "JPEG" },
} as const;

export type SupportedLogoType = keyof typeof SUPPORTED_LOGOS;

export const SUPPORTED_LOGO_TYPES = Object.keys(SUPPORTED_LOGOS) as SupportedLogoType[];

export const SUPPORTED_LOGO_LABELS = SUPPORTED_LOGO_TYPES.map(
  (type) => SUPPORTED_LOGOS[type].label,
).join(" or ");

/** A logo is a small image on a document header, not an asset library entry. */
export const MAX_LOGO_BYTES = 1024 * 1024;

export function isSupportedLogoType(value: string): value is SupportedLogoType {
  return Object.hasOwn(SUPPORTED_LOGOS, value);
}

/** Whether the bytes actually begin the way the declared type must. */
export function looksLikeLogoType(bytes: Uint8Array, type: SupportedLogoType): boolean {
  return SUPPORTED_LOGOS[type].magic.every((byte, index) => bytes[index] === byte);
}

/** Decided by `lib/persistence-paths.ts`, which refuses an ephemeral location in production. */
const storageRoot = () => brandLogoRoot();

/**
 * Writes an accepted logo and returns the key it is stored under.
 *
 * The key is a fresh random id plus the allowlisted type's extension — never anything derived from
 * what was submitted, so a client-supplied filename cannot influence the path or how the file is
 * later served.
 */
export async function storeBrandLogo(
  bytes: Uint8Array,
  type: SupportedLogoType,
): Promise<string> {
  const key = `${randomUUID()}.${SUPPORTED_LOGOS[type].extension}`;

  await mkdir(storageRoot(), { recursive: true });
  await writeFile(join(storageRoot(), key), bytes);

  return key;
}


/**
 * Removes a logo whose database row could not be written.
 *
 * The one exception to "a stored logo is never deleted". That rule exists because a document sent
 * while a logo was current still names it — but a file whose branding row was never updated is
 * named by nothing at all, and keeping it would be keeping litter, not history.
 *
 * Best effort, and only ever for the key a failed write just produced.
 */
export async function discardBrandLogo(key: string): Promise<void> {
  try {
    await rm(join(storageRoot(), key), { force: true });
  } catch (error) {
    reportReadFailure("brand-logo", key, error);
  }
}

/** The content type a stored key is served as, decided by the key's own extension. */
export function brandLogoContentType(key: string): SupportedLogoType | null {
  if (key.endsWith(".png")) return "image/png";
  if (key.endsWith(".jpg")) return "image/jpeg";
  return null;
}

/**
 * Reads a stored logo back.
 *
 * The key comes from a row the caller has already resolved — a workspace's branding, or a
 * document's snapshot — and is never a request parameter. The pattern check is a second lock on
 * the same door: a key that is not the shape this module writes cannot become a path.
 */
/**
 * A missing file is an ordinary answer — a key that names nothing is a 404 — but a permission
 * error, a full disk, or an unmounted volume is an operational failure, and returning null for it
 * silently makes a broken deployment look like empty data.
 *
 * The distinction is the error's own code. Anything that is not "no such file" is written to the
 * server log, with the key and the code and nothing else: the caller still gets null, and the
 * response the client sees is unchanged.
 */
function reportReadFailure(scope: string, key: string, error: unknown): void {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  if (code === "ENOENT") return;

  console.error(`[${scope}] could not read ${key}:`, code ?? error);
}

export async function readBrandLogo(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!/^[0-9a-f-]{36}\.(png|jpg)$/.test(key)) return null;

  try {
    return new Uint8Array(await readFile(join(storageRoot(), key)));
  } catch (error) {
    reportReadFailure("brand-logo", key, error);
    return null;
  }
}
