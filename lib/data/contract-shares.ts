/**
 * SOT: contract share link, client contract access, contract share token, contract revocation,
 * client-facing contract, unauthenticated contract
 *
 * WHAT:
 * The only way an unauthenticated visitor reaches a contract, the only place a contract access
 * credential is minted, verified, or revoked, and the only place a signature is recorded.
 *
 * WHY:
 * This is the second client trust boundary in the product, and it is written as a peer of
 * `lib/data/quote-shares.ts` rather than as a generalization of it. The rules it must uphold are
 * the same in kind, and each is re-stated here because each is enforced here:
 *
 *   - the token is the credential (minted in `lib/share-token.ts`); the URL segment carrying it
 *     is input, never authority;
 *   - the share row says which workspace and which *single* contract version it opens, so holding
 *     one token can never widen into anything else — and a contract token cannot resolve to a
 *     quote, because it is looked up in a different table;
 *   - `revokedAt` and `expiresAt` are checked on every read, which is what makes access revocable
 *     and time-limited — both access facts, saying nothing about the contract's own lifecycle;
 *   - a share may carry an access key. The token identifies the link, the key opens it, and
 *     `authorizeShare` refuses to hand over the agreement — or to accept a signature, a change
 *     request, or a returned document — until an unlock proof for *this* share is presented;
 *   - the returned view is a narrowed shape: no ids, no workspace, no deal, no internal notes. A
 *     field a client should not see cannot leak by accident, because it is never selected;
 *   - a draft is refused outright. A draft has been shown to nobody, and an existing link to a
 *     sent version must never start showing later, unsent content — including the draft of a
 *     revision, which is a different row this token does not name;
 *   - a superseded version stays *readable* through its own link (PRODUCT.md §7 revokes access
 *     deliberately, never as a side effect of a new version) but accepts no action;
 *   - every consequential action also needs the deal to still be open. Access and commerce are
 *     separate: a closed deal's contract stays readable, and stops being signable.
 *
 * What is deliberately *not* shared with the quote boundary: the lifecycle, the view, and what a
 * holder may do. A quote is decided on with one word; a contract is signed, which carries stated
 * identity and an explicit confirmation of one exact version. Only the credential's shape is
 * common, and that lives in `lib/share-token.ts`. Do not generalize the two into "client actions".
 *
 * Revocation is an access fact and the contract's status is a lifecycle fact — PRODUCT.md §7
 * keeps them separate. Revoking a link does not un-send a version, and sending does not mint one.
 *
 * WHERE:
 * `app/(client)/c/[token]/page.tsx` and its signing action are the only client-facing consumers;
 * the contract editor uses the workspace-scoped functions to create, list, and revoke links, and
 * to read the signing record.
 */
import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";

import {
  acceptsChangeRequest,
  acceptsSignature,
  isEditableContractStatus,
  type ContractStatus,
} from "../contract-status";
import {
  MAX_UPLOAD_BYTES,
  SUPPORTED_UPLOAD_LABELS,
  discardSignedDocument,
  isSupportedUploadType,
  looksLikeUploadType,
  storeSignedDocument,
  type SupportedUploadType,
} from "../contract-documents";
import {
  DEFAULT_BRAND_ACCENT_COLOR,
  DEFAULT_BRAND_PRIMARY_COLOR,
  DEFAULT_BRAND_TYPOGRAPHY,
  type BrandPresentation,
  type BrandTypography,
} from "../branding";
import type { CurrencyCode } from "../currency";
import { db, isUniqueViolation } from "../db";
import {
  clients,
  contractChangeRequests,
  contractDocumentSubmissions,
  contractShares,
  contractSignatures,
  contractVersions,
  contracts,
  deals,
  notifications,
  quoteVersions,
  workspaces,
  type ContractShare,
  type ContractSignature,
  type ContractVersion,
} from "../db/schema";
import {
  acceptsClientAction,
  dealStatusOnContractSigned,
  type DealStatus,
} from "../deal-status";
import { looksLikeEmail, readField, type Parsed } from "../form-state";
import {
  hashAccessKey,
  isShareExpired,
  mintAccessKey,
  unlockCookie,
  unlockCookieName,
  verifyAccessKey,
  verifyUnlockToken,
  type UnlockCookie,
} from "../share-access";
import { notificationValues } from "./notifications";
import { looksLikeShareToken, mintShareToken } from "../share-token";
import { endOfLocalDay, parseCalendarDate } from "../timezone";
import { isCurrentContractVersion } from "./contracts";
import { loadVersionContent } from "./quotes";

export type ContractShareRefusal = "unknown-version" | "not-sent" | "unknown-share";

export type ContractShareMutation<T> =
  | { ok: true; share: T }
  | { ok: false; reason: ContractShareRefusal };

/**
 * What the contract editor shows about a link. The token is included — the freelancer owns it —
 * and the access key hash never is: `protected` says only *whether* a key is set.
 */
export type ContractShareSummary = Pick<
  ContractShare,
  "id" | "token" | "createdAt" | "revokedAt" | "expiresAt"
> & { protected: boolean };

/** What a freelancer may put on a new link. Both optional, and independent of each other. */
export type ContractShareOptions = {
  expiresAt?: Date | null;
  /** When true a key is generated and returned once; only its hash is stored. */
  protect?: boolean;
};

/**
 * The accepted quote as the *client* is reminded of it: which version they accepted, what it was
 * called, and what it came to. Read through the contract version's `quoteVersionId`, from the one
 * implementation of that arithmetic — this view redefines no financial data of its own.
 */
