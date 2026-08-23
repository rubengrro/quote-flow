import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, isNull } from "drizzle-orm";

import { readSignedDocument } from "../contract-documents";
import {
  INITIAL_CONTRACT_STATUS,
  acceptsContractRevision,
  acceptsSignature,
  canStartContract,
  isEditableContractStatus,
} from "../contract-status";
import { db, isUniqueViolation } from "../db";
import {
  contractDocumentSubmissions,
  contractVersions,
  contracts,
  deals,
  quoteVersions,
  type Contract,
  type ContractDocumentSubmission,
  type ContractVersion,
  type QuoteVersion,
} from "../db/schema";
import { dealStatusOnContractSigned } from "../deal-status";
import { readField, type Parsed } from "../form-state";
import type { QuoteTotals } from "../quote-totals";
import { getBranding } from "./branding";
import { getContractTemplate } from "./contract-templates";
import { getDeal } from "./deals";
import { getQuoteForDeal, loadVersionContent } from "./quotes";

const MAX_TITLE = 160;
/** Long enough for a real agreement, bounded because it is stored and re-rendered. */
const MAX_BODY = 40_000;

export type ContractDraftInput = {
  title: string;
  body: string;
};

/**
 * The accepted quote a contract formalizes, as the contract view shows it.
 *
 * Read through `contractVersions.quoteVersionId` rather than copied into the contract: the quote
 * version is already immutable, so a copy would be a second definition of numbers that cannot
 * change. Nothing here is ever written back — the accepted quote is history.
 */
export type ContractQuoteReference = {
  versionNumber: number;
  title: string;
  currency: QuoteVersion["currency"];
  sentAt: Date | null;
  totals: QuoteTotals;
};

export type ContractDetail = {
  contract: Contract;
  version: ContractVersion;
  quote: ContractQuoteReference;
};

export type ContractRefusal =
  | "unknown-deal"
  | "unknown-contract"
  | "unknown-version"
  | "already-exists"
  | "contract-not-required"
  | "quote-not-accepted"
  | "deal-not-open"
  | "not-editable"
  | "nothing-to-send"
  | "not-revisable"
  | "not-current"
  | "already-revised"
  | "unknown-submission"
  | "not-confirmable"
  | "unknown-template"
  | "not-initializable";

export type ContractMutation = { ok: true } | { ok: false; reason: ContractRefusal };

// ---------------------------------------------------------------------------
// Parsing untrusted input
// ---------------------------------------------------------------------------

/**
 * Validates a draft submission. Only the two fields the freelancer writes are read: which
 * contract version they belong to is resolved from the deal by the caller, never submitted, and
 * the accepted quote the contract formalizes is not editable at all.
 *
 * An empty body is allowed — a draft is work in progress, and nothing has been sent from it.
 */
export function parseContractDraftInput(formData: FormData): Parsed<ContractDraftInput> {
  const title = readField(formData, "title");
  const body = readField(formData, "body");

  const fieldErrors: Record<string, string> = {};

  if (!title) fieldErrors.title = "Title is required.";
  else if (title.length > MAX_TITLE) {
    fieldErrors.title = `Title must be ${MAX_TITLE} characters or fewer.`;
  }

  if (body.length > MAX_BODY) {
    fieldErrors.body = `The agreement must be ${MAX_BODY} characters or fewer.`;
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return { ok: true, value: { title, body } };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * The deal's contract, or null for a deal in another workspace, one that does not exist, or one
 * that has no contract yet.
 *
 * A contract always has at least version 1 — `createContractForDeal` writes both in one
 * transaction — so a contract row without a version is a corrupt database, not a state to render.
 */
export async function getContractForDeal(
  workspaceId: string,
  dealId: string,
): Promise<ContractDetail | null> {
  const contract = (
    await db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.dealId, dealId)))
      .limit(1)
  ).at(0);

  if (!contract) return null;

  const version = await getCurrentContractVersion(workspaceId, contract.id);
  if (!version) return null;

  const quote = await readQuoteReference(workspaceId, version.quoteVersionId);
  if (!quote) return null;

  return { contract, version, quote };
}

/**
 * One named version of a deal's contract, for reading history. Returns null for a version number
 * that does not exist — a superseded version is still readable, never editable.
 */
