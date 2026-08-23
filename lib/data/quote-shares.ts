/**
 * SOT: share link, client access, share token, revocation, client-facing quote, unauthenticated,
 * client decision, accept quote, reject quote, request changes
 *
 * WHAT:
 * The only way an unauthenticated visitor reaches commercial data, the only place a client access
 * credential is minted, verified, or revoked, and the only place a client's decision is recorded.
 *
 * WHY:
 * Everything else in `lib/data/*` starts from `requireWorkspace()`. This file is the one
 * deliberate exception, so the rules that replace that guard have to live in one readable place
 * rather than being re-decided per route:
 *
 *   - the token is the credential (minted in `lib/share-token.ts`); the URL segment carrying it
 *     is input, never authority;
 *   - the share row says which workspace and which *single* quote version it opens, so holding
 *     one token can never widen into anything else;
 *   - `revokedAt` and `expiresAt` are checked on every read, which is what makes access revocable
 *     and time-limited. Both are access facts, and neither says anything about the quote itself;
 *   - a share may also carry an access key. The token then identifies the link and the key opens
 *     it: `resolveActiveShare` returns the share either way, and `authorizeShare` is what refuses
 *     to hand over content — or to act — until an unlock proof for *this* share is presented;
 *   - the returned view is a narrowed shape: no ids, no workspace, nothing internal. A field a
 *     client should not see cannot leak by accident, because it is never selected;
 *   - viewing and deciding resolve the token through the same function, so a decision can only
 *     ever land on the version the client was actually shown;
 *   - a *consequential* action also needs the deal itself to still be open. Access and commerce
 *     are separate questions: a closed deal's quote stays readable under its own share rules, and
 *     stops being something a client can act on.
 *
 * Commercial expiry is *not* an access check. PRODUCT.md §7 keeps an expired quote viewable while
 * it stops being an active proposal, so expiry is presented (`lib/quote-status.ts`) and blocks a
 * decision, while revocation is what denies access outright. The two are separate on purpose.
 *
 * The lifecycle rules themselves are not defined here: `acceptsClientDecision()` in
 * `lib/quote-status.ts` and `dealStatusOnQuoteAcceptance()` in `lib/deal-status.ts` are shared
 * with the workspace so both sides read one definition. Accepting a quote may therefore close the
 * deal, but the deal's own stored `contractRequired` decides that — nothing a client sends does.
 *
 * WHERE:
 * `app/(client)/q/[token]/page.tsx` and its actions are the only client-facing consumers; the
 * quote editor uses the workspace-scoped functions to create, list, and revoke links, and to read
 * what the client decided.
 */
import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, isNull } from "drizzle-orm";

import type { AdjustmentKind } from "../adjustment";
import {
  DEFAULT_BRAND_ACCENT_COLOR,
  DEFAULT_BRAND_PRIMARY_COLOR,
  DEFAULT_BRAND_TYPOGRAPHY,
  type BrandPresentation,
  type BrandTypography,
} from "../branding";
import type { ChargeCategory } from "../charge-category";
import { db } from "../db";
import {
  clients,
  deals,
  notifications,
  quoteDecisions,
  quoteShares,
  quoteVersions,
  quotes,
  workspaces,
  type QuoteShare,
  type QuoteVersion,
} from "../db/schema";
import type { CurrencyCode } from "../currency";
import {
  acceptsClientAction,
  dealStatusOnQuoteAcceptance,
  type DealStatus,
} from "../deal-status";
import type { NotificationKind } from "../notification-kind";
import { readField, type Parsed } from "../form-state";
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
import { looksLikeShareToken, mintShareToken } from "../share-token";
import { endOfLocalDay, parseCalendarDate } from "../timezone";
import {
  acceptsClientDecision,
  isEditableStatus,
  presentedStatus,
  type ClientDecision,
  type QuoteStatus,
} from "../quote-status";
import { notificationValues } from "./notifications";
import { adjustmentAmountMinor, lineTotalMinor, type QuoteTotals } from "../quote-totals";
import { isCurrentVersion, loadVersionContent, readDiscount } from "./quotes";

export type ShareRefusal = "unknown-version" | "not-sent" | "unknown-share";

export type ShareMutation<T> = { ok: true; share: T } | { ok: false; reason: ShareRefusal };

/**
 * What the quote editor shows about a link. The token is included — the freelancer owns it — and
 * the access key hash never is: `protected` says only *whether* a key is set.
 */