export type SharedContractQuote = {
  versionNumber: number;
  title: string;
  currency: CurrencyCode;
  totalMinor: number;
};

/**
 * Everything the client-facing contract page may render, and nothing else. Assembled here rather
 * than in the page so no route can widen it by reaching for another field of the underlying rows.
 */
export type SharedContract = {
  freelancerName: string;
  /** How this version is presented, from its own snapshot. Never today's workspace branding. */
  brand: BrandPresentation;
  clientName: string;
  clientCompany: string | null;
  /**
   * The client's own contact address, used only to prefill the signing form. It is the client's
   * own information, it is editable in the form, and it asserts nothing about who is signing.
   */
  clientContactEmail: string | null;
  /** The contract's own client-facing title. The deal's internal title is never sent here. */
  title: string;
  body: string;
  versionNumber: number;
  status: ContractStatus;
  sentAt: Date | null;
  /**
   * The timezone the sender's dates were written in, so this page reads them back as the days
   * they were meant to be. It says nothing about the workspace beyond how to read the dates
   * already on this document, and it is the same value the generated PDF renders with.
   */
  timezone: string;
  /** Whether this version can still be signed through this link. */
  signable: boolean;
  /** Whether this version can still be sent back for changes through this link. */
  canRequestChanges: boolean;
  /** True once the freelancer has started a newer version in answer to this one. */
  superseded: boolean;
  /** What the holder of this link has already asked for, oldest first. */
  changeRequests: SharedContractChangeRequest[];
  /** Signed copies this client has returned, oldest first. */
  submissions: SharedContractSubmission[];
  /** The signing event, once there is one. Shown back to whoever holds the link. */
  signature: SharedContractSignature | null;
  quote: SharedContractQuote;
};

/**
 * A returned signed contract, as the client is shown it back: their own file, when it arrived,
 * and whether the freelancer has accepted it yet. Nothing that locates the stored file.
 */
export type SharedContractSubmission = {
  fileName: string;
  submittedAt: Date;
  confirmed: boolean;
};

/** A change request as either side sees it: what was asked, and when. */
export type SharedContractChangeRequest = {
  message: string;
  createdAt: Date;
};

/** A signing event as the client is shown it back: who signed, and when. */
export type SharedContractSignature = {
  signerName: string;
  signedAt: Date;
};

// ---------------------------------------------------------------------------
// The workspace side: create, list, revoke
// ---------------------------------------------------------------------------

/**
 * Opens client access to one sent contract version.
 *
 * The version id came from a form, so it is re-read scoped to the workspace before anything is
 * written, and refused unless it has actually been sent — a draft has been shown to nobody and
 * must not become shareable by guessing its id.
 */
export async function shareContractVersion(
  workspaceId: string,
  versionId: string,
  options: ContractShareOptions = {},
): Promise<ContractShareMutation<ContractShareSummary> & { accessKey?: string }> {
  const version = await findWorkspaceVersion(workspaceId, versionId);
  if (!version) return { ok: false, reason: "unknown-version" };
  if (isEditableContractStatus(version.status)) return { ok: false, reason: "not-sent" };

  // Generated here and returned once. Only the hash is stored.
  const accessKey = options.protect ? mintAccessKey() : null;

  const share: ContractShare = {
    id: randomUUID(),
    workspaceId,
    contractVersionId: version.id,
    token: mintShareToken(),
    expiresAt: options.expiresAt ?? null,
    accessKeyHash: accessKey ? await hashAccessKey(accessKey) : null,
    createdAt: new Date(),
    revokedAt: null,
  };

  await db.insert(contractShares).values(share);

  return {
    ok: true,
    share: toContractSummary(share),
    ...(accessKey ? { accessKey } : {}),
  };
}

/**
 * Reads the two optional controls for a contract link.
 *
 * Deliberately its own function rather than one shared with the quote boundary: the *mechanism* is
 * in `lib/share-access.ts`, but which options a boundary offers is that boundary's business, and
 * these two types are not required to stay identical.
 */
export function parseContractShareAccessInput(
  formData: FormData,
  now: Date,
  timezone: string,
): Parsed<ContractShareOptions> {
  const expiresRaw = readField(formData, "expiresAt");
  const protect = readField(formData, "protect") === "yes";

  if (!expiresRaw) return { ok: true, value: { expiresAt: null, protect } };

  const date = parseCalendarDate(expiresRaw);
  if (!date) {
    return { ok: false, fieldErrors: { expiresAt: "Enter a real date as YYYY-MM-DD." } };
  }

  // The link works for the whole of that day in the workspace's timezone.
  const expiresAt = endOfLocalDay(date, timezone);
  if (expiresAt.getTime() <= now.getTime()) {
    return { ok: false, fieldErrors: { expiresAt: "Choose a date in the future." } };
  }

  return { ok: true, value: { expiresAt, protect } };
}

/** Strips a row to what a workspace view may hold. The key hash never leaves this module. */
function toContractSummary(share: ContractShare): ContractShareSummary {
  return {
    id: share.id,
    token: share.token,
    createdAt: share.createdAt,
    revokedAt: share.revokedAt,
    expiresAt: share.expiresAt,
    protected: share.accessKeyHash !== null,
  };
}

/**
 * Replaces a link's access key without touching the contract.
 *
 * The old key stops working the moment the new hash is written, and so does every unlock issued
 * against it. The version — sent, signed, or otherwise — is not modified in any way.
 */
