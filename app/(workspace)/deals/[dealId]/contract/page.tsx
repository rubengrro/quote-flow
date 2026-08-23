import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { CopyField } from "@/components/copy-field";
import { DANGER_BUTTON } from "@/components/form";
import { CONTRACT_STATUSES, isEditableContractStatus } from "@/lib/contract-status";
import { listContractTemplates } from "@/lib/data/contract-templates";
import {
  getContractSignature,
  listContractChangeRequests,
  listContractShares,
  type ContractShareSummary,
  type SharedContractChangeRequest,
} from "@/lib/data/contract-shares";
import {
  getContractForDeal,
  getContractVersionForDeal,
  listContractSubmissions,
  listContractVersions,
  type ContractSubmissionSummary,
  type ContractVersionSummary,
} from "@/lib/data/contracts";
import { getDeal } from "@/lib/data/deals";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatMoney } from "@/lib/money";
import type { ContractSignature } from "@/lib/db/schema";
import { formatDate, formatDateTime } from "@/lib/timezone";

import { revokeContractShareAction } from "./actions";
import {
  ApplyContractTemplateForm,
  ConfirmSignedDocumentForm,
  CreateContractShareForm,
  RegenerateContractShareKeyForm,
  ContractDraftForm,
  CreateContractRevisionForm,
  SendContractForm,
} from "./contract-forms";

const CARD = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";

/** `?v=2` opens a superseded version read-only; anything unparseable is simply not a version. */
function requestedVersionNumber(value: string | string[] | undefined): number | null {
  if (typeof value !== "string" || !/^\d{1,6}$/.test(value)) return null;
  return Number(value);
}

/** The origin the client's link will be opened from, for display only. */
async function requestOrigin(): Promise<string> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const protocol = requestHeaders.get("x-forwarded-proto") ?? "http";
  return host ? `${protocol}://${host}` : "";
}

