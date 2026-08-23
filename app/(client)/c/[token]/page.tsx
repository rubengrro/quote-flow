import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { brandStyle } from "@/lib/branding";
import { CONTRACT_STATUSES } from "@/lib/contract-status";
import {
  MAX_UPLOAD_BYTES,
  SUPPORTED_UPLOAD_LABELS,
  SUPPORTED_UPLOAD_TYPES,
} from "@/lib/contract-documents";
import {
  contractUnlockCookieName,
  getContractShareState,
  getSharedContract,
  SIGNING_CONFIRMATION_STATEMENT,
} from "@/lib/data/contract-shares";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/timezone";

import { readUnlockProof } from "../../share-unlock";
import { ContractUnlockForm } from "./unlock-form";
import {
  ContractChangeRequestForm,
  ContractSigningForm,
  SignedDocumentUploadForm,
} from "./signing-form";

/** A shared contract is private commercial correspondence, not a page to be indexed. */
export const metadata: Metadata = {
  title: "Contract",
  robots: { index: false, follow: false },
};

const CARD = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";

/**
 * The client-facing contract.
 *
 * The token in the URL is input, not authority: `getSharedContract` decides whether it opens
 * anything, and it returns one contract version's presentation or nothing at all. Every failure —
 * unknown token, revoked link, a version that is not sent — arrives here as null and is answered
 * with 404, so this page cannot confirm that a contract exists.
 *
 * The one action here is signing, and whether it is offered comes from `signable` on the shared
 * view — derived from the stored status and the contract's own history, never from this page.
 * Opening the link is not recorded as a lifecycle change: viewing is an activity concern.
 */