export async function regenerateContractShareKey(
  workspaceId: string,
  shareId: string,
): Promise<{ ok: true; accessKey: string } | { ok: false; reason: ContractShareRefusal }> {
  const share = (
    await db
      .select()
      .from(contractShares)
      .where(and(eq(contractShares.workspaceId, workspaceId), eq(contractShares.id, shareId)))
      .limit(1)
  ).at(0);

  if (!share) return { ok: false, reason: "unknown-share" };

  const accessKey = mintAccessKey();

  await db
    .update(contractShares)
    .set({ accessKeyHash: await hashAccessKey(accessKey) })
    .where(and(eq(contractShares.workspaceId, workspaceId), eq(contractShares.id, shareId)));

  return { ok: true, accessKey };
}

/** Links for one version, newest first. Scoped to the workspace like every owned read. */
export async function listContractShares(
  workspaceId: string,
  versionId: string,
): Promise<ContractShareSummary[]> {
  const rows = await db
    .select({
      id: contractShares.id,
      token: contractShares.token,
      createdAt: contractShares.createdAt,
      revokedAt: contractShares.revokedAt,
      expiresAt: contractShares.expiresAt,
      accessKeyHash: contractShares.accessKeyHash,
    })
    .from(contractShares)
    .where(
      and(
        eq(contractShares.workspaceId, workspaceId),
        eq(contractShares.contractVersionId, versionId),
      ),
    )
    .orderBy(desc(contractShares.createdAt));

  return rows.map(({ accessKeyHash, ...row }) => ({
    ...row,
    protected: accessKeyHash !== null,
  }));
}

/**
 * The signing record for one version, for the freelancer's own view of it.
 *
 * Workspace-scoped like every owned read. The freelancer sees the whole event — the stated signer,
 * their signature, and the wording they confirmed — because it is their commercial record; the
 * client-facing view narrows it to who signed and when.
 */
export async function getContractSignature(
  workspaceId: string,
  versionId: string,
): Promise<ContractSignature | null> {
  const row = (
    await db
      .select()
      .from(contractSignatures)
      .where(
        and(
          eq(contractSignatures.workspaceId, workspaceId),
          eq(contractSignatures.contractVersionId, versionId),
        ),
      )
      .limit(1)
  ).at(0);

  return row ?? null;
}

/**
 * Revokes one link. The row survives so the revocation stays visible, and every later lookup
 * fails on `revokedAt` — the token itself is not reusable afterwards.
 *
 * Already-revoked is treated as success: the freelancer asked for this link to stop working, and
 * it does not.
 */
export async function revokeContractShare(
  workspaceId: string,
  shareId: string,
): Promise<{ ok: true } | { ok: false; reason: ContractShareRefusal }> {
  const share = (
    await db
      .select()
      .from(contractShares)
      .where(and(eq(contractShares.workspaceId, workspaceId), eq(contractShares.id, shareId)))
      .limit(1)
  ).at(0);

  if (!share) return { ok: false, reason: "unknown-share" };
  if (share.revokedAt) return { ok: true };

  await db
    .update(contractShares)
    .set({ revokedAt: new Date() })
    .where(and(eq(contractShares.workspaceId, workspaceId), eq(contractShares.id, shareId)));

  return { ok: true };
}

async function findWorkspaceVersion(
  workspaceId: string,
  versionId: string,
): Promise<ContractVersion | undefined> {
  return (
    await db
      .select()
      .from(contractVersions)
      .where(
        and(eq(contractVersions.workspaceId, workspaceId), eq(contractVersions.id, versionId)),
      )
      .limit(1)
  ).at(0);
}

// ---------------------------------------------------------------------------
// The client side: one token, one contract version
// ---------------------------------------------------------------------------

/**
 * Token in, one contract version out. The single authorization step behind everything a client
 * can see or do, so viewing and signing cannot disagree about what a token opens.
 *
 * No workspace is passed in and none is inferred from the request: the share row names the
 * workspace, and every subsequent read is filtered by it *and* by the exact version id the share
 * names. Nothing from the request influences either.
 *
 * Null covers every failure — unknown token, revoked link, a version that is somehow not sent —
 * because the caller must answer "not found" in all of them. Telling an anonymous visitor which
 * one it was would confirm that a contract exists.
 */
type ResolvedContractShare = {
  share: ContractShare;
  version: ContractVersion;
  freelancerName: string;
  clientName: string;
  clientCompany: string | null;
  clientContactEmail: string | null;
  /** The owning workspace's timezone, so a downloaded document reads dates as it does. */
  timezone: string;
  /** The deal behind this version. Never returned to the client; read so signing can close it. */
  dealId: string;
  /** Whether the opportunity is still running. Never returned to the client. */
  dealStatus: DealStatus;
};

async function resolveActiveShare(
  token: string,
  now: Date = new Date(),
): Promise<ResolvedContractShare | null> {
  if (!looksLikeShareToken(token)) return null;

  const share = (
    await db
      .select()
      .from(contractShares)
      .where(and(eq(contractShares.token, token), isNull(contractShares.revokedAt)))
      .limit(1)
  ).at(0);

  if (!share) return null;

  // Expiry is an access fact, checked here so every path fails closed at the same moment and says
  // no more than "not found".
  if (isShareExpired(share.expiresAt, now)) return null;

  const row = (
    await db
      .select({
        version: contractVersions,
        freelancerName: workspaces.name,
        clientName: clients.name,
        clientCompany: clients.company,
        clientContactEmail: clients.contactEmail,
        timezone: workspaces.timezone,
        dealId: deals.id,
        dealStatus: deals.status,
      })
      .from(contractVersions)
      .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
      .innerJoin(deals, eq(deals.id, contracts.dealId))
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .innerJoin(workspaces, eq(workspaces.id, contractVersions.workspaceId))
      .where(
        and(
          eq(contractVersions.workspaceId, share.workspaceId),
          eq(contractVersions.id, share.contractVersionId),
        ),
      )
      .limit(1)
  ).at(0);

  if (!row) return null;

  // A share is only ever minted for a sent version; refuse anyway rather than trust that. This is
  // also what stops a link from ever showing draft content.
  if (isEditableContractStatus(row.version.status)) return null;

  return { share, ...row };
}