export async function getContractVersionForDeal(
  workspaceId: string,
  dealId: string,
  versionNumber: number,
): Promise<ContractDetail | null> {
  const contract = (
    await db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.dealId, dealId)))
      .limit(1)
  ).at(0);

  if (!contract) return null;

  const version = (
    await db
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.workspaceId, workspaceId),
          eq(contractVersions.contractId, contract.id),
          eq(contractVersions.versionNumber, versionNumber),
        ),
      )
      .limit(1)
  ).at(0);

  if (!version) return null;

  const quote = await readQuoteReference(workspaceId, version.quoteVersionId);
  if (!quote) return null;

  return { contract, version, quote };
}

/** The version history of one contract, newest first. `current` marks the highest-numbered one. */
export type ContractVersionSummary = Pick<
  ContractVersion,
  "versionNumber" | "status" | "sentAt"
> & { current: boolean };

/**
 * Every version of a contract, newest first.
 *
 * `current` is decided here, from the same ordering `getCurrentContractVersion` uses, so no view
 * has to work out which version is live and no column has to record it.
 */
export async function listContractVersions(
  workspaceId: string,
  contractId: string,
): Promise<ContractVersionSummary[]> {
  const rows = await db
    .select({
      versionNumber: contractVersions.versionNumber,
      status: contractVersions.status,
      sentAt: contractVersions.sentAt,
    })
    .from(contractVersions)
    .where(
      and(
        eq(contractVersions.workspaceId, workspaceId),
        eq(contractVersions.contractId, contractId),
      ),
    )
    .orderBy(desc(contractVersions.versionNumber));

  return rows.map((row, index) => ({ ...row, current: index === 0 }));
}

/**
 * Whether a version is still the contract's current document.
 *
 * Derived from the same highest-number rule as everything else, so the client-facing boundary can
 * ask the question without a second notion of "current" existing anywhere. Only one version can
 * exist today; the rule is enforced now so that revisions cannot later make an old link signable.
 */
export async function isCurrentContractVersion(version: ContractVersion): Promise<boolean> {
  const current = await getCurrentContractVersion(version.workspaceId, version.contractId);
  return current?.id === version.id;
}

/**
 * The current version of a contract is the highest-numbered one, derived from the history for the
 * same reason a quote's is: nothing else records which version is current, so nothing can
 * disagree with it once revisions exist.
 */
async function getCurrentContractVersion(
  workspaceId: string,
  contractId: string,
): Promise<ContractVersion | undefined> {
  return (
    await db
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.workspaceId, workspaceId),
          eq(contractVersions.contractId, contractId),
        ),
      )
      .orderBy(desc(contractVersions.versionNumber))
      .limit(1)
  ).at(0);
}

/**
 * The accepted quote version behind a contract, scoped to the workspace like every owned read.
 *
 * Its totals come from `loadVersionContent`, which reads a sent version's stored snapshot — the
 * same numbers the client accepted, from the one implementation of that arithmetic.
 */
