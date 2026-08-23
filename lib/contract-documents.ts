/**
 * SOT: signed document upload, uploaded file types, upload size limit, file storage, storage key
 *
 * WHAT:
 * What a client may upload when they sign a contract outside QuoteFlow — which file types, how
 * large — and where such a file is kept once accepted.
 *
 * WHY:
 * An uploaded file is the least trustworthy input in the product: it arrives from an anonymous
 * visitor, it is stored, and it is handed back to the freelancer later. The rules that keep that
 * safe are few and must not be re-decided per call site, so they live together here:
 *
 *   - a deliberately small allowlist. A type that is not on it cannot be stored, and the client's
 *     declared content type is checked against the file's own leading bytes, because a submitter
 *     chooses both the name and the header;
 *   - a size cap, enforced before anything is written;
 *   - the storage key is generated here, from a random id and the *allowlisted* type's extension.
 *     A client-supplied filename never touches the path — it is kept only as a display label;
 *   - files live under a directory outside `public/` and outside `app/`, so nothing uploaded is
 *     ever addressable as a static asset or reachable except through a workspace-scoped read.
 *
 * Nothing here interprets a file: bytes go in, bytes come out. There is no rendering, no parsing,
 * no extraction, and nothing derived from the content beyond the type check above. PRODUCT.md §11
 * is explicit that a returned document is evidence for the freelancer to review, not proof of
 * anything the product may act on by itself.
 *
 * WHERE:
 * `lib/data/contract-shares.ts` validates an upload with `readUploadedDocument` and stores it with
 * `storeSignedDocument`; `lib/data/contracts.ts` reads one back with `readSignedDocument` for the
 * workspace-scoped route that serves it to the freelancer.
 */
import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { contractDocumentRoot } from "./persistence-paths";

/**
 * The only file types a signed contract may come back as: the document itself, or a photo/scan of
 * it. Each carries the leading bytes every valid file of that type starts with, so a rename or a
 * forged header does not decide what is stored.
 *
 * No SVG, no HTML, no archives, no office formats: those either carry active content or need
 * parsing to be useful, and neither belongs in this feature.
 */
const SUPPORTED_UPLOADS = {
  "application/pdf": { extension: "pdf", magic: [0x25, 0x50, 0x44, 0x46], label: "PDF" },
  "image/png": { extension: "png", magic: [0x89, 0x50, 0x4e, 0x47], label: "PNG" },
  "image/jpeg": { extension: "jpg", magic: [0xff, 0xd8, 0xff], label: "JPEG" },
} as const;

export type SupportedUploadType = keyof typeof SUPPORTED_UPLOADS;

/** For the upload form and its error messages, so both read from the allowlist itself. */
export const SUPPORTED_UPLOAD_TYPES = Object.keys(SUPPORTED_UPLOADS) as SupportedUploadType[];

export const SUPPORTED_UPLOAD_LABELS = SUPPORTED_UPLOAD_TYPES.map(
  (type) => SUPPORTED_UPLOADS[type].label,
).join(", ");

/** Large enough for a scanned multi-page contract, small enough to bound the damage. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function isSupportedUploadType(value: string): value is SupportedUploadType {
  return Object.hasOwn(SUPPORTED_UPLOADS, value);
}

/**
 * Whether the bytes actually begin the way the declared type must. Not a guarantee the file is
 * valid or safe — it is the cheap, decidable half: a submitter cannot pass off arbitrary content
 * as a PDF by saying so.
 */
export function looksLikeUploadType(bytes: Uint8Array, type: SupportedUploadType): boolean {
  const { magic } = SUPPORTED_UPLOADS[type];
  return magic.every((byte, index) => bytes[index] === byte);
}

/**
 * Where uploaded documents live: `lib/persistence-paths.ts` decides, and refuses a path that
 * would put them somewhere a redeploy erases. Outside the application tree either way, so no
 * route can accidentally serve the directory.
 */
const storageRoot = () => contractDocumentRoot();

/**
 * Writes an accepted file and returns the key it is stored under.
 *
 * The key is a fresh random id plus the extension of the *allowlisted* type — never anything
 * derived from what the client sent, so a name like `../../.env` or `x.html` cannot influence the
 * path or how the file is later served.
 */
export async function storeSignedDocument(
  bytes: Uint8Array,
  type: SupportedUploadType,
): Promise<string> {
  const key = `${randomUUID()}.${SUPPORTED_UPLOADS[type].extension}`;

  await mkdir(storageRoot(), { recursive: true });
  await writeFile(join(storageRoot(), key), bytes);

  return key;
}


/**
 * Removes a file whose database row could not be written.
 *
 * The order cannot be reversed: the storage key is generated when the bytes are written, and the
 * row needs the key. So the write happens first and this undoes it when the transaction that
 * would have referenced it fails — which is the whole of the problem for a single process with a
 * local disk. There is no journal and no two-phase commit here, and neither is warranted.
 *
 * Best effort by design. If the unlink itself fails, the caller's original error is what matters
 * and must not be replaced by this one; the leftover file is referenced by nothing, and
 * `npm run db:verify` reports it. Never call this on a key any row still holds.
 */
export async function discardSignedDocument(key: string): Promise<void> {
  try {
    await rm(join(storageRoot(), key), { force: true });
  } catch (error) {
    reportReadFailure("contract-documents", key, error);
  }
}

/**
 * Reads a stored file back.
 *
 * The key comes from a row the caller has already resolved inside a workspace — it is never a
 * request parameter — which is what keeps one workspace's documents out of another's reach. The
 * pattern check is a second lock on the same door: a key that is not the shape this module writes
 * cannot be turned into a path at all.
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

export async function readSignedDocument(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!/^[0-9a-f-]{36}\.(pdf|png|jpg)$/.test(key)) return null;

  try {
    // Copied into a plain, exactly-sized array: Node pools small reads, so a Buffer's own
    // `.buffer` can be larger than the file and start at an offset.
    return new Uint8Array(await readFile(join(storageRoot(), key)));
  } catch (error) {
    reportReadFailure("contract-documents", key, error);
    return null;
  }
}