// ---------------------------------------------------------------------------
// The client side: unlocking a protected link
// ---------------------------------------------------------------------------

/**
 * What a token opens right now: nothing, a locked link, or the contract.
 *
 * Unknown, revoked, and expired are one answer, so an outsider learns nothing about which. The
 * unlock proof is verified against *this* share and its current key hash, so a proof for another
 * link — or one minted before the key was regenerated — opens nothing.
 */
export type ContractShareGate<T> =
  | { status: "not-found" }
  | { status: "locked" }
  | { status: "open"; document: T };

async function authorizeShare(
  token: string,
  unlock: string | undefined,
  now: Date,
): Promise<ContractShareGate<ResolvedContractShare>> {
  const resolved = await resolveActiveShare(token, now);
  if (!resolved) return { status: "not-found" };

  const { accessKeyHash } = resolved.share;
  if (!accessKeyHash) return { status: "open", document: resolved };

  return verifyUnlockToken(unlock, resolved.share.id, accessKeyHash, now)
    ? { status: "open", document: resolved }
    : { status: "locked" };
}

/**
 * Checks a submitted key and, if it is right, issues the proof the client carries afterwards.
 *
 * Constant-time comparison against the stored hash; nothing about the plaintext is stored, logged,
 * or echoed back. A wrong key and an unknown token are answered identically.
 */
export async function unlockContractShare(
  token: string,
  submittedKey: string,
  now: Date = new Date(),
): Promise<{ ok: true; cookie: UnlockCookie } | { ok: false }> {
  const resolved = await resolveActiveShare(token, now);
  if (!resolved) return { ok: false };

  const { accessKeyHash } = resolved.share;
  if (!accessKeyHash) return { ok: false };

  if (!(await verifyAccessKey(submittedKey, accessKeyHash))) return { ok: false };

  return { ok: true, cookie: unlockCookie(resolved.share.id, accessKeyHash, now) };
}

/**
 * The cookie a route should read for this token, or null when the link opens nothing. Routes hold
 * tokens; share ids are internal, and this is the one place that maps between them.
 */
export async function contractUnlockCookieName(
  token: string,
  now: Date = new Date(),
): Promise<string | null> {
  const resolved = await resolveActiveShare(token, now);
  return resolved ? unlockCookieName(resolved.share.id) : null;
}

/** What a token opens, without assembling the document: for the page that picks a form. */
export async function getContractShareState(
  token: string,
  unlock: string | undefined,
  now: Date = new Date(),
): Promise<"not-found" | "locked" | "open"> {
  return (await authorizeShare(token, unlock, now)).status;
}

export async function getSharedContract(
  token: string,
  now: Date = new Date(),
  unlock?: string,
): Promise<SharedContract | null> {
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return null;

  const resolved = gate.document;

  const { version } = resolved;

  const quote = await readSharedQuote(resolved.share.workspaceId, version.quoteVersionId);
  if (!quote) return null;

  const signature = await readSignature(resolved.share.workspaceId, version.id);
  const superseded = !(await isCurrentContractVersion(version));
  const [changeRequests, submissions] = await Promise.all([
    listContractChangeRequests(resolved.share.workspaceId, version.id),
    listSharedSubmissions(resolved.share.workspaceId, version.id),
  ]);

  return {
    freelancerName: resolved.freelancerName,
    brand: sharedBrand(version, resolved.freelancerName, `/c/${token}/logo`),
    clientName: resolved.clientName,
    clientCompany: resolved.clientCompany,
    clientContactEmail: resolved.clientContactEmail,
    title: version.title,
    body: version.body,
    versionNumber: version.versionNumber,
    status: version.status,
    sentAt: version.sentAt,
    timezone: resolved.timezone,
    // Both actions need the version to still be the live document: an old link keeps showing what
    // its holder was sent, but can no longer commit anyone to it.
    signable: acceptsSignature(version.status) && !superseded,
    canRequestChanges: acceptsChangeRequest(version.status) && !superseded,
    superseded,
    changeRequests,
    submissions,
    signature,
    quote,
  };
}

/** The signing event on a version, if it has one. Workspace-scoped like every owned read. */
async function readSignature(
  workspaceId: string,
  versionId: string,
): Promise<SharedContractSignature | null> {
  const row = (
    await db
      .select({
        signerName: contractSignatures.signerName,
        signedAt: contractSignatures.signedAt,
      })
      .from(contractSignatures)
      .where(
        and(
          eq(contractSignatures.workspaceId, workspaceId),
          eq(contractSignatures.contractVersionId, versionId),
        ),
      )
      .limit(1)
  ).at(0);

  return row ?? null;
}

/**
 * The accepted quote this contract formalizes, narrowed to what the client needs to recognise it.
 *
 * Scoped to the workspace the share named, and read through the contract version's own
 * `quoteVersionId` — a client cannot ask for a different quote, and the totals come from the
 * accepted version's stored snapshot rather than being recalculated or restated here.
 */