async function readQuoteReference(
  workspaceId: string,
  quoteVersionId: string,
): Promise<ContractQuoteReference | null> {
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
    sentAt: version.sentAt,
    totals,
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** A contract is created together with the draft version 1 that its editor works on. */
export const FIRST_CONTRACT_VERSION_NUMBER = 1;

/**
 * Starts the deal's one contract process and its first version in a single transaction, so a
 * contract can never exist without the version that holds its content.
 *
 * Every fact the decision rests on is re-read here, scoped to the workspace, and none of it can
 * be submitted:
 *
 *   - the deal, which carries `contractRequired` and its own status;
 *   - the deal's current quote version, which must be the one the client accepted.
 *
 * `canStartContract` in lib/contract-status.ts is the rule itself, so a route cannot check two of
 * the three conditions. The refusals are separated only to tell the freelancer which one applies;
 * a deal in another workspace is `unknown-deal` and says nothing more.
 *
 * The new version references the accepted quote version rather than copying it. That reference is
 * what PRODUCT.md §11's "a contract follows an accepted quote" means for the document, and it is
 * one-way: nothing here writes to the quote, its version, or its decision history.
 */
export async function createContractForDeal(
  workspaceId: string,
  dealId: string,
): Promise<
  | { ok: true; contract: Contract; version: ContractVersion }
  | { ok: false; reason: ContractRefusal }
> {
  const deal = await getDeal(workspaceId, dealId);
  if (!deal) return { ok: false, reason: "unknown-deal" };

  // The deal's quote process, read from the database. Null means this deal has no quote at all,
  // which is as far from an accepted one as a rejected quote is.
  const quote = await getQuoteForDeal(workspaceId, dealId);
  const currentQuoteStatus = quote?.version.status ?? null;

  if (
    !canStartContract({
      contractRequired: deal.contractRequired,
      status: deal.status,
      currentQuoteStatus,
    })
  ) {
    // Which condition failed, for the freelancer's benefit only. The rule above is what decides.
    if (!deal.contractRequired) return { ok: false, reason: "contract-not-required" };
    if (deal.status !== "open") return { ok: false, reason: "deal-not-open" };
    return { ok: false, reason: "quote-not-accepted" };
  }

  // Narrowing for TypeScript: an accepted status can only have come from a quote that exists.
  if (!quote) return { ok: false, reason: "quote-not-accepted" };

  const now = new Date();

  const contract: Contract = {
    id: randomUUID(),
    workspaceId,
    dealId: deal.id,
    createdAt: now,
  };

  const version: ContractVersion = {
    id: randomUUID(),
    workspaceId,
    contractId: contract.id,
    versionNumber: FIRST_CONTRACT_VERSION_NUMBER,
    // The exact version the client accepted, as resolved above — never an id from a request.
    quoteVersionId: quote.version.id,
    // Seeded from what the client already agreed to, so the document is never untitled, then
    // owned by this version: editing it does not touch the quote it was seeded from.
    title: quote.version.title,
    body: "",
    status: INITIAL_CONTRACT_STATUS,
    createdAt: now,
    // Written only when the version is sent, and never again. A draft renders from the
    // workspace's current branding until then.
    sentAt: null,
    brandName: null,
    brandLogoKey: null,
    brandPrimaryColor: null,
    brandAccentColor: null,
    brandTypography: null,
  };

  try {
    db.transaction((tx) => {
      tx.insert(contracts).values(contract).run();
      tx.insert(contractVersions).values(version).run();
    });
  } catch (error) {
    // The unique index on deal_id is what actually enforces one contract process per deal, so a
    // double-submit lands here rather than creating a second one.
    if (isUniqueViolation(error)) return { ok: false, reason: "already-exists" };
    throw error;
  }

  return { ok: true, contract, version };
}

/**
 * Resolves an untrusted version id to a version this workspace owns and may still write to.
 *
 * Every mutation goes through here, which is what makes "a sent version is immutable" one rule
 * rather than a habit: `isEditableContractStatus` decides, and a version that has left the
 * freelancer's hands fails it. Sending resolves through it too, which is why a version can only
 * be sent once.
 */
async function findEditableVersion(
  workspaceId: string,
  versionId: string,
): Promise<{ ok: true; version: ContractVersion } | { ok: false; reason: ContractRefusal }> {
  const version = (
    await db
      .select()
      .from(contractVersions)
      .where(
        and(eq(contractVersions.workspaceId, workspaceId), eq(contractVersions.id, versionId)),
      )
      .limit(1)
  ).at(0);

  if (!version) return { ok: false, reason: "unknown-version" };
  if (!isEditableContractStatus(version.status)) return { ok: false, reason: "not-editable" };

  return { ok: true, version };
}

/**
 * Sends a draft contract version to the client.
 *
 * Sending is the moment the version stops being editable: `findEditableVersion` refuses anything
 * that is not a draft, so a version can be sent exactly once and every later write — including
 * another send — fails the same guard. What was sent is therefore what the row already holds;
 * `sentAt` records when, and nothing else needs snapshotting because nothing else can change.
 *
 * Client access is deliberately not created here: a share is a separate, revocable credential
 * (`lib/data/contract-shares.ts`), and sending must not be the only moment one can exist.
 */
export async function sendContractVersion(
  workspaceId: string,
  versionId: string,
  now: Date = new Date(),
): Promise<{ ok: true; version: ContractVersion } | { ok: false; reason: ContractRefusal }> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  // An empty agreement says nothing; sending it would freeze a blank document forever.
  if (!guard.version.body) return { ok: false, reason: "nothing-to-send" };

  // Snapshotted at the same moment the version stops being editable, so a later branding change
  // cannot alter the document a client was given.
  const branding = await getBranding(workspaceId);

  const sent: ContractVersion = {
    ...guard.version,
    status: "sent",
    sentAt: now,
    brandName: branding.name,
    brandLogoKey: branding.logoKey,
    brandPrimaryColor: branding.primaryColor,
    brandAccentColor: branding.accentColor,
    brandTypography: branding.typography,
  };

  await db
    .update(contractVersions)
    .set({
      status: sent.status,
      sentAt: sent.sentAt,
      brandName: sent.brandName,
      brandLogoKey: sent.brandLogoKey,
      brandPrimaryColor: sent.brandPrimaryColor,
      brandAccentColor: sent.brandAccentColor,
      brandTypography: sent.brandTypography,
    })
    .where(
      and(eq(contractVersions.workspaceId, workspaceId), eq(contractVersions.id, versionId)),
    );

  return { ok: true, version: sent };
}