export type ShareSummary = Pick<
  QuoteShare,
  "id" | "token" | "createdAt" | "revokedAt" | "expiresAt"
> & { protected: boolean };

/** What a freelancer may put on a new link. Both optional, and independent of each other. */
export type ShareOptions = {
  expiresAt?: Date | null;
  /** When true a key is generated and returned once; only its hash is stored. */
  protect?: boolean;
};

/** One line as the client sees it — the same numbers, without the row's identifiers. */
export type SharedQuoteLine = {
  /** The label the client reads first. */
  name: string;
  /** Optional detail under it. Copied when the line came from a service, never looked up. */
  description: string | null;
  /** The label this line is sold by, if it has one. */
  unit: string | null;
  quantityThousandths: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
};

/** A discount, tax, or fee: how it was expressed, and what it came to on this quote. */
export type SharedQuoteCharge = {
  label: string;
  /** Whether the amount is levied or charged. Null on the discount, which is neither. */
  category: ChargeCategory | null;
  kind: AdjustmentKind;
  value: number;
  amountMinor: number;
};

/**
 * Everything the client-facing page may render, and nothing else. Assembled here rather than in
 * the page so no route can widen it by reaching for another field of the underlying rows.
 */
export type SharedQuote = {
  freelancerName: string;
  /** How this version is presented, from its own snapshot. Never today's workspace branding. */
  brand: BrandPresentation;
  clientName: string;
  clientCompany: string | null;
  /** The quote's own client-facing title. The deal's internal title is never sent here. */
  title: string;
  /**
   * The rest of what the version proposes: scope, timing, terms. Owned by the version and frozen
   * with it, so a client always reads what they were sent. The deal's own description is internal
   * and never appears here.
   */
  summary: string | null;
  timeline: string | null;
  terms: string | null;
  versionNumber: number;
  status: QuoteStatus;
  expired: boolean;
  /** Whether this version can still be accepted, rejected, or sent a change request. */
  decidable: boolean;
  /** True once the freelancer has started a newer version in answer to this one. */
  superseded: boolean;
  /** What the client has already said about this version, oldest first. */
  decisions: SharedQuoteDecision[];
  sentAt: Date | null;
  validUntil: Date | null;
  /**
   * The timezone the sender's dates were written in, so this page reads "valid until the 31st"
   * back as the 31st. It says nothing about the workspace beyond how to read the dates already
   * on this document, and it is the same value the generated PDF renders with — which is what
   * stops the page and the file from disagreeing about a validity date.
   */
  timezone: string;
  currency: CurrencyCode;
  lines: SharedQuoteLine[];
  discount: SharedQuoteCharge | null;
  charges: SharedQuoteCharge[];
  totals: QuoteTotals;
};

/** A decision as either side sees it: what was said, and when. */
export type SharedQuoteDecision = {
  decision: ClientDecision;
  message: string | null;
  createdAt: Date;
};

// ---------------------------------------------------------------------------
// The workspace side: create, list, revoke
// ---------------------------------------------------------------------------

/**
 * Opens client access to one sent version.
 *
 * The version id came from a form, so it is re-read scoped to the workspace before anything is
 * written, and refused unless it has actually been sent — a draft has been shown to nobody and
 * must not become shareable by guessing its id.
 */
export async function shareQuoteVersion(
  workspaceId: string,
  versionId: string,
  options: ShareOptions = {},
): Promise<ShareMutation<ShareSummary> & { accessKey?: string }> {
  const version = await findWorkspaceVersion(workspaceId, versionId);
  if (!version) return { ok: false, reason: "unknown-version" };
  if (isEditableStatus(version.status)) return { ok: false, reason: "not-sent" };

  // Generated here and returned once. Only the hash is stored, so this is the single moment the
  // plaintext exists — it is never written to the row, a log, or any later response.
  const accessKey = options.protect ? mintAccessKey() : null;

  const share: QuoteShare = {
    id: randomUUID(),
    workspaceId,
    quoteVersionId: version.id,
    token: mintShareToken(),
    expiresAt: options.expiresAt ?? null,
    accessKeyHash: accessKey ? await hashAccessKey(accessKey) : null,
    createdAt: new Date(),
    revokedAt: null,
  };

  await db.insert(quoteShares).values(share);

  return {
    ok: true,
    share: toSummary(share),
    ...(accessKey ? { accessKey } : {}),
  };
}