async function readSharedQuote(
  workspaceId: string,
  quoteVersionId: string,
): Promise<SharedContractQuote | null> {
  const version = (
    await db
      .select()
      .from(quoteVersions)
      .where(
        and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, quoteVersionId)),
      )
      .limit(1)
  ).at(0);

  if (!version) return null;

  const { totals } = await loadVersionContent(version);

  return {
    versionNumber: version.versionNumber,
    title: version.title,
    currency: version.currency,
    totalMinor: totals.totalMinor,
  };
}

// ---------------------------------------------------------------------------
// The client side: signing
// ---------------------------------------------------------------------------

/** Bounds on stated identity. Long enough for real names and addresses, and no longer. */
const MAX_SIGNER_NAME = 160;
const MAX_SIGNER_EMAIL = 320;
const MAX_SIGNATURE = 160;

/**
 * What the signer confirms, in the words they are shown.
 *
 * Server-owned: the form displays this constant and the signing record copies it, so a submission
 * cannot alter what it claims to have agreed to, and re-wording it later cannot change what a
 * past signer is recorded as having confirmed.
 *
 * It says what the product can honestly say. PRODUCT.md §16 forbids claiming certified or legally
 * equivalent electronic signing, so this states an agreement, not a legal guarantee.
 */
export const SIGNING_CONFIRMATION_STATEMENT =
  "I have read this contract and I agree to it. I am signing it electronically.";

export type SignatureInput = {
  signerName: string;
  signerEmail: string;
  signature: string;
};

export type SigningRefusal = "not-found" | "not-signable";

export type SigningResult =
  | { ok: true; signature: SharedContractSignature }
  | { ok: false; reason: SigningRefusal };

/**
 * Validates a signing submission at the trust boundary.
 *
 * Everything here is a claim by an anonymous visitor: the name and email are stated, not verified,
 * and the signature is typed text. They are bounded and shape-checked so that nothing malformed is
 * stored, and that is the entire meaning of "valid" — no field of this form asserts identity.
 *
 * The confirmation is a required, explicit act (PRODUCT.md §19): its absence is a refusal, never a
 * default. What was confirmed comes from `SIGNING_CONFIRMATION_STATEMENT`, not from the form.
 */
export function parseSignatureInput(formData: FormData): Parsed<SignatureInput> {
  const signerName = readField(formData, "signerName");
  const signerEmail = readField(formData, "signerEmail");
  const signature = readField(formData, "signature");
  const confirmed = readField(formData, "confirm") === "yes";

  const fieldErrors: Record<string, string> = {};

  if (!signerName) fieldErrors.signerName = "Enter your full name.";
  else if (signerName.length > MAX_SIGNER_NAME) {
    fieldErrors.signerName = `Please keep this under ${MAX_SIGNER_NAME} characters.`;
  }

  if (!signerEmail) fieldErrors.signerEmail = "Enter your email address.";
  else if (signerEmail.length > MAX_SIGNER_EMAIL || !looksLikeEmail(signerEmail)) {
    fieldErrors.signerEmail = "Enter a valid email address.";
  }

  if (!signature) fieldErrors.signature = "Type your name to sign.";
  else if (signature.length > MAX_SIGNATURE) {
    fieldErrors.signature = `Please keep this under ${MAX_SIGNATURE} characters.`;
  }

  if (!confirmed) fieldErrors.confirm = "You must confirm that you agree to this contract.";

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return { ok: true, value: { signerName, signerEmail, signature } };
}

/**
 * Records a signature on the contract version the token opens, and wins the deal.
 *
 * Everything consequential is re-derived here, and none of it can be influenced by the caller:
 *
 *   - the share is resolved again from the token, so a link revoked a moment ago cannot sign;
 *   - the version comes from the share, never from a submitted id, so a signature can only ever
 *     land on the exact version that was authorized;
 *   - whether it may still be signed comes from the stored status through `acceptsSignature`, and
 *     from the version still being the contract's current one — so a draft, an already-signed
 *     version, or a superseded one refuses regardless of what the page was showing;
 *   - the deal is the one behind that version, and PRODUCT.md §21 wins it outright: a contract
 *     only exists where one was required, so signing it *is* completion. Nothing submitted names
 *     the deal or its outcome.
 *
 * The signer's fields are the only client-supplied values, and they are stored as stated —
 * unverified, and never treated as proof of identity.
 *
 * The event, the version's `signed` status, and the deal's `won` status are written in one
 * transaction. The unique index on the version is the real backstop against a double submit, and
 * the status guard means a version whose state changed between rendering and submission fails
 * closed rather than signing something else.
 */