/**
 * Answers a client's change request with a new draft version of the same contract.
 *
 * This is the only way a sent contract "changes", and it changes nothing: the previous version
 * keeps its status, its sent timestamp, its share links, and every change request recorded
 * against it. What is copied is what the freelancer is about to edit — the client-facing title,
 * the body, and the accepted quote version the whole contract process formalizes, which stays the
 * same across every revision because the deal's accepted quote does.
 *
 * Deliberately not copied: `sentAt`, share credentials, signatures, change-request history, and
 * the previous status. A draft has been shown to nobody, so none of those describe it.
 *
 * Refusals, all derived from stored state rather than the request:
 *
 *   - `unknown-version` — not this workspace's version;
 *   - `not-current`     — an older version; a revision continues the history, never forks it;
 *   - `not-revisable`   — `acceptsContractRevision` says no. A signed version is terminal here:
 *                         ordinary revision cannot supersede an agreement already made;
 *   - `already-revised` — the next number was taken between the check and the insert.
 */
export async function createContractRevision(
  workspaceId: string,
  versionId: string,
  now: Date = new Date(),
): Promise<{ ok: true; version: ContractVersion } | { ok: false; reason: ContractRefusal }> {
  const source = (
    await db
      .select()
      .from(contractVersions)
      .where(
        and(eq(contractVersions.workspaceId, workspaceId), eq(contractVersions.id, versionId)),
      )
      .limit(1)
  ).at(0);

  if (!source) return { ok: false, reason: "unknown-version" };

  const current = await getCurrentContractVersion(workspaceId, source.contractId);
  if (!current || current.id !== source.id) return { ok: false, reason: "not-current" };

  if (!acceptsContractRevision(source.status)) return { ok: false, reason: "not-revisable" };

  const revision: ContractVersion = {
    id: randomUUID(),
    workspaceId,
    contractId: source.contractId,
    versionNumber: source.versionNumber + 1,
    // The same accepted quote, because the contract process formalizes one agreed proposal.
    quoteVersionId: source.quoteVersionId,
    title: source.title,
    body: source.body,
    status: INITIAL_CONTRACT_STATUS,
    createdAt: now,
    sentAt: null,
    // A revision is a new draft: it takes today's branding when *it* is sent.
    brandName: null,
    brandLogoKey: null,
    brandPrimaryColor: null,
    brandAccentColor: null,
    brandTypography: null,
  };

  try {
    await db.insert(contractVersions).values(revision);
  } catch (error) {
    // The unique index on (contract_id, version_number) is what actually stops two revisions of
    // the same version, so a double-submit lands here rather than forking the history.
    if (isUniqueViolation(error)) return { ok: false, reason: "already-revised" };
    throw error;
  }

  return { ok: true, version: revision };
}

/**
 * Whether a draft contract version is still empty enough for a template to initialize it.
 *
 * "Empty enough" means the agreement itself is unwritten: the body is blank. The title is excluded
 * for the same reason a quote's is — every contract version is created with one, seeded from the
 * accepted quote, so requiring it to be blank would make a template applicable never.
 *
 * The draft's own state answers the question, so no record of "a template was applied" exists
 * anywhere and none may be added. This is the rule quote templates already use, restated for a
 * contract's own content rather than shared through an abstraction over both.
 */