export default async function SharedContractPage(props: PageProps<"/c/[token]">) {
  const { token } = await props.params;

  const unlock = await readUnlockProof(await contractUnlockCookieName(token));

  const state = await getContractShareState(token, unlock);
  if (state === "not-found") notFound();
  if (state === "locked") return <ContractUnlockForm token={token} />;

  const contract = await getSharedContract(token, new Date(), unlock);
  if (!contract) notFound();

  // Read back in the timezone the sender wrote them in, so every date means the day it said.
  const showDate = (value: Date) => formatDate(value, contract.timezone);

  // The branding is this version's own snapshot, validated before it was stored.
  return (
    <div style={brandStyle(contract.brand)} className="[font-family:var(--brand-font)]">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          {contract.brand.logoUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element -- served from the share's own
               route, not an optimizable asset */
            <img
              src={contract.brand.logoUrl}
              alt={`${contract.brand.name} logo`}
              className="mb-3 h-12 w-auto max-w-48 object-contain"
            />
          ) : null}
          <p
            className="text-sm font-semibold"
            style={{ color: "var(--brand-primary)" }}
          >
            {contract.brand.name}
          </p>
          <h1 className="mt-2 text-xl font-semibold" style={{ color: "var(--brand-primary)" }}>
            {contract.title}
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            Prepared for {contract.clientName}
            {contract.clientCompany ? ` · ${contract.clientCompany}` : ""}
          </p>
        </div>

        <div className="text-right">
          <span
            className="inline-block rounded-full px-3 py-1 text-xs font-medium"
            style={{
              backgroundColor: "var(--brand-accent)",
              color: "var(--brand-on-accent)",
            }}
          >
            {CONTRACT_STATUSES[contract.status].label}
          </span>
          <p className="mt-2 text-xs text-zinc-500">
            Version {contract.versionNumber}
            {contract.sentAt ? ` · ${showDate(contract.sentAt)}` : ""}
          </p>
        </div>
      </header>

      <section className={`${CARD} mb-6 p-4`}>
        <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
          What this formalizes
        </h2>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="text-zinc-900 dark:text-zinc-100">
            The quote you accepted — version {contract.quote.versionNumber},{" "}
            {contract.quote.title}
          </span>
          <span className="ml-auto font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
            {formatMoney(contract.quote.totalMinor, contract.quote.currency)}
          </span>
        </div>
      </section>

      <section className={`${CARD} p-4`}>
        <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Agreement</h2>
        <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-zinc-800 dark:text-zinc-200">
          {contract.body}
        </p>
      </section>

      {contract.submissions.length > 0 ? (
        <section className={`${CARD} mt-6 p-4`}>
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Signed copies you sent
          </h2>
          <ul className="mt-3 space-y-2">
            {contract.submissions.map((submission, index) => (
              <li key={index} className="flex flex-wrap items-center gap-x-3 text-sm">
                <span className="text-zinc-900 dark:text-zinc-100">{submission.fileName}</span>
                <span className="text-zinc-500">
                  {showDate(submission.submittedAt)}
                </span>
                <span className="ml-auto text-xs text-zinc-500">
                  {submission.confirmed
                    ? "Confirmed by the sender"
                    : "Waiting for the sender to review it"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {contract.changeRequests.length > 0 ? (
        <section className={`${CARD} mt-6 p-4`}>
          <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
            Changes you asked for
          </h2>
          <ul className="mt-3 space-y-3">
            {contract.changeRequests.map((request, index) => (
              <li key={index} className="text-sm">
                <span className="text-zinc-500">{formatDateTime(request.createdAt, contract.timezone)}</span>
                <p className="mt-1 rounded-md bg-zinc-50 px-3 py-2 whitespace-pre-wrap text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {request.message}
                </p>
              </li>
            ))}
          </ul>
          {contract.status === "changes_requested" ? (
            <p className="mt-3 text-xs text-zinc-500">
              {contract.freelancerName} will send you an updated version.
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="mt-6">
        {contract.signature ? (
          <section className={`${CARD} p-4`}>
            <h2 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Signed</h2>
            <p className="mt-2 text-sm text-zinc-700 dark:text-zinc-300">
              Signed by {contract.signature.signerName} on{" "}
              {formatDateTime(contract.signature.signedAt, contract.timezone)}.
            </p>
            <p className="mt-2 text-xs text-zinc-500">
              This version is final and cannot be changed. Keep this link for your records.
            </p>
            {/*
              The same generator, the same route, the same share gate as the printable copy offered
              before signing — only the wording changes, because after signing the client is
              downloading their own contract rather than a copy to print and return. The signing
              record is part of the generated document, so this is not a second signed-document
              model: a manually returned file, where there is one, stays exactly as it was sent.
            */}
            <a
              href={`/c/${token}/download`}
              className="mt-3 inline-flex items-center rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Download your signed contract
            </a>
          </section>
        ) : contract.signable ? (
          <ContractSigningForm
            token={token}
            summary={`You are signing version ${contract.versionNumber} of “${contract.title}” from ${contract.freelancerName}, covering the quote you accepted for ${formatMoney(contract.quote.totalMinor, contract.quote.currency)}.`}
            confirmationStatement={SIGNING_CONFIRMATION_STATEMENT}
            defaultEmail={contract.clientContactEmail ?? ""}
          />
        ) : contract.superseded ? (
          <p className="text-sm text-zinc-500">
            {contract.freelancerName} has since sent a newer version of this agreement. This copy
            is kept for your records and can no longer be signed or changed.
          </p>
        ) : (
          <p className="text-sm text-zinc-500">
            This version is not awaiting your signature. Please contact{" "}
            {contract.freelancerName} if you were expecting to sign it.
          </p>
        )}

        {contract.signable ? (
          <SignedDocumentUploadForm
            token={token}
            accept={SUPPORTED_UPLOAD_TYPES.join(",")}
            supportedLabels={SUPPORTED_UPLOAD_LABELS}
            maxMegabytes={Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))}
          />
        ) : null}

        {contract.canRequestChanges ? <ContractChangeRequestForm token={token} /> : null}
      </div>

      <p className="mt-6 text-sm text-zinc-500">
        This is version {contract.versionNumber} of the agreement, as sent to you. To ask for a
        change, reply to {contract.freelancerName} directly.
      </p>
    </div>
  );
}