export async function signSharedContract(
  token: string,
  input: SignatureInput,
  now: Date = new Date(),
  unlock?: string,
): Promise<SigningResult> {
  // The same gate the page uses: revoked, expired, or still locked cannot act.
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return { ok: false, reason: "not-found" };

  const resolved = gate.document;

  const { share, version, dealId, dealStatus } = resolved;

  // The document's own rule, and the deal's. A signature on a closed deal would be an agreement
  // the opportunity can no longer hold.
  if (!acceptsClientAction(dealStatus)) return { ok: false, reason: "not-signable" };
  if (!acceptsSignature(version.status)) return { ok: false, reason: "not-signable" };
  if (!(await isCurrentContractVersion(version))) return { ok: false, reason: "not-signable" };

  const signatureId = randomUUID();

  try {
    db.transaction((tx) => {
      tx.insert(contractSignatures)
        .values({
          id: signatureId,
          workspaceId: share.workspaceId,
          contractVersionId: version.id,
          contractShareId: share.id,
          signerName: input.signerName,
          signerEmail: input.signerEmail,
          signature: input.signature,
          confirmationStatement: SIGNING_CONFIRMATION_STATEMENT,
          signedAt: now,
        })
        .run();

      // The status is the only column signing writes to the version, and it is written only if
      // the status is still the one checked above. Its title, body, and the accepted quote it
      // references are untouched.
      const updated = tx
        .update(contractVersions)
        .set({ status: "signed" })
        .where(
          and(
            eq(contractVersions.workspaceId, share.workspaceId),
            eq(contractVersions.id, version.id),
            eq(contractVersions.status, version.status),
          ),
        )
        .run();

      if (updated.changes !== 1) throw LOST_RACE;

      // Same transaction as the signature, so the two cannot disagree about whether it happened.
      tx.insert(notifications)
        .values(
          notificationValues({
            workspaceId: share.workspaceId,
            kind: "contract_signed",
            subject: resolved.clientName,
            dealId,
            sourceId: signatureId,
            createdAt: now,
          }),
        )
        .onConflictDoNothing()
        .run();

      // The deal is won by the signature, not by anything the signer said. Guarded on `open`, so
      // a deal already closed is neither reopened nor re-won.
      tx.update(deals)
        // Written with the status: the moment a signature wins the deal is the moment recorded.
        .set({ status: dealStatusOnContractSigned(), closedAt: now })
        .where(
          and(
            eq(deals.workspaceId, share.workspaceId),
            eq(deals.id, dealId),
            eq(deals.status, "open"),
          ),
        )
        .run();
    });
  } catch (error) {
    // The unique index on contract_version_id is what actually stops a second signature, so a
    // double-submit lands here rather than recording two signings of one document.
    if (error === LOST_RACE || isUniqueViolation(error)) {
      return { ok: false, reason: "not-signable" };
    }
    throw error;
  }

  return { ok: true, signature: { signerName: input.signerName, signedAt: now } };
}

/** Thrown to roll back a signature whose version changed state first. */
const LOST_RACE = new Error("contract version changed before it was signed");

// ---------------------------------------------------------------------------
// The client side: asking for changes
// ---------------------------------------------------------------------------

/** Long enough for a real explanation, bounded because it is unauthenticated input. */
const MAX_MESSAGE = 2000;

export type ChangeRequestRefusal = "not-found" | "not-actionable";

export type ChangeRequestResult =
  | { ok: true; request: SharedContractChangeRequest }
  | { ok: false; reason: ChangeRequestRefusal };

/**
 * The client's explanation of what they want changed. Required: a change request with no message
 * tells the freelancer nothing and cannot become a revision.
 */
export function parseContractChangeRequestInput(formData: FormData): Parsed<string> {
  const message = readField(formData, "message");

  if (!message) {
    return { ok: false, fieldErrors: { message: "Tell us what you would like changed." } };
  }
  if (message.length > MAX_MESSAGE) {
    return {
      ok: false,
      fieldErrors: { message: `Please keep this under ${MAX_MESSAGE} characters.` },
    };
  }

  return { ok: true, value: message };
}

/**
 * Records a client's request for changes to the contract version their token opens.
 *
 * Everything consequential is re-derived here, and none of it can be influenced by the caller:
 *
 *   - the share is resolved again from the token, so a link revoked a moment ago cannot act;
 *   - the version comes from the share, never from a submitted id, so a request can only ever
 *     land on the exact version that was authorized — and the contract, workspace, deal, and
 *     accepted quote it belongs to are all reached from that row, never named by the request;
 *   - whether it may still be asked comes from the stored status through `acceptsChangeRequest`
 *     and from the version still being current, so a signed, already-answered, or superseded
 *     version refuses regardless of what the page was showing.
 *
 * The message is the only client-supplied value, and it is stored as text that is never
 * interpreted. The client never edits the contract itself: PRODUCT.md §11 makes a revision the
 * freelancer's answer, which is a different version this action does not create.
 *
 * The event and the version's new status are written in one transaction. Nothing else about the
 * version is touched: its title, body, sent timestamp, and accepted quote stay exactly as sent.
 * The status guard means a version whose state changed between rendering and submission fails
 * closed rather than acting on something else.
 */
export async function requestContractChanges(
  token: string,
  message: string,
  now: Date = new Date(),
  unlock?: string,
): Promise<ChangeRequestResult> {
  // The same gate the page uses: revoked, expired, or still locked cannot act.
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return { ok: false, reason: "not-found" };

  const resolved = gate.document;

  const { share, version } = resolved;

  if (!acceptsClientAction(resolved.dealStatus)) return { ok: false, reason: "not-actionable" };
  if (!acceptsChangeRequest(version.status)) return { ok: false, reason: "not-actionable" };
  if (!(await isCurrentContractVersion(version))) return { ok: false, reason: "not-actionable" };

  const requestId = randomUUID();

  try {
    db.transaction((tx) => {
      tx.insert(contractChangeRequests)
        .values({
          id: requestId,
          workspaceId: share.workspaceId,
          contractVersionId: version.id,
          contractShareId: share.id,
          message,
          createdAt: now,
        })
        .run();

      // The status is the only column a change request may write, and it is written only if the
      // status is still the one checked above. Two clicks racing therefore produce one request:
      // the loser changes nothing, event included.
      const updated = tx
        .update(contractVersions)
        .set({ status: "changes_requested" })
        .where(
          and(
            eq(contractVersions.workspaceId, share.workspaceId),
            eq(contractVersions.id, version.id),
            eq(contractVersions.status, version.status),
          ),
        )
        .run();

      if (updated.changes !== 1) throw LOST_CHANGE_RACE;

      tx.insert(notifications)
        .values(
          notificationValues({
            workspaceId: share.workspaceId,
            kind: "contract_changes_requested",
            subject: resolved.clientName,
            dealId: resolved.dealId,
            sourceId: requestId,
            createdAt: now,
          }),
        )
        .onConflictDoNothing()
        .run();
    });
  } catch (error) {
    if (error === LOST_CHANGE_RACE) return { ok: false, reason: "not-actionable" };
    throw error;
  }

  return { ok: true, request: { message, createdAt: now } };
}