function isInitializableContract(version: ContractVersion): boolean {
  return version.body === "";
}

/**
 * Prepares a draft contract from a template, by copying the template's text into it.
 *
 * A template is a starting point, never a parent: the title and body land here as a copy the
 * version owns from that moment, and the contract records nothing about where they came from.
 * Editing or deleting the template afterwards cannot reach this contract.
 *
 * What is copied: the client-facing title and the body. That is all a contract template holds.
 *
 * What is *not* touched, and cannot be: `quoteVersionId`. The accepted quote a contract formalizes
 * was fixed when the contract process was created, and a template carries no deal, client,
 * currency, or amount with which to speak for it. The same goes for the version's status, its
 * number, and its sent timestamp.
 *
 * Applying is initialization, not insertion: `isInitializableContract` refuses a draft whose body
 * has already been written, so a second application cannot silently replace an agreement the
 * freelancer drafted.
 *
 * Both ids are untrusted. The version is resolved through `findEditableVersion`, so a sent or
 * signed version refuses exactly as it does for an ordinary edit, and the template is re-read
 * inside the workspace.
 */
export async function applyContractTemplate(
  workspaceId: string,
  versionId: string,
  templateId: string,
): Promise<ContractMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  if (!isInitializableContract(guard.version)) {
    return { ok: false, reason: "not-initializable" };
  }

  const template = await getContractTemplate(workspaceId, templateId);
  if (!template) return { ok: false, reason: "unknown-template" };

  await db
    .update(contractVersions)
    .set({ title: template.title, body: template.body })
    .where(
      and(eq(contractVersions.workspaceId, workspaceId), eq(contractVersions.id, versionId)),
    );

  return { ok: true };
}

/**
 * Edits a draft contract version in place.
 *
 * The version id is untrusted, so `findEditableVersion` re-reads it scoped to the workspace and
 * refuses anything but a draft. That guard is what makes a sent version immutable, as it already
 * does for a quote version: a change to a sent contract creates the next version rather than
 * loosening this.
 *
 * `quoteVersionId`, `versionNumber`, and `status` are not writable here: what a contract
 * formalizes and where it sits in its own history are not editorial content.
 */