/**
 * Reads the two optional controls a freelancer may put on a new link.
 *
 * The date is parsed the same way a quote's validity is — a plain `YYYY-MM-DD`, taken as the end
 * of that day — and anything unparseable is a field error rather than a link that never expires.
 * `protect` is an explicit choice, so a key is never generated by accident.
 */
export function parseShareAccessInput(
  formData: FormData,
  now: Date,
  timezone: string,
): Parsed<ShareOptions> {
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
function toSummary(share: QuoteShare): ShareSummary {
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
 * Replaces a link's access key without touching the document.
 *
 * The old key stops working the moment the new hash is written, and so does every unlock issued
 * against it — an unlock proof is bound to the hash it was minted under. The version, its content,
 * and its own status are untouched: this is access, not commercial history.
 */
export async function regenerateQuoteShareKey(
  workspaceId: string,
  shareId: string,
): Promise<{ ok: true; accessKey: string } | { ok: false; reason: ShareRefusal }> {
  const share = (
    await db
      .select()
      .from(quoteShares)
      .where(and(eq(quoteShares.workspaceId, workspaceId), eq(quoteShares.id, shareId)))
      .limit(1)
  ).at(0);

  if (!share) return { ok: false, reason: "unknown-share" };

  const accessKey = mintAccessKey();

  await db
    .update(quoteShares)
    .set({ accessKeyHash: await hashAccessKey(accessKey) })
    .where(and(eq(quoteShares.workspaceId, workspaceId), eq(quoteShares.id, shareId)));

  return { ok: true, accessKey };
}

/** Links for one version, newest first. Scoped to the workspace like every owned read. */
export async function listQuoteShares(
  workspaceId: string,
  versionId: string,
): Promise<ShareSummary[]> {
  const rows = await db
    .select({
      id: quoteShares.id,
      token: quoteShares.token,
      createdAt: quoteShares.createdAt,
      revokedAt: quoteShares.revokedAt,
      expiresAt: quoteShares.expiresAt,
      // Whether a key is set, computed in SQL so the hash itself is never selected.
      accessKeyHash: quoteShares.accessKeyHash,
    })
    .from(quoteShares)
    .where(
      and(eq(quoteShares.workspaceId, workspaceId), eq(quoteShares.quoteVersionId, versionId)),
    )
    .orderBy(desc(quoteShares.createdAt));

  return rows.map(({ accessKeyHash, ...row }) => ({
    ...row,
    protected: accessKeyHash !== null,
  }));
}

/**
 * Revokes one link. The row survives so the revocation stays visible, and every later lookup
 * fails on `revokedAt` — the token itself is not reusable afterwards.
 *
 * Already-revoked is treated as success: the freelancer asked for this link to stop working, and
 * it does not.
 */
export async function revokeQuoteShare(
  workspaceId: string,
  shareId: string,
): Promise<{ ok: true } | { ok: false; reason: ShareRefusal }> {
  const share = (
    await db
      .select()
      .from(quoteShares)
      .where(and(eq(quoteShares.workspaceId, workspaceId), eq(quoteShares.id, shareId)))
      .limit(1)
  ).at(0);

  if (!share) return { ok: false, reason: "unknown-share" };
  if (share.revokedAt) return { ok: true };

  await db
    .update(quoteShares)
    .set({ revokedAt: new Date() })
    .where(and(eq(quoteShares.workspaceId, workspaceId), eq(quoteShares.id, shareId)));

  return { ok: true };
}

async function findWorkspaceVersion(
  workspaceId: string,
  versionId: string,
): Promise<QuoteVersion | undefined> {
  return (
    await db
      .select()
      .from(quoteVersions)
      .where(and(eq(quoteVersions.workspaceId, workspaceId), eq(quoteVersions.id, versionId)))
      .limit(1)
  ).at(0);
}

// ---------------------------------------------------------------------------
// The client side: one token, one quote version
// ---------------------------------------------------------------------------

/**
 * Resolves a client's token into the single quote version it opens, or null.
 *
 * Null covers every failure — unknown token, revoked link, a version that is somehow not sent —
 * because the caller must answer "not found" in all of them. Telling an anonymous visitor which
 * one it was would confirm that a quote exists.
 *
 * No workspace is passed in and none is inferred from the request: the share row names the
 * workspace, and every subsequent read is filtered by it, so a token can only ever open the
 * commercial context it was minted for.
 */
type ResolvedShare = {
  share: QuoteShare;
  version: QuoteVersion;
  freelancerName: string;
  clientName: string;
  clientCompany: string | null;
  /** The owning workspace's timezone, so a downloaded document reads dates as it does. */
  timezone: string;
  /**
   * The deal behind this version, as stored. Never returned to the client — it is read here so
   * that acceptance can decide the deal's outcome from the workspace's own recorded decision,
   * reached through the same join that authorized the token.
   */
  dealId: string;
  /** Whether the opportunity is still running. Never returned to the client. */
  dealStatus: DealStatus;
  dealContractRequired: boolean;
};

/**
 * Token in, one quote version out. The single authorization step behind everything a client can
 * see or do, so viewing and deciding cannot disagree about what a token opens.
 *
 * The share row supplies the workspace; the version query is filtered by that workspace *and*
 * the exact version id the share names. Nothing from the request influences either.
 */
async function resolveActiveShare(
  token: string,
  now: Date = new Date(),
): Promise<ResolvedShare | null> {
  if (!looksLikeShareToken(token)) return null;

  const share = (
    await db
      .select()
      .from(quoteShares)
      .where(and(eq(quoteShares.token, token), isNull(quoteShares.revokedAt)))
      .limit(1)
  ).at(0);

  if (!share) return null;

  // Expiry is an access fact, checked here so *every* path — viewing, deciding, the logo route —
  // fails closed at the same moment, and says no more than "not found".
  if (isShareExpired(share.expiresAt, now)) return null;

  const row = (
    await db
      .select({
        version: quoteVersions,
        freelancerName: workspaces.name,
        clientName: clients.name,
        clientCompany: clients.company,
        timezone: workspaces.timezone,
        dealId: deals.id,
        dealStatus: deals.status,
        dealContractRequired: deals.contractRequired,
      })
      .from(quoteVersions)
      .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
      .innerJoin(deals, eq(deals.id, quotes.dealId))
      .innerJoin(clients, eq(clients.id, deals.clientId))
      .innerJoin(workspaces, eq(workspaces.id, quoteVersions.workspaceId))
      .where(
        and(
          eq(quoteVersions.workspaceId, share.workspaceId),
          eq(quoteVersions.id, share.quoteVersionId),
        ),
      )
      .limit(1)
  ).at(0);

  if (!row) return null;

  // A share is only ever minted for a sent version; refuse anyway rather than trust that.
  if (isEditableStatus(row.version.status)) return null;

  return { share, ...row };
}


// ---------------------------------------------------------------------------
// The client side: unlocking a protected link
// ---------------------------------------------------------------------------

/**
 * What a token opens right now.
 *
 * Three answers, and the caller must handle all three: nothing (unknown, revoked, or expired — one
 * response, so an outsider learns nothing about which), a locked link that needs its key, or the
 * document itself.
 *
 * `unlock` is whatever proof the request carried. It is verified against *this* share and its
 * current key hash, so a proof for another link, or one minted before the key was regenerated,
 * does not open anything.
 */
export type ShareGate<T> =
  | { status: "not-found" }
  | { status: "locked" }
  | { status: "open"; document: T };

async function authorizeShare(
  token: string,
  unlock: string | undefined,
  now: Date,
): Promise<ShareGate<ResolvedShare>> {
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
 * The key is verified against the stored hash with a constant-time comparison; nothing about the
 * plaintext is stored, logged, or echoed back. A wrong key and an unknown token are answered the
 * same way, so the form cannot be used to discover which links exist.
 *
 * The proof is not a session in any general sense: it names one share, it is bound to that share's
 * current key hash, and it grants nothing that revocation or expiry do not immediately take back.
 */
export async function unlockQuoteShare(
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
 * The cookie a route should read for this token, or null when the link opens nothing.
 *
 * Routes have a token and a cookie jar; share ids are internal. This is the one place that maps
 * between them, so no route has to learn what a share id is — or be told one.
 */
export async function quoteUnlockCookieName(
  token: string,
  now: Date = new Date(),
): Promise<string | null> {
  const resolved = await resolveActiveShare(token, now);
  return resolved ? unlockCookieName(resolved.share.id) : null;
}

/** What a token opens, without assembling the document: for the page that picks a form. */
export async function getQuoteShareState(
  token: string,
  unlock: string | undefined,
  now: Date = new Date(),
): Promise<"not-found" | "locked" | "open"> {
  return (await authorizeShare(token, unlock, now)).status;
}

export async function getSharedQuote(
  token: string,
  now: Date = new Date(),
  unlock?: string,
): Promise<SharedQuote | null> {
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return null;

  const resolved = gate.document;

  const { version, items, charges, totals } = await loadVersionContent(resolved.version);
  const discount = readDiscount(version);
  const status = presentedStatus(version.status, version.validUntil, now);
  const superseded = !(await isCurrentVersion(version));

  return {
    freelancerName: resolved.freelancerName,
    brand: sharedBrand(version, resolved.freelancerName, `/q/${token}/logo`),
    clientName: resolved.clientName,
    clientCompany: resolved.clientCompany,
    title: version.title,
    summary: version.summary,
    timeline: version.timeline,
    terms: version.terms,
    versionNumber: version.versionNumber,
    status,
    expired: status === "expired",
    decidable: acceptsClientDecision(status) && !superseded,
    superseded,
    decisions: await listVersionDecisions(version.workspaceId, version.id),
    sentAt: version.sentAt,
    validUntil: version.validUntil,
    timezone: resolved.timezone,
    currency: version.currency,
    lines: items.map((item) => ({
      name: item.name,
      description: item.description,
      unit: item.unit,
      quantityThousandths: item.quantityThousandths,
      unitPriceMinor: item.unitPriceMinor,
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
  };
}

// ---------------------------------------------------------------------------
// The client side: deciding
// ---------------------------------------------------------------------------

/** Long enough for a real explanation, bounded because it is unauthenticated input. */
const MAX_MESSAGE = 2000;

export type DecisionRefusal = "not-found" | "not-decidable";

export type DecisionResult =
  | { ok: true; status: QuoteStatus }
  | { ok: false; reason: DecisionRefusal };

/**
 * The client's explanation of what they want changed. Required: a change request with no message
 * tells the freelancer nothing and cannot become a revision.
 */
export function parseChangeRequestInput(formData: FormData): Parsed<string> {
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
 * Records a client's decision on the version their token opens.
 *
 * Everything consequential is re-derived here, and none of it can be influenced by the caller:
 *
 *   - the share is resolved again from the token, so a link revoked a moment ago cannot act;
 *   - the version comes from the share, never from a submitted id, so a decision can only ever
 *     land on the exact version that was authorized;
 *   - whether a decision is allowed comes from the stored status and validity through
 *     `acceptsClientDecision`, so an expired or already-decided version refuses regardless of
 *     what the page was showing when the client pressed the button.
 *
 * `decision` is the caller's own constant — one Server Action per decision — rather than a form
 * field, so there is nothing to tamper with. The message is the only client-supplied value, and
 * it is stored as text that is never interpreted.
 *
 * The event and the version's new status are written in one transaction. Nothing else about the
 * version is touched: its lines, discount, charges, totals, and validity stay exactly as sent.
 */
export async function decideSharedQuote(
  token: string,
  decision: ClientDecision,
  message: string | null,
  now: Date = new Date(),
  unlock?: string,
): Promise<DecisionResult> {
  // The same gate the page uses: a link that is revoked, expired, or still locked cannot act,
  // whatever the client's browser was showing a moment ago.
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return { ok: false, reason: "not-found" };

  const resolved = gate.document;

  const { share, version, dealId, dealStatus, dealContractRequired } = resolved;

  // Two gates, composed rather than merged: the version says whether *it* still takes a decision,
  // and the deal says whether the opportunity is still running. A won or lost deal has its outcome
  // already, and PRODUCT.md §12 has nothing following either.
  if (!acceptsClientAction(dealStatus)) return { ok: false, reason: "not-decidable" };

  // Which decision this is, in the notification vocabulary. A constant per decision, like the
  // decision itself — nothing submitted picks it.
  const NOTIFICATION_KIND: Record<ClientDecision, NotificationKind> = {
    accepted: "quote_accepted",
    rejected: "quote_rejected",
    changes_requested: "quote_changes_requested",
  };
  const status = presentedStatus(version.status, version.validUntil, now);
  if (!acceptsClientDecision(status)) return { ok: false, reason: "not-decidable" };

  // PRODUCT.md §11: only the current version represents the active proposal. Once the freelancer
  // has answered a change request with a newer version, the old link still shows the client what
  // they were sent, but it can no longer commit anyone to it.
  if (!(await isCurrentVersion(version))) return { ok: false, reason: "not-decidable" };

  const decisionId = randomUUID();

  try {
    db.transaction((tx) => {
      tx.insert(quoteDecisions)
        .values({
          id: decisionId,
          workspaceId: share.workspaceId,
          quoteVersionId: version.id,
          quoteShareId: share.id,
          decision,
          message,
          createdAt: now,
        })
        .run();

      // The status is the only column a decision may write, and it is written only if the status
      // is still the one the check above was made against. Two clicks racing therefore produce
      // one decision: the loser changes nothing, event included.
      const updated = tx
        .update(quoteVersions)
        .set({ status: decision })
        .where(
          and(
            eq(quoteVersions.workspaceId, share.workspaceId),
            eq(quoteVersions.id, version.id),
            eq(quoteVersions.status, version.status),
          ),
        )
        .run();

      if (updated.changes !== 1) throw LOST_RACE;

      // Recorded in the same transaction as the decision, so it exists exactly when the decision
      // does: a refused or raced decision leaves no notification behind. The workspace comes from
      // the share that was already authorized, and the decision's own id is what stops a retry
      // from producing a second one.
      tx.insert(notifications)
        .values(
          notificationValues({
            workspaceId: share.workspaceId,
            kind: NOTIFICATION_KIND[decision],
            subject: resolved.clientName,
            dealId,
            sourceId: decisionId,
            createdAt: now,
          }),
        )
        .onConflictDoNothing()
        .run();

      // PRODUCT.md §21: a deal that requires no contract is won when its quote is accepted; one
      // that requires a contract waits for the contract flow, so acceptance leaves it open.
      //
      // Everything this reads is the workspace's own: the deal was reached through the join that
      // authorized the token, and its `contractRequired` was recorded by the freelancer when the
      // deal was created. The client supplies nothing that reaches this decision.
      //
      // Written in the same transaction as the decision, so a won deal and the acceptance that
      // won it cannot exist without each other. The status guard keeps it to deals that are still
      // open: a deal already closed is not reopened or re-won by a late acceptance.
      const dealStatus =
        decision === "accepted" ? dealStatusOnQuoteAcceptance(dealContractRequired) : null;

      if (dealStatus !== null) {
        tx.update(deals)
          // `closedAt` is written with the status, in the same transaction, so "when was this won"
          // is a fact the deal itself records rather than something reconstructed later.
          .set({ status: dealStatus, closedAt: now })
          .where(
            and(
              eq(deals.workspaceId, share.workspaceId),
              eq(deals.id, dealId),
              eq(deals.status, "open"),
            ),
          )
          .run();
      }
    });
  } catch (error) {
    if (error === LOST_RACE) return { ok: false, reason: "not-decidable" };
    throw error;
  }

  return { ok: true, status: decision };
}

/** Thrown to roll back a decision whose version was decided by someone else first. */
const LOST_RACE = new Error("quote version was decided concurrently");

/**
 * What a client has said about one version, oldest first.
 *
 * Workspace-scoped like every owned read. The client-facing view passes the workspace it got
 * from the share; the quote editor passes the one from `requireWorkspace()`.
 */
export async function listVersionDecisions(
  workspaceId: string,
  versionId: string,
): Promise<SharedQuoteDecision[]> {
  return db
    .select({
      decision: quoteDecisions.decision,
      message: quoteDecisions.message,
      createdAt: quoteDecisions.createdAt,
    })
    .from(quoteDecisions)
    .where(
      and(
        eq(quoteDecisions.workspaceId, workspaceId),
        eq(quoteDecisions.quoteVersionId, versionId),
      ),
    )
    .orderBy(asc(quoteDecisions.createdAt));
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
 * What a client-facing download needs, once the token has actually opened something.
 *
 * The same gate as the page — revoked, expired, or still locked all return null — so a PDF can
 * never be reachable where the document itself is not. It returns the *exact* version the share
 * names and the workspace it belongs to; nothing else, and no storage path.
 */
export async function openSharedQuoteForDownload(
  token: string,
  unlock: string | undefined,
  now: Date = new Date(),
): Promise<{ workspaceId: string; quoteVersionId: string; timezone: string } | null> {
  const gate = await authorizeShare(token, unlock, now);
  if (gate.status !== "open") return null;

  const { share, version, timezone } = gate.document;
  return { workspaceId: share.workspaceId, quoteVersionId: version.id, timezone };
}