/** Thrown to roll back a request whose version was acted on by someone else first. */
const LOST_CHANGE_RACE = new Error("contract version changed before the request was recorded");

/**
 * What has been asked about one version, oldest first.
 *
 * Workspace-scoped like every owned read. The client-facing view passes the workspace it got from
 * the share; the contract editor passes the one from `requireWorkspace()`.
 */
export async function listContractChangeRequests(
  workspaceId: string,
  versionId: string,
): Promise<SharedContractChangeRequest[]> {
  return db
    .select({
      message: contractChangeRequests.message,
      createdAt: contractChangeRequests.createdAt,
    })
    .from(contractChangeRequests)
    .where(
      and(
        eq(contractChangeRequests.workspaceId, workspaceId),
        eq(contractChangeRequests.contractVersionId, versionId),
      ),
    )
    .orderBy(asc(contractChangeRequests.createdAt));
}

// ---------------------------------------------------------------------------
// The client side: returning a contract signed elsewhere
// ---------------------------------------------------------------------------

/** The client's own label for the file, kept for display and bounded like any stored text. */
const MAX_FILE_NAME = 200;

export type UploadedDocument = {
  fileName: string;
  contentType: SupportedUploadType;
  bytes: Uint8Array;
};

export type UploadRefusal = "not-found" | "not-uploadable" | "too-many-submissions";

/**
 * How many signed copies one contract version will accept.
 *
 * Returning a document is the one thing an anonymous holder of a live contract link can do that
 * *writes bytes to disk*, and nothing in the lifecycle stops them repeating it: the version stays
 * signable until the freelancer confirms one. Without a ceiling, a single leaked link is unbounded
 * storage growth and an unbounded notification list.
 *
 * The same shape as the line-item and charge ceilings in `lib/data/quotes.ts`: a stored count, a
 * refusal, and no new state. Set well above any honest use — a client who sends the wrong page and
 * corrects it twice is nowhere near it.
 */
const MAX_SUBMISSIONS = 10;

export type UploadResult =
  | { ok: true; submission: SharedContractSubmission }
  | { ok: false; reason: UploadRefusal };

/**
 * Validates a returned file at the trust boundary, before a byte of it is stored.
 *
 * Async because reading the upload is, which is the one place this parser differs from the
 * synchronous `parse<Entity>Input` functions elsewhere. Everything else is the same contract:
 * either a value the rest of the code may rely on, or per-field errors.
 *
 * What is checked, and why each matters: that something was actually attached; that its declared
 * type is on the allowlist in `lib/contract-documents.ts`; that its size is within the cap; and
 * that its leading bytes match the type it claims, because a submitter chooses the filename and
 * the content-type header and neither is evidence.
 *
 * What is deliberately *not* checked: whether the document is genuine, complete, or actually
 * signed. PRODUCT.md §11 makes that the freelancer's judgement, not the product's.
 */
export async function readUploadedDocument(
  formData: FormData,
): Promise<Parsed<UploadedDocument>> {
  const file = formData.get("document");

  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, fieldErrors: { document: "Attach your signed contract." } };
  }

  if (!isSupportedUploadType(file.type)) {
    return {
      ok: false,
      fieldErrors: { document: `Upload one of: ${SUPPORTED_UPLOAD_LABELS}.` },
    };
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      fieldErrors: {
        document: `That file is too large. The limit is ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))}MB.`,
      },
    };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  if (!looksLikeUploadType(bytes, file.type)) {
    return {
      ok: false,
      fieldErrors: { document: "That file does not look like the type it claims to be." },
    };
  }

  // The name is a label. It never reaches a path — `storeSignedDocument` generates the key.
  const fileName = file.name.slice(0, MAX_FILE_NAME) || "signed-contract";

  return { ok: true, value: { fileName, contentType: file.type, bytes } };
}

/**
 * Records a contract the client signed outside QuoteFlow and returned.
 *
 * Authorization is the share and nothing else, re-resolved here so a link revoked a moment ago
 * cannot upload. The version comes from the share row, and the contract, workspace, and deal are
 * reached from it — none of them can be named by the submission.
 *
 * Eligibility is the same rule that governs in-product signing: the version must still accept a
 * signature and must still be the current one. A contract already completed — signed in the
 * product, or confirmed from an earlier submission — therefore refuses, because its version is no
 * longer in a signable status.
 *
 * This completes nothing. PRODUCT.md §11 requires the freelancer to confirm a returned document
 * before the deal is won, so the row is written with `confirmedAt` null, the version keeps its
 * status, and the deal keeps its own. The only side effect beyond the row is the stored file.
 */