export default async function ContractPage(props: PageProps<"/deals/[dealId]/contract">) {
  const { dealId } = await props.params;
  const workspace = await requireWorkspace();

  // A deal in another workspace is not found, not forbidden.
  const deal = await getDeal(workspace.id, dealId);
  if (!deal) notFound();

  // `?v=2` opens a superseded version read-only; anything unparseable is simply not a version.
  const requested = requestedVersionNumber((await props.searchParams).v);

  // The deal exists but has no contract yet; it is started from the deal page, where the
  // eligibility rule decides whether that is even offered.
  const contract =
    requested === null
      ? await getContractForDeal(workspace.id, dealId)
      : await getContractVersionForDeal(workspace.id, dealId, requested);

  if (!contract) {
    if (requested !== null) notFound();
    redirect(`/deals/${dealId}`);
  }

  const { version, quote } = contract;

  const versions = await listContractVersions(workspace.id, contract.contract.id);
  const isCurrent = versions.some(
    (entry) => entry.current && entry.versionNumber === version.versionNumber,
  );

  // Only the current draft is editable. A superseded draft cannot exist — a revision is created
  // as the newest version — but the check is on both facts rather than assuming that.
  const editable = isCurrent && isEditableContractStatus(version.status);

  // A sent version is history: it is read here, and only its client links and the client's own
  // requests can still change.
  const [shares, signature, changeRequests, submissions] = isEditableContractStatus(version.status)
    ? [[], null, [], []]
    : await Promise.all([
        listContractShares(workspace.id, version.id),
        getContractSignature(workspace.id, version.id),
        listContractChangeRequests(workspace.id, version.id),
        listContractSubmissions(workspace.id, version.id),
      ]);
  const origin = isEditableContractStatus(version.status) ? "" : await requestOrigin();

  // A template initializes a draft, so it is only offered while the agreement is still unwritten.
  const templateOptions =
    editable && version.body === ""
      ? (await listContractTemplates(workspace.id)).map((template) => ({
          id: template.id,
          label: `${template.name} — ${template.title}`,
        }))
      : [];

  // A revision answers a change request, and only from the current version.
  const revisable = isCurrent && version.status === "changes_requested";

  return (
    <>
      <Link href={`/deals/${dealId}`} className="text-sm text-zinc-500 hover:text-zinc-900">
        ← {deal.title}
      </Link>

      <div className="mt-4 mb-6 flex items-start justify-between gap-6">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            {version.title}
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            Contract version {version.versionNumber} · {deal.clientName}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
          {CONTRACT_STATUSES[version.status].label}
        </span>
      </div>

      {versions.length > 1 ? (
        <VersionNav dealId={dealId} versions={versions} shown={version.versionNumber} />
      ) : null}

      <p className="mb-6">
        <a
          href={`/deals/${dealId}/contract/pdf?v=${version.versionNumber}`}
          className="inline-flex items-center rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Download PDF of version {version.versionNumber}
        </a>
      </p>

      <section className={`${CARD} mb-6 p-4`}>
        <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Formalizes</h2>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-medium text-zinc-900 dark:text-zinc-100">
            Quote version {quote.versionNumber} — {quote.title}
          </span>
          <span className="text-zinc-500">
            accepted{quote.sentAt ? `, sent ${formatDate(quote.sentAt, workspace.timezone)}` : ""}
          </span>
          <span className="ml-auto font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {formatMoney(quote.totals.totalMinor, quote.currency)}
          </span>
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          This contract stays attached to that exact version. Editing the contract never changes
          what the client accepted.
        </p>
        <Link
          href={`/deals/${dealId}/quote?v=${quote.versionNumber}`}
          className="mt-3 inline-block text-xs font-medium text-zinc-700 underline dark:text-zinc-300"
        >
          View the accepted quote
        </Link>
      </section>

      {editable ? (
        <>
          {version.body === "" ? (
            <div className="mb-4">
              <ApplyContractTemplateForm dealId={dealId} templates={templateOptions} />
            </div>
          ) : null}

          <section className={`${CARD} p-4`}>
            <h2 className="mb-4 text-sm font-medium text-zinc-900 dark:text-zinc-100">Draft</h2>
            <ContractDraftForm dealId={dealId} title={version.title} body={version.body} />
          </section>
        </>
      ) : (
        <section className={`${CARD} p-4`}>
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Agreement</h2>
          <p className="mt-3 text-sm whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
            {version.body}
          </p>
        </section>
      )}

      {signature ? (
        <div className="mt-6">
          <SignatureSection signature={signature} timezone={workspace.timezone} />
        </div>
      ) : null}

      {submissions.length > 0 ? (
        <div className="mt-6">
          <ReturnedDocuments
            dealId={dealId}
            submissions={submissions}
            timezone={workspace.timezone}
            // A contract completes once. Once this version is signed — in the product or by an
            // earlier confirmation — nothing further is offered for review.
            confirmable={isCurrent && version.status !== "signed"}
          />
        </div>
      ) : null}

      {changeRequests.length > 0 ? (
        <div className="mt-6">
          <ClientRequests
            requests={changeRequests}
            timezone={workspace.timezone}
            revision={
              revisable ? (
                <CreateContractRevisionForm
                  dealId={dealId}
                  nextVersionNumber={version.versionNumber + 1}
                />
              ) : null
            }
          />
        </div>
      ) : null}

      <div className="mt-6">
        {editable ? (
          <SendContractForm dealId={dealId} />
        ) : (
          <ClientAccessSection
            dealId={dealId}
            origin={origin}
            shares={shares}
            sentAt={version.sentAt}
            canCreateLink={isCurrent}
            timezone={workspace.timezone}
          />
        )}
      </div>

    </>
  );
}

/**
 * What the freelancer can still do to a sent version: hand out a link, or take one back.
 *
 * Revoking is an access decision and says nothing about the contract's own state — a revoked
 * link leaves the version sent, exactly as it was.
 */