export async function updateContractDraft(
  workspaceId: string,
  versionId: string,
  input: ContractDraftInput,
): Promise<ContractMutation> {
  const guard = await findEditableVersion(workspaceId, versionId);
  if (!guard.ok) return guard;

  await db
    .update(contractVersions)
    .set({ title: input.title, body: input.body })
    .where(
      and(eq(contractVersions.workspaceId, workspaceId), eq(contractVersions.id, versionId)),
    );

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Manually returned documents: reviewing and confirming
// ---------------------------------------------------------------------------

/** A returned document as the freelancer reviews it. The storage key stays out of views. */
export type ContractSubmissionSummary = Pick<
  ContractDocumentSubmission,
  "id" | "fileName" | "contentType" | "byteSize" | "submittedAt" | "confirmedAt"
>;

/**
 * What the client has returned on one version, oldest first. Workspace-scoped like every owned
 * read, so one freelancer's returned documents are never listed for another.
 */
export async function listContractSubmissions(
  workspaceId: string,
  versionId: string,
): Promise<ContractSubmissionSummary[]> {
  return db
    .select({
      id: contractDocumentSubmissions.id,
      fileName: contractDocumentSubmissions.fileName,
      contentType: contractDocumentSubmissions.contentType,
      byteSize: contractDocumentSubmissions.byteSize,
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
}

/**
 * The stored file behind one submission, for the freelancer who owns it.
 *
 * The submission id arrives in a URL, so it is re-read scoped to the workspace before the storage
 * key is used — the key itself is never a request parameter, and a submission belonging to another
 * workspace is simply not found. Returns the bytes and the type they were accepted as, so the
 * route serving them never has to take the client's word for either.
 */
export async function readSubmissionFile(
  workspaceId: string,
  submissionId: string,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string; fileName: string } | null> {
  const submission = (
    await db
      .select()
      .from(contractDocumentSubmissions)
      .where(
        and(
          eq(contractDocumentSubmissions.workspaceId, workspaceId),
          eq(contractDocumentSubmissions.id, submissionId),
        ),
      )
      .limit(1)
  ).at(0);

  if (!submission) return null;

  const bytes = await readSignedDocument(submission.storageKey);
  if (!bytes) return null;

  return { bytes, contentType: submission.contentType, fileName: submission.fileName };
}

/**
 * The freelancer's confirmation that a returned document really is the signed contract.
 *
 * This is the act PRODUCT.md §11 requires: uploading returns a document, and only confirming it
 * completes the manual path. Everything the decision rests on is re-read here, scoped to the
 * workspace, from the submitted id onwards — the submission, its version, its contract, and the
 * deal behind it. A submission in another workspace is `unknown-submission` and says nothing more.
 *
 * Confirming the same submission twice is success without a second write: the freelancer asked for
 * this document to be accepted, and it is. Confirming a *different* submission afterwards refuses,
 * because the version is no longer awaiting one — one contract is completed once.
 *
 * The confirmation, the version's `signed` status, and the deal's `won` status are written in one
 * transaction, guarded on the status just read, so a version signed in the product a moment ago
 * fails closed rather than being completed twice. The version's title, body, and accepted quote
 * are untouched.
 */
export async function confirmContractSubmission(
  workspaceId: string,
  submissionId: string,
  now: Date = new Date(),
): Promise<
  { ok: true; submission: ContractDocumentSubmission } | { ok: false; reason: ContractRefusal }
> {
  const submission = (
    await db
      .select()
      .from(contractDocumentSubmissions)
      .where(
        and(
          eq(contractDocumentSubmissions.workspaceId, workspaceId),
          eq(contractDocumentSubmissions.id, submissionId),
        ),
      )
      .limit(1)
  ).at(0);

  if (!submission) return { ok: false, reason: "unknown-submission" };
  if (submission.confirmedAt) return { ok: true, submission };

  const version = (
    await db
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.workspaceId, workspaceId),
          eq(contractVersions.id, submission.contractVersionId),
        ),
      )
      .limit(1)
  ).at(0);

  if (!version) return { ok: false, reason: "unknown-version" };
  if (!acceptsSignature(version.status)) return { ok: false, reason: "not-confirmable" };
  if (!(await isCurrentContractVersion(version))) return { ok: false, reason: "not-current" };

  const contract = (
    await db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, version.contractId)))
      .limit(1)
  ).at(0);

  if (!contract) return { ok: false, reason: "unknown-contract" };

  const confirmed: ContractDocumentSubmission = { ...submission, confirmedAt: now };

  try {
    db.transaction((tx) => {
      const accepted = tx
        .update(contractDocumentSubmissions)
        .set({ confirmedAt: now })
        .where(
          and(
            eq(contractDocumentSubmissions.workspaceId, workspaceId),
            eq(contractDocumentSubmissions.id, submission.id),
            isNull(contractDocumentSubmissions.confirmedAt),
          ),
        )
        .run();

      if (accepted.changes !== 1) throw LOST_CONFIRMATION_RACE;

      // The status is the only column confirmation writes to the version, and only if it is still
      // the one checked above: a version signed in the product meanwhile fails closed.
      const completed = tx
        .update(contractVersions)
        .set({ status: "signed" })
        .where(
          and(
            eq(contractVersions.workspaceId, workspaceId),
            eq(contractVersions.id, version.id),
            eq(contractVersions.status, version.status),
          ),
        )
        .run();

      if (completed.changes !== 1) throw LOST_CONFIRMATION_RACE;

      // The deal is won by the freelancer's confirmation, exactly as it is by an in-product
      // signature. Guarded on `open`, so a closed deal is neither reopened nor re-won.
      tx.update(deals)
        // The freelancer's confirmation is what closes a manually signed deal, so that is the
        // moment recorded.
        .set({ status: dealStatusOnContractSigned(), closedAt: now })
        .where(
          and(
            eq(deals.workspaceId, workspaceId),
            eq(deals.id, contract.dealId),
            eq(deals.status, "open"),
          ),
        )
        .run();
    });
  } catch (error) {
    if (error === LOST_CONFIRMATION_RACE) return { ok: false, reason: "not-confirmable" };
    throw error;
  }

  return { ok: true, submission: confirmed };
}

/** Thrown to roll back a confirmation whose submission or version changed first. */
const LOST_CONFIRMATION_RACE = new Error("contract was completed before this confirmation");