export async function submitSignedDocument(
  token: string,
  upload: UploadedDocument,
  now: Date = new Date(),
  unlock?: string,
): Promise<UploadResult> {
  // The same gate the page uses: revoked, expired, or still locked cannot act.
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return { ok: false, reason: "not-found" };

  const resolved = gate.document;

  const { share, version } = resolved;

  if (!acceptsClientAction(resolved.dealStatus)) return { ok: false, reason: "not-uploadable" };
  if (!acceptsSignature(version.status)) return { ok: false, reason: "not-uploadable" };
  if (!(await isCurrentContractVersion(version))) return { ok: false, reason: "not-uploadable" };

  // Counted before anything is written, so a refused upload costs no disk.
  const returned = (
    await db
      .select({ total: sql<number>`count(*)` })
      .from(contractDocumentSubmissions)
      .where(
        and(
          eq(contractDocumentSubmissions.workspaceId, share.workspaceId),
          eq(contractDocumentSubmissions.contractVersionId, version.id),
        ),
      )
  ).at(0);

  if ((returned?.total ?? 0) >= MAX_SUBMISSIONS) {
    return { ok: false, reason: "too-many-submissions" };
  }

  // Written only once the row can be, so a refused upload leaves nothing behind. Every guard
  // above has already run, so the only way the row can still fail is the transaction itself —
  // which is why the file is removed again below rather than left behind for good.
  const storageKey = await storeSignedDocument(upload.bytes, upload.contentType);
  const submissionId = randomUUID();

  // The submission and the notification go together: a returned document the freelancer is never
  // told about would defeat the point of it needing their review.
  //
  // The file is already on disk at this point. If this throws, the bytes are referenced by
  // nothing, so they are removed and the error is re-raised unchanged. A crash *between* the two
  // still leaves a file — nothing short of a journal fixes that, and `npm run db:verify` reports
  // it rather than the product pretending it cannot happen.
  try {
    db.transaction((tx) => {
      tx.insert(contractDocumentSubmissions)
        .values({
          id: submissionId,
          workspaceId: share.workspaceId,
          contractVersionId: version.id,
          contractShareId: share.id,
          fileName: upload.fileName,
          contentType: upload.contentType,
          byteSize: upload.bytes.byteLength,
          storageKey,
          submittedAt: now,
          confirmedAt: null,
        })
        .run();

      tx.insert(notifications)
        .values(
          notificationValues({
            workspaceId: share.workspaceId,
            kind: "contract_document_returned",
            subject: resolved.clientName,
            dealId: resolved.dealId,
            sourceId: submissionId,
            createdAt: now,
          }),
        )
        .onConflictDoNothing()
        .run();
    });
  } catch (error) {
    await discardSignedDocument(storageKey);
    throw error;
  }

  return {
    ok: true,
    submission: { fileName: upload.fileName, submittedAt: now, confirmed: false },
  };
}

/**
 * What the client has returned on one version, oldest first.
 *
 * Narrowed like everything else they see: their own file's name, when it arrived, and whether the
 * freelancer has accepted it. No ids, no storage key, no path.
 */
export async function listSharedSubmissions(
  workspaceId: string,
  versionId: string,
): Promise<SharedContractSubmission[]> {
  const rows = await db
    .select({
      fileName: contractDocumentSubmissions.fileName,
      submittedAt: contractDocumentSubmissions.submittedAt,
      confirmedAt: contractDocumentSubmissions.confirmedAt,
    })
    .from(contractDocumentSubmissions)
    .where(
      and(
        eq(contractDocumentSubmissions.workspaceId, workspaceId),
        eq(contractDocumentSubmissions.contractVersionId, versionId),
      ),
    )
    .orderBy(asc(contractDocumentSubmissions.submittedAt));

  return rows.map(({ fileName, submittedAt, confirmedAt }) => ({
    fileName,
    submittedAt,
    confirmed: confirmedAt !== null,
  }));
}

/**
 * The branding a shared document is presented with.
 *
 * Read from the version's own snapshot, never from the workspace's current settings: PRODUCT.md
 * §11 requires that changing branding not alter a document a client already holds. A version sent
 * before branding existed has no snapshot, and falls back to the defaults rather than to today's.
 *
 * `logoUrl` is the share's own route. The storage key never leaves the server, and the token the
 * client already holds is what authorizes the image.
 */
function sharedBrand(
  version: { brandName: string | null; brandLogoKey: string | null; brandPrimaryColor: string | null; brandAccentColor: string | null; brandTypography: BrandTypography | null },
  freelancerName: string,
  logoUrl: string,
): BrandPresentation {
  return {
    name: version.brandName ?? freelancerName,
    logoUrl: version.brandLogoKey ? logoUrl : null,
    primaryColor: version.brandPrimaryColor ?? DEFAULT_BRAND_PRIMARY_COLOR,
    accentColor: version.brandAccentColor ?? DEFAULT_BRAND_ACCENT_COLOR,
    typography: version.brandTypography ?? DEFAULT_BRAND_TYPOGRAPHY,
  };
}

/**
 * What a client-facing contract download needs, once the token has opened something.
 *
 * Gated identically to the page, so the printable copy is reachable exactly where the contract is.
 */
export async function openSharedContractForDownload(
  token: string,
  unlock: string | undefined,
  now: Date = new Date(),
): Promise<{ workspaceId: string; dealId: string; versionNumber: number; timezone: string } | null> {
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return null;

  const { share, version, timezone, dealId } = gate.document;
  return {
    workspaceId: share.workspaceId,
    dealId,
    versionNumber: version.versionNumber,
    timezone,
  };
}