function ClientAccessSection({
  dealId,
  origin,
  shares,
  sentAt,
  canCreateLink,
  timezone,
}: {
  dealId: string;
  origin: string;
  shares: ContractShareSummary[];
  sentAt: Date | null;
  /** Every date here is read back in the workspace's own timezone, as it was written. */
  timezone: string;
  /** New links are opened on the current version only — `createContractShareAction` resolves
   * that one, so offering the button while reading history would share the wrong version. */
  canCreateLink: boolean;
}) {
  const active = shares.filter((share) => share.revokedAt === null);

  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Client access</h2>

      <p className="mt-2 text-sm text-zinc-500">
        {sentAt ? `Sent ${formatDate(sentAt, timezone)}. ` : ""}
        This version is now history and cannot be edited.
      </p>

      {active.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500">
          No active link — the client cannot open this contract.
          {canCreateLink ? " Create one below and send it to them." : ""}
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {active.map((share) => (
            <li
              key={share.id}
              className="space-y-2 rounded-md border border-zinc-200 px-3 py-2 dark:border-zinc-800"
            >
              <CopyField value={`${origin}/c/${share.token}`} label="Client link" />

              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {share.protected ? (
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                    Key required
                  </span>
                ) : (
                  <span className="text-xs text-zinc-500">Anyone with the link can open it</span>
                )}
                {share.expiresAt ? (
                  <span className="text-xs text-zinc-500">
                    Link expires {formatDate(share.expiresAt, timezone)}
                  </span>
                ) : null}
                {share.protected ? <RegenerateContractShareKeyForm shareId={share.id} /> : null}
                <form action={revokeContractShareAction} className="ml-auto">
                  <input type="hidden" name="shareId" value={share.id} />
                  <button type="submit" className={DANGER_BUTTON}>
                    Revoke link
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}

      {canCreateLink ? (
        <CreateContractShareForm dealId={dealId} />
      ) : (
        <p className="mt-3 text-xs text-zinc-500">
          New links open the current version, so they are created from there.
        </p>
      )}
    </section>
  );
}

/**
 * The signing event, as the freelancer's own record of it.
 *
 * It states what was recorded and no more: QuoteFlow verified none of it, and PRODUCT.md §16
 * forbids presenting this as a certified or legally equivalent signature.
 */
function SignatureSection({
  signature,
  timezone,
}: {
  signature: ContractSignature;
  timezone: string;
}) {
  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Signature</h2>
      <dl className="mt-3 space-y-1 text-sm">
        <div className="flex gap-2">
          <dt className="text-zinc-500">Signed by</dt>
          <dd className="text-zinc-900 dark:text-zinc-100">
            {signature.signerName} · {signature.signerEmail}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-zinc-500">Signature</dt>
          <dd className="text-zinc-900 dark:text-zinc-100">{signature.signature}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-zinc-500">Signed</dt>
          <dd className="text-zinc-900 dark:text-zinc-100">
            {formatDateTime(signature.signedAt, timezone)}
          </dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-zinc-500">
        Confirmed: “{signature.confirmationStatement}” These details were provided by the signer
        and are not verified by QuoteFlow.
      </p>
    </section>
  );
}

/** Every version of this contract, so history stays reachable without leaving the page. */
function VersionNav({
  dealId,
  versions,
  shown,
}: {
  dealId: string;
  versions: ContractVersionSummary[];
  shown: number;
}) {
  return (
    <nav className="mb-6 flex flex-wrap items-center gap-2">
      {versions.map((entry) => (
        <Link
          key={entry.versionNumber}
          href={
            entry.current
              ? `/deals/${dealId}/contract`
              : `/deals/${dealId}/contract?v=${entry.versionNumber}`
          }
          className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
            entry.versionNumber === shown
              ? "border-zinc-900 text-zinc-900 dark:border-zinc-100 dark:text-zinc-100"
              : "border-zinc-300 text-zinc-500 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
          }`}
        >
          v{entry.versionNumber} · {CONTRACT_STATUSES[entry.status].label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * What the client asked for on this version, in order.
 *
 * The answer to a request is a new version, never an edit to this one, which is why the only
 * action offered here creates one.
 */
function ClientRequests({
  requests,
  revision,
  timezone,
}: {
  requests: SharedContractChangeRequest[];
  revision: React.ReactNode;
  timezone: string;
}) {
  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
        Client change requests
      </h2>

      <ul className="mt-3 space-y-3">
        {requests.map((request, index) => (
          <li key={index} className="text-sm">
            <span className="text-zinc-500">{formatDateTime(request.createdAt, timezone)}</span>
            <p className="mt-1 rounded-md bg-zinc-50 px-3 py-2 whitespace-pre-wrap text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {request.message}
            </p>
          </li>
        ))}
      </ul>

      {revision}
    </section>
  );
}


/**
 * Signed copies the client returned, for the freelancer to look at and decide on.
 *
 * The file is reached through a workspace-scoped route, never a path built here, and nothing on
 * this page interprets it: it is a download to be opened in whatever the freelancer trusts.
 */
function ReturnedDocuments({
  dealId,
  submissions,
  confirmable,
  timezone,
}: {
  dealId: string;
  submissions: ContractSubmissionSummary[];
  confirmable: boolean;
  timezone: string;
}) {
  return (
    <section className={`${CARD} p-4`}>
      <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
        Signed copies returned
      </h2>

      <ul className="mt-3 space-y-3">
        {submissions.map((submission) => (
          <li key={submission.id} className="rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <a
                href={`/deals/${dealId}/contract/document/${submission.id}`}
                className="font-medium text-zinc-900 underline dark:text-zinc-100"
              >
                {submission.fileName}
              </a>
              <span className="text-xs text-zinc-500">
                {Math.max(1, Math.round(submission.byteSize / 1024))} KB ·{" "}
                {formatDate(submission.submittedAt, timezone)}
              </span>
              {submission.confirmedAt ? (
                <span className="ml-auto text-xs text-zinc-500">
                  Confirmed {formatDate(submission.confirmedAt, timezone)}
                </span>
              ) : (
                <span className="ml-auto text-xs text-zinc-500">Awaiting your review</span>
              )}
            </div>

            {!submission.confirmedAt && confirmable ? (
              <ConfirmSignedDocumentForm submissionId={submission.id} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
