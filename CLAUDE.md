@AGENTS.md

# quote-flow — working agreement

Next.js 16 (App Router, Turbopack) · React 19 · TypeScript (strict) · Tailwind CSS v4 · ESLint 9 flat config · SQLite via Drizzle · Auth.js v5 · npm.

QuoteFlow is a SaaS workspace where a freelancer moves a commercial opportunity from deal to quote to negotiation to acceptance to contract and signature. `PRODUCT.md` is the product definition — read it for what and why.

Clients, deals, a deal's quote and its versions, sending a version, a revocable client-facing share link that shows it, the client's decision on it (accept, reject, request changes), revising it into the next version, winning a deal whose quote is accepted when it requires no contract, preparing the draft contract that formalizes an accepted quote, sending it behind its own revocable client link, the client's change request on it, revising it into the next version, in-product signing that wins the deal, the manual path — download, return a signed copy, freelancer confirmation — reusable services, tax/fee presets, quote templates, and contract templates copied onto quote and contract content, workspace branding snapshotted onto sent documents, optional expiry and access keys on client links, in-app notifications for meaningful client actions, a weekly dashboard read model, marking a deal lost, workspace settings (timezone and default currency), and downloadable quote/contract PDFs exist. Countersigning and multiple signatories, and email delivery, do not. Follow the pattern those features established rather than inventing a parallel one.

Local setup: copy `.env.example` to `.env.local`, fill in `AUTH_SECRET`, then `npm run db:migrate`. Returned signed contracts are written under `storage/` (gitignored); `CONTRACT_UPLOAD_PATH` moves that, and the test runner points it at a temp directory.

`npm run db:generate` writes a migration with drizzle-kit (a dev dependency, because it reads the schema to author one). `npm run db:migrate` *applies* migrations with the runtime driver via `scripts/migrate.mjs`, so the same command works against a production install with dev dependencies omitted. Never migrate from application code: nothing in `app/` or `lib/` may call the migrator.

**Deployment is single-instance by construction and by decision** — one Node process, one replica, a SQLite file plus two local upload directories on one persistent disk. `OPERATIONS.md` is the contract: supported and unsupported topologies, the three persistent paths, startup order, migrations, backup, restore, and integrity verification. Read it before changing anything about persistence, configuration, or startup.

`lib/persistence-paths.ts` is the SOT for where state lives, and it *refuses* a missing or relative path in production — a relative default resolves against a working directory that a redeploy erases, and that failure is silent data loss rather than an error. The build is exempt (it persists nothing). `scripts/` holds the operational commands: `preflight`, `migrate`, `backup`, `restore`, `verify-persistence`. They share `scripts/persistence-set.mjs` because they genuinely do the same reads; it is not a backup framework and must not become one — no scheduler, no retention, no provider interface, no remote upload.

Do not add an in-process rate limiter. It would count per process, appear to work because there is one process today, and silently stop being a guarantee the moment that changed. Rate limiting belongs at the edge and is documented as a deployment requirement.

## Working method

1. **Inspect first.** Read the relevant code before changing it. This Next.js version differs from training data — check `node_modules/next/dist/docs/` for the API you are about to use.
2. **Search before create.** Before adding a type, schema, constant, component, utility, or module, search for an existing equivalent, a nearby pattern, or a framework primitive that already solves it.
3. **Reuse → derive → extend → create.** Create only when the first three genuinely do not apply.
4. **Build the current requirement.** No speculative layers, adapters, registries, or placeholder infrastructure for capabilities that do not exist yet.

## Sources of Truth

One canonical definition per concept: **canonical definition → derived types → derived behavior → consumers**. Never keep two definitions of the same concept in manual sync (e.g. a runtime list and a hand-written union).

When a file genuinely owns a canonical concept, mark it so future searches find it:

```
SOT: <searchable keywords>
WHAT: what canonical concept this file owns
WHY: why this is the canonical representation
WHERE: where it is consumed
```

Ordinary files get no SOT marker. Search for `SOT:` before introducing a concept that sounds canonical.

## Architecture

Keep the dependency direction recognizable: external input → validation at the trust boundary → application logic → infrastructure boundary → persistence/provider. This is a dependency rule, not a folder layout — do not create folders or interfaces to represent it.

Add a layer only when it separates real responsibilities. Prefer framework conventions (route handlers, Server Components, Server Actions, `app/` colocation) over custom infrastructure. Do not wrap every third-party library in an adapter.

The shape the first feature established, which later features should follow:

```
app/(workspace)/<area>/page.tsx     Server Component: requireWorkspace() then read
app/(workspace)/<area>/actions.ts   "use server": requireWorkspace() -> parse -> write
app/(client)/q/[token]/page.tsx     unauthenticated: share token -> one document, or 404
app/(client)/c/[token]/page.tsx     the same boundary for a contract, via its own share table
app/(workspace)/services/           reusable services: list, create, edit, delete
app/(workspace)/taxes/              reusable taxes and fees, same shape
app/(workspace)/templates/          reusable quote templates and their content
app/(workspace)/contract-templates/ reusable contract templates: name, title, body
app/(workspace)/settings/           workspace timezone and default currency
app/(workspace)/settings/branding/   the workspace's one branding configuration
app/(workspace)/notifications/      what clients have done, newest first
app/(workspace)/dashboard/          the weekly commercial overview, a read model only
lib/data/<entity>.ts                server-only queries + input parser for one entity
lib/db/schema.ts                    tables and their derived types
lib/<concept>.ts                    a Source of Truth (currency, deal-status)
```

`lib/data/*` is the Data Access Layer Next.js recommends: server-only, workspace-scoped, returning just the fields a view needs. It is not a repository pattern — no interfaces, no base classes, no wrapping the ORM.

Imports: `@/...` from `app/` and `components/`; **relative** paths inside `lib/` and `tests/`, because drizzle-kit and `node --test` load those files without the tsconfig alias.

Path alias `@/*` resolves from the repository root.

## Product invariants

Permanent rules derived from `PRODUCT.md`. None of them are implemented yet — the first feature that touches an area must respect the rule rather than rediscover it.

**Ownership and isolation.** Every piece of commercial data — clients, deals, quotes and their versions, contracts and their versions, templates, services, taxes and fees, branding, activity, uploads — belongs to exactly one freelancer workspace.

This one is now implemented, so follow it exactly:

- `requireWorkspace()` in `lib/data/workspace.ts` is the only source of workspace identity. It reads the user id from the session and looks the workspace up in the database. Nothing else may decide which workspace a request operates on.
- Every owned table carries a non-null `workspaceId`, and every query filters on it. An unscoped query over owned data is a bug.
- Call `requireWorkspace()` inside each page **and** each Server Action. A layout guard does not protect an action — actions are reachable by direct POST.
- An id that arrived in a form or URL is untrusted. Re-read the row scoped to the current workspace before acting on it (see `createDeal` checking the submitted `clientId`).
- A resource in another workspace is *not found*, never *forbidden* — the response must not confirm the id exists.

**Two audiences, two trust levels.** The freelancer workspace is authenticated and private. Client-facing quote and contract experiences are unauthenticated, reached through a revocable share link, and may expose only the single shared document and its supported actions — never unrelated deals, clients, documents, metrics, settings, private notes, or activity. Holding one share link grants access to nothing else: verify the share credential server-side and treat identifiers in a URL as input, not authority. Revocation and commercial expiry are separate checks — an expired quote may stay viewable while refusing acceptance or negotiation.

The quote half of this is implemented, and it is the only unauthenticated path into commercial data:

- `lib/data/quote-shares.ts` is the whole client trust boundary. It is the one module in `lib/data/*` that does not start from `requireWorkspace()`, so anything client-facing goes through it rather than adding a second exception.
- A `quoteShares` row names the workspace and the single quote version a token opens; the URL segment is only a lookup key. `revokedAt` is checked on every read.
- `getSharedQuote()` returns a narrowed view with no ids and no workspace. Widen that type only for something a client is genuinely meant to see.
- Every client-facing failure is `null` and answered with 404 by `app/(client)/q/[token]/page.tsx` — never a message distinguishing revoked from unknown.
- Nothing under `app/(client)/` may call `requireWorkspace()` or read an owned table directly.
- Contracts have their own boundary, `lib/data/quote-shares.ts`’s peer: see **Contracts follow an accepted quote** below. Anything client-facing goes through one of those two modules — do not add a third exception.
- Viewing and deciding both go through `resolveActiveShare()`, so a client action can only ever land on the version that client was shown. A consequential action takes its meaning from the Server Action it posts to (one per decision), never from a submitted field — the client supplies a free-text message and nothing else.
- A quote version carries its own client-facing content — `title`, and the optional `summary`, `timeline`, and `terms`. The deal's title and description are internal; do not select them into a client-facing view, and do not seed a summary from a deal description.
- `parseQuoteContentInput` / `setQuoteContent` own that content, and `setQuoteContent` resolves the version through `findEditableVersion` like every other mutation — which is what freezes scope, timing, and terms on a sent version. A revision copies all four fields forward.

**Client input is untrusted.** Comments, counteroffers, acceptances, signatures, and uploaded files arrive from outside the trust boundary. Never accept a client's claim about ownership, pricing, totals, document state, validity, authorization, or signature status — re-derive all of it server-side from stored data. A consequential action must identify the exact document version it applies to.

**Sent versions are immutable.** Once a quote or contract version has been sent — and permanently once signed — it is history: do not mutate it. A meaningful change creates a new version and the previous one stays identifiable. Changing the validity of a sent quote is a revision too.

The versioned structure now exists, so build on it rather than around it:

- `quotes` is the process — identity and history only. Everything commercial (currency, status, line items, discount, taxes and fees) belongs to a `quoteVersions` row, so a sent version can keep exactly what it presented.
- A quote is created with draft version 1, both in one transaction. A quote row without a version is a corrupt database, not a state to handle.
- The current proposal is the highest-numbered version, derived in `lib/data/quotes.ts` (`getCurrentVersion`, `listQuoteVersions().current`, `isCurrentVersion()`). Do not add a "current version" column beside the history it would have to agree with.
- `createQuoteRevision()` is the only way a sent quote "changes": it copies title, currency, discount, lines, and charges into a new draft with the next number, and copies nothing historical — no `sentAt`, no `validUntil`, no totals snapshot, no shares, no decisions. It revises only the current version, and only from a state `acceptsRevision()` in `lib/quote-status.ts` allows — `sent`, `viewed`, `changes_requested`, or `expired` — never a draft (edited in place) or a decided version. Expiry is the *presented* status, so re-issuing an expired quote is a revision, which is how §11's "changing the validity of a sent quote" is honoured. The unique index on (quote id, version number) is what stops a double-submit forking the history.
- Superseded versions stay readable — `?v=N` on the quote page — and stay attached to their own shares and decisions. Never move a share or a decision to another version.
- A draft version has been shown to nobody, so it is edited in place. `isEditableStatus()` in `lib/quote-status.ts` is where that distinction lives, and every mutation resolves a version id through `findEditableVersion` before writing — including `sendQuoteVersion`, which is why a version can only be sent once. Never loosen that guard; a revision creates the next version instead.
- Sending stores what it presented on the version: `sentAt`, `validUntil`, and the five totals columns. A sent version reads its totals back from that snapshot rather than recomputing them.
- Expiry is derived from `validUntil` by `presentedStatus()` in `lib/quote-status.ts`, never written to a sent version. Do not add an expiry job or an `expired` status column.
- A decision is refused on a superseded version: PRODUCT.md §11 makes only the current version the active proposal, so an old link keeps showing what the client was sent but can no longer commit them.
- A client decision writes the version's `status` and nothing else; the content, totals, and validity of a sent version stay exactly as sent. `acceptsClientDecision()` is the one rule for whether a decision is still allowed, and both audiences read it.
- `quote_decisions` is the event — what the client said and when, and through which share. The version's status is the current state. They are written in one transaction; never update one without the other.

**Snapshot, do not join.** Reusable definitions (services, taxes and fees, templates, branding, catalog prices) are starting points that are *copied* into a document when used. Changing a reusable definition must never retroactively alter an existing quote or contract, so never render a historical document from a live lookup of the reusable record.

The services catalog is the first of these, and it is where the rule is now enforced:

- `services` is workspace-owned and entirely separate from any quote. `quote_items` has **no service id**, and must not gain one — the absence of a reference is what makes a retroactive change impossible rather than merely forbidden.
- `addQuoteItemFromService()` in `lib/data/quotes.ts` is the whole copy: the service's name becomes the line's description, its price and unit label come across, and nothing records where they came from. Editing or deleting a service afterwards is free precisely because it can reach nothing.
- A service declares its own currency (it belongs to no deal), and may only be added to a version written in the same one — `currency-mismatch`, never a conversion.
- The catalog's `description` is an internal note for the freelancer and is deliberately *not* copied onto a line; the client sees the service's name.
- A quote line has three texts: `name` (the label the client reads), `description` (optional detail the client also reads), and `unit` (optional label for the quantity). All three are editable while the version is a draft, but only `name` and `unit` are copied from a service — the catalog's own note is private, as the rule above says, and `addQuoteItemFromService` / `addTemplateItemFromService` set the line's description to null so it cannot travel. The SQL column behind `name` is still called `description` for historical reasons — read the field name, not the column.
- `deleteService()` is a real delete, not an archive flag. Nothing dangles, and no quote is invalidated.

Reusable taxes and fees follow the same rule, on the side that moves the totals:

- `tax_presets` is workspace-owned; `quote_charges` has **no preset id**, and must not gain one. `addQuoteChargeFromPreset()` copies label, kind, and value, and that is the whole link.
- Kind and value mean exactly what `lib/adjustment.ts` says — basis points or minor units. There is no second definition, and `lib/quote-totals.ts` was not touched: a copied charge is stored in the same shape a custom one is, so the arithmetic cannot diverge.
- A percentage preset carries no currency and applies to any quote; a fixed one carries the currency its minor units are in and applies only there. `appliesToCurrency()` in `lib/data/tax-presets.ts` is that rule, and the picker and the write both read it.
- Custom charges and custom lines are untouched by all of this and must stay that way.
- `lib/charge-category.ts` says what a charge *is* commercially (tax or fee); `lib/adjustment.ts` says how it is expressed (percentage or fixed). Two axes, two SOTs, and neither touches the arithmetic. **Every** charge carries both, hand-written ones included — `parseQuoteChargeInput` requires a category and refuses to guess one.
- A percentage preset **refuses** a submitted currency rather than dropping it — a stored value that means less than it appears to is worse than an error.

Quote templates are the third catalog, and the same rule again at document scale:

- `quote_templates` + `quote_template_items` + `quote_template_charges` are workspace-owned and hold content only. A template has no deal, client, status, version, validity, or discount, and `quote_versions` has **no template id** — a template is never a parent.
- `applyQuoteTemplate()` in `lib/data/quotes.ts` copies the whole client-facing content — title, summary, timeline, terms — plus lines and charges, in one transaction. It resolves the version through `findEditableVersion`, so a sent version refuses like anything else.
- A template **initializes** a draft; it is not a content-insertion mechanism. `isInitializable` refuses a draft that already has lines, charges, or written commercial content, which is what stops a second application from duplicating a tax or overwriting authored text. The seeded title alone does not block it. The draft's own state answers the question — no record of "a template was applied" exists anywhere, and none may be added.
- Content added to a template from a service or a preset is snapshotted twice — once onto the template, once onto the quote — so a client-facing line is never behind a live catalog record.
- A template is priced in one currency (`templateAppliesToCurrency`) and applies only there. Nothing converts, at either hop.
- Template content is parsed by the quote's own `parseQuoteContentInput` / `parseQuoteItemInput` / `parseQuoteChargeInput` with the *template's* stored currency. Do not give templates their own money parsing, bounds, or totals — a template never computes anything.

**Money and currency.** A deal fixes its currency at creation and its quote copies that currency; never convert between currencies and never total across them — a "pipeline value" is per currency, not one number.

Money is implemented, so use it rather than re-deriving it:

- `lib/money.ts` owns the representation — money in integer minor units, quantities in thousandths, percentages in basis points — and is the only place strings become numbers or numbers become display text. Never parse an amount with `Number()` or `parseFloat`.
- `lib/quote-totals.ts` is the only implementation of the arithmetic. A view, a validator, or a future PDF must call it, never re-add the numbers themselves.
- Taxes and fees stay out of `netMinor`; that field is the service revenue metrics may count. Adding a charge to the service value would break PRODUCT.md §11. This holds however the charge arrived — typed in, or copied from a preset.
- Amount bounds in `lib/data/quotes.ts` are what keep percentage arithmetic inside `Number.MAX_SAFE_INTEGER`. If you raise one, re-check the worst case.
- A sent version's totals come from its stored snapshot (`readSentTotals` in `lib/data/quotes.ts`); a draft's are calculated on read. Both originate in `calculateQuoteTotals`.

**Contracts follow an accepted quote.** PRODUCT.md §11 gives a contract no independent existence: it belongs to a deal, formalizes a quote the client accepted, and only on a deal that requires one. The draft half is implemented; everything after it is not.

- `canStartContract()` in `lib/contract-status.ts` is the eligibility rule, and it takes all three stored facts at once — the deal's `contractRequired`, the deal's status, and the current quote version's status — so no caller can check two of the three. `createContractForDeal` re-reads each from the database, workspace-scoped; a submitted deal id is `unknown-deal` when it belongs to someone else.
- `contracts` is the process — one per deal (`contracts_deal_unique`), identity and history only. `contractVersions` holds the document: title, body, status, and the accepted `quoteVersionId`. Created together in one transaction, so a contract without version 1 cannot exist.
- `quoteVersionId` is a reference, not a snapshot, and that is deliberate: a sent quote version is already immutable, so copying its numbers into the contract would create a second definition of something that cannot change. Never reassign it, and never write back through it — the accepted quote is history, including its status.
- Current version is the highest number, derived exactly as a quote's is. Do not add a column beside the history.
- `isEditableContractStatus()` in `lib/contract-status.ts` is the mutability rule, and `updateContractDraft` resolves a version through it before writing. When sending arrives, that guard is what makes a sent version immutable; a change to one creates the next version instead of loosening it.
- The contract lifecycle is its own SOT, not shared code with `lib/quote-status.ts`. The vocabularies overlap today by coincidence, not by rule — a quote ends at accepted or rejected, a contract ends at signed and has a manual-return path. Do not merge them into a generic "versioned document" abstraction.
- `sendContractVersion` writes `status` and `sentAt` and nothing else: title and body stop being writable at the same moment, so the row *is* what was sent. Both it and `updateContractDraft` resolve a version through `findEditableVersion`, which is why a version can be sent exactly once.
- `lib/data/contract-shares.ts` is the second client trust boundary, written as a peer of `lib/data/quote-shares.ts` rather than a generalization of it. Same rules — token is the credential, the share row names the workspace and the single version, `revokedAt` checked on every read, every failure is `null` answered with 404 by `app/(client)/c/[token]/page.tsx`, and a draft is refused outright so no link can ever show unsent content.
- `contract_shares` is a separate table from `quote_shares` on purpose: the foreign key is what makes "which document does this token open" unanswerable by a request. A quote token resolves to no contract and the reverse.
- Only the credential's *shape* is shared: `lib/share-token.ts` mints tokens and bounds a URL segment for both boundaries. That extraction was earned by a second real implementation — do not grow it into a sharing or permissions framework.
- `lib/share-access.ts` is the second such extraction, earned the same way: both boundaries need the *same* key format, hash, expiry comparison, and unlock proof. It owns the mechanism only. Which options a boundary offers, what a token opens, and what a holder may do stay in each boundary. It is not a permissions layer — there are no roles, scopes, or policies.
- An access key is generated once, returned once, and stored only as a `scrypt` hash — the same treatment a password gets. 80 bits of base32 (no I/L/O/U) is the compensating control that makes attempt-limiting unnecessary; never replace it with a short PIN. Never log it, never select `accessKeyHash` into a workspace or client payload — `protected: boolean` is all a view may know.
- An unlock proof is an HMAC over the share id, its **current** key hash, and the issue time, carried in an httpOnly cookie named by a digest of the share id. Binding the hash is what makes regenerating a key invalidate every outstanding unlock. Revocation and expiry are *not* in the proof: they are re-read from the row on every request, so they take access back immediately.
- `authorizeShare()` in each boundary is the one gate. Viewing and every consequential action go through it, so a locked, revoked, or expired link fails closed identically. Unknown, revoked, and expired are one answer — never tell a visitor which.
- Access expiry is not commercial expiry (PRODUCT.md §7). An expired *quote* stays viewable; an expired *link* opens nothing.
- Revocation and lifecycle stay separate (PRODUCT.md §7): revoking a link leaves the version sent and unchanged, and sending does not mint a link.
- `signSharedContract()` is the only way a contract is signed, and it re-resolves the share, the version, and the deal at signing time — nothing submitted names any of them. `acceptsSignature()` plus `isCurrentContractVersion()` decide whether it may still happen; the status guard inside the transaction makes a state change between render and submit fail closed.
- `contract_signatures` is the *event* — stated signer, typed signature, the confirmation wording as shown, and when. The version's `signed` status is the current state. Written in one transaction with the deal's `won`; never update one without the others. The unique index on the version is what stops a second signature.
- A signer's name and email are **stated, never verified**. No code may treat them as identity, and no surface may present signing as certified or legally equivalent (PRODUCT.md §16). `SIGNING_CONFIRMATION_STATEMENT` is server-owned and copied onto the event, so re-wording the form cannot change what a past signer agreed to.
- Signing writes the version's `status` and nothing else: title, body, and the accepted quote reference are untouched, and the accepted quote version is never written to at all.
- `contract_templates` holds a name, a client-facing title, and a body — nothing commercial, because a contract's value lives on the accepted quote it formalizes. `applyContractTemplate()` copies title and body into a draft and touches **nothing else**: not `quoteVersionId`, not the status, not the version number. `contract_versions` has no template id.
- Applying a contract template is initialization, like a quote template's: `isInitializableContract` refuses a draft whose body has already been written, so a second application cannot replace an agreement someone drafted. The rule is restated for contracts rather than shared — a contract's "empty enough" is its body, a quote's is lines, charges, and written content, and the two workflows are not the same.
- Contract revisions keep copying from the previous *version*, never from a template.
- Opening a contract link is not a lifecycle transition in this iteration — `viewed` stays unproduced, and viewing belongs to activity when that arrives.
- `requestContractChanges()` is the client's only way to change a contract, and it changes nothing: it records a `contract_change_requests` row and flips the version to `changes_requested`, in one transaction, guarded on the prior status. The client never edits contract content — PRODUCT.md §11 makes the freelancer's revision the answer.
- `createContractRevision()` copies title, body, and the **same** `quoteVersionId` into the next draft, and copies nothing historical — no `sentAt`, no shares, no signatures, no change requests, no status. Every version of a contract formalizes the one accepted quote the process was started from; never re-point it.
- `acceptsContractRevision()` allows `changes_requested` and nothing else. This is deliberately narrower than a quote's `acceptsRevision()` — a `signed` version is terminal, so ordinary revision can never supersede an agreement already made. Do not align the two lifecycles.
- The manual path is four distinct things and none stands in for another: the version, the in-product `contract_signatures` event, a returned `contract_document_submissions` row, and that row's `confirmedAt`. Uploading completes nothing — PRODUCT.md §11 requires the freelancer's confirmation, and only `confirmContractSubmission()` signs the version and wins the deal.
- `lib/contract-documents.ts` owns what may be uploaded and where it goes: a three-type allowlist checked against the file's own leading bytes, a 5MB cap, a generated storage key, and a root outside `public/` and `app/`. A client filename is a display label and never a path. Nothing interprets an uploaded file — no parsing, no rendering, no extraction — and both routes that serve bytes send them as attachments with `nosniff`.
- Uploads reach the server through a Server Action, so `next.config.ts` raises `serverActions.bodySizeLimit` above the 5MB cap. Keep the two in step if either moves.
- `acceptsSignature()` now includes `changes_requested`: a client who asked for a change may still decide the contract was fine. Creating the revision is what closes that door, via the separate current-version check.
- A superseded contract version stays readable through its own link (`?v=N` in the workspace, the original token for the client) and stops being actionable: `signable` and `canRequestChanges` both require the version to still be current. Never revoke a historical link just because a newer version exists — revocation is a deliberate act.

**Branding is snapshotted, like everything else reusable.** PRODUCT.md §5 keeps branding to supported presentation options, and §11 forbids a branding change from altering a historical document.

- `lib/branding.ts` is the whole allowlist: three typefaces (stacks are ours, no webfonts, no uploads) and colours that must be `#rrggbb`. A branding value ends up in a stylesheet on a page shown to someone else's client, so the shape is the safety property — never widen it to `rgb()`, `var()`, or a keyword.
- `brandStyle()` re-validates on the way out, so even a bad stored value cannot inject CSS. Client-facing pages set CSS custom properties from it; nothing interpolates raw input.
- `workspace_branding` is one row per workspace, created lazily with defaults. It is the *current* branding only.
- `sendQuoteVersion` and `sendContractVersion` copy name, logo key, colours, and typeface onto the version — the same moment, and for the same reason, as the quote totals snapshot. A sent version renders from those columns; a draft renders from the workspace's current branding; a revision starts with none and takes today's when it is sent.
- `lib/brand-logo.ts` is a peer of `lib/contract-documents.ts`, not a generalization: PNG/JPEG only (no SVG — it reaches unauthenticated visitors), 1MB, magic-byte checked, generated key, private directory. A stored logo is **never deleted** — a sent document still names it.
- A logo reaches a client through `/q/[token]/logo` and `/c/[token]/logo`, resolved from the share credential and the version's own snapshot. The storage key never appears in a URL or a client-facing view.

**Notifications record, they never decide.** PRODUCT.md §5 makes a notification an event needing the freelancer's attention, and §8 scopes it to *meaningful client actions*.

- `lib/notification-kind.ts` is the list — six client actions, their wording, and which document each points at. Do not add a kind for a freelancer's own action, a page view, a download, or a share being created.
- A notification is **not** a source of truth. The version's status is what a document is; a notification says only that something happened and when. Nothing in the product may branch on one.
- It is written inside the transaction that records the event itself (a decision, a signature, a change request, a returned document), so it exists exactly when that event does — a refused or raced action leaves none. The event row's id is the `sourceId`, and the unique index on (workspace, source) is what stops a retry duplicating it.
- `notificationValues()` in `lib/data/notifications.ts` is a *value builder*, not a dispatcher. There is no bus, queue, listener, or engine, and adding one for this would be exactly the speculative infrastructure the working method forbids.
- The workspace comes from the share that was already authorized. `dealId` plus the kind is the whole navigation context — `notificationHref()` builds an internal route from stored ids, so no URL is stored and an external or `javascript:` destination is impossible rather than filtered.
- Read state belongs to the notification alone, is workspace-scoped on every read and write, and never touches a deal or a document.

**The dashboard reads, it never records.** PRODUCT.md §8 asks for KPIs over a navigable period; §11 keeps taxes and fees out of service revenue and forbids mixing currencies.

- `lib/data/dashboard.ts` computes every figure from authoritative rows at request time. Nothing is persisted, cached, or rolled up — no metrics table, no materialized view, no `needsAttention` column. If a figure disagrees with a document, the document is right.
- Monetary KPIs use `netMinor` from the **sent snapshot**: PRODUCT.md §8 says commercial metrics use the underlying deal value, and §11 keeps charges out of `netMinor`. Never recompute a historical amount, and never sum across currencies — every monetary figure is returned per currency.
- Period figures are attributed by stored event times: a quote decision's own `createdAt`, and `deals.closedAt`. Never by a row's last modification.
- Close rate and average time to close are **currency-independent counts**, computed from the deals that closed in the period; money stays grouped by currency beside them. A rate with no denominator is `null`, not zero.
- Time to close runs from `deals.pipelineStartedAt` — written once, inside `sendQuoteVersion`'s transaction, at the **first** successful send. `IS NULL` in the `where` clause is what makes it write-once: a revision or any later send moves nothing, and a refused send records nothing. A deal that never entered the pipeline is *excluded* from the average rather than counted as zero, and `timeToCloseSample` says how many deals are behind the figure. `createdAt` records when the opportunity was registered, which is a different question.
- `deals.closedAt` is the one timestamp this feature added, written beside `status` at all three transitions into `won` (quote acceptance, in-product signing, confirming a returned document). Nothing else could answer "won this week" truthfully.
- Attention is *derived* — a current version in `changes_requested`, or a submission with no `confirmedAt`. Answering it changes the document and the row stops matching. Never add a flag.
- `lib/week.ts` owns the period: Monday-to-Monday, half-open, UTC. One definition, so an event lands in exactly one week.
- Recent activity reuses `notifications`. Do not build a second activity table for the dashboard.

**Two kinds of time, and never confuse them.** An *event* is an instant — `sentAt`, `signedAt`, `closedAt`, `pipelineStartedAt`, a notification's `createdAt`. It is stored absolutely and never reinterpreted. A *date the freelancer picked* — a quote's validity, a link's expiry, a dashboard week — is a calendar day in `workspaces.timezone`, and only becomes an instant through `lib/timezone.ts`.

- `lib/timezone.ts` owns that conversion, and validates identifiers by asking `Intl` rather than keeping a list. Never hand-maintain a timezone table.
- Every `YYYY-MM-DD` goes through `parseCalendarDate` + `endOfLocalDay`/`startOfLocalDay`. Do not build a date with a hardcoded `T23:59:59.999Z` again.
- `lib/week.ts` derives a week from local calendar dates, so navigation is calendar arithmetic — a week containing a DST change is not 168 hours.
- Changing the timezone changes what future dates *mean*; it rewrites nothing, and no historical document moves.

**A workspace default currency is a creation default only.** It preselects the currency on a new deal, service, tax preset, or quote template, and can reach nothing that exists — every one of those fixes its own currency at creation and nothing converts.

- `lib/data/workspace-settings.ts` holds both preferences, kept apart from `lib/data/workspace.ts` so the identity boundary stays free of anything a form writes to.
- Defaults for existing rows are deliberate: `UTC`, because that is exactly how dates behaved before the column existed, and the first supported currency. Never infer a timezone from an IP, a browser, or a locale.

**A PDF is a derived artifact, never a source of truth.** `lib/pdf/*` renders; `lib/data/document-pdfs.ts` assembles from versions that already exist.

- Generation **reads only**. No row is written, no total recalculated, no catalog consulted — rendering the same immutable version twice is byte-identical however much the services, presets, templates, or workspace branding have moved on.
- Amounts come from `loadVersionContent` (a sent version's stored snapshot) through `lib/quote-totals.ts`. There is no second totals implementation, and there must not be. Taxes and fees are listed under their own headings, after the net, because §11 keeps them out of service revenue.
- Branding comes from the version's own snapshot, never today's workspace settings.
- **`pdf-lib` owns the PDF format.** It was approved explicitly, and it is the only PDF dependency — no browser automation, no headless Chromium, no external document service. `lib/pdf/document.ts` no longer writes objects, xrefs, or encodings; what is left there is the page-level *layout* both documents share: a downward cursor, wrapping to real font metrics, rules, colour, images, `keepTogether`, and a repeating header. Keep domain rules out of it, and do not grow it into a layout engine.
- Fonts stay the PDF standard 14 — Helvetica/Times/Courier, which map exactly onto the three faces `lib/branding.ts` supports. No font binary is shipped and no font management exists, because WinAnsi already covers the text the product contains: accented Latin, the em dash, curly quotes, currency symbols. `sanitize()` maps the few typographic leftovers onto plain equivalents; supported text is **never** silently replaced with `?`. Text outside WinAnsi (CJK, Greek, Cyrillic) is the documented limitation, and the answer to it would be an embedded application-owned font inside `lib/pdf/`, never an uploaded one.
- The logo is drawn from the **version's own** `brandLogoKey`, resolved by `historicalLogo()` in `lib/data/document-pdfs.ts` through `lib/brand-logo.ts`. That function is the only place a PDF reads an image, and it cannot reach the workspace's current branding. Because a stored logo is never deleted, changing or clearing the workspace logo leaves every sent document rendering exactly what it was sent with. The storage key stays server-side and never appears in the file.
- Output is still deterministic: the generator writes fixed document dates and no id of its own, so the same immutable version renders byte-identically. Tests assert both that and the semantic equivalence behind it — the invariant is the latter.
- Client downloads go through `openShared*ForDownload`, which is the *same* gate as the page: revoked, expired, or locked all return null, and a share opens its own version only. `/c/[token]/download` serves the printable copy before signing and the client's own record after it — one route, one generator, because the signing record is part of the generated document. There is no second signed-document model. Everything after the manual path — upload validation, confirmation, deal completion — is unchanged.
- A manually returned signed document is never merged into a generated PDF. That file stays exactly as the client sent it.

**Signing claims.** Do not present in-product signing as a certified or legally equivalent electronic-signature service. `PRODUCT.md` deliberately makes no such claim, and the implemented flow states plainly — to both the signer and the freelancer — that the details are provided by the signer and not verified. Keep that wording honest if the flow changes.

**Not built yet.** Email delivery, billing, notification channels, teams and roles, AI, and analytics infrastructure do not exist. Neither do countersigning or multiple signatories, template versioning or sharing, template variables or placeholders, multiple brand profiles, deal loss, version diffing, an activity timeline, charts, arbitrary reporting periods, or forecasting. Deal loss exists; automatic loss from client actions deliberately does not. Services, tax presets, quote templates, and contract templates are four small catalogs that deliberately share no framework — two template features existing is not a reason to build one. File storage exists only as far as returned signed contracts and brand logos need it (`lib/contract-documents.ts`, `lib/brand-logo.ts`) — two small stores with different rules and different audiences. They are not a general file service, and a third feature needing files does not justify merging them. Each arrives with the feature that needs it — do not anticipate them with placeholders, adapters, or registries.

**Winning a deal.** PRODUCT.md §21 wins a deal on quote acceptance *only when no contract is required*, and `deals.contractRequired` is now that decision — answered explicitly when the deal is created, never afterwards by a client.

- `dealStatusOnQuoteAcceptance()` in `lib/deal-status.ts` is the whole rule: `won` when no contract is required, and null — write nothing — when one is. A deal that requires a contract stays `open` waiting for a flow that does not exist yet.
- Acceptance applies it inside the same transaction as the decision, in `decideSharedQuote`, reading `contractRequired` from the deal reached through the join that authorized the token. A client supplies a message and nothing else; no client-facing input reaches the outcome.
- The update is guarded on `status = open`, so a late or repeated acceptance never re-opens or re-wins a closed deal.
- The other way to win: `dealStatusOnContractSigned()` in `lib/deal-status.ts`, applied by `signSharedContract` in the same transaction as the signature. It is unconditional because a contract only exists where one was required, so reaching a signature *is* completion. Guarded on `status = open` like the acceptance path.
- **Losing a deal is the freelancer's decision, and the only way `lost` is produced.** PRODUCT.md §20 asked whether client actions should close a deal unsuccessfully; the answer taken is no — a declined quote is one refused proposal, not the end of an opportunity. Never make a client action write `lost`.
- `markDealLost()` refuses anything but an open deal (`acceptsLoss()` in `lib/deal-status.ts`), guards on `status = 'open'` in the `where` clause so a double submit closes once, and writes `closedAt` beside the status exactly as the winning transitions do.
- `LOSS_REASONS` is a closed set so losses stay comparable; both the reason and the note are optional, because a freelancer who does not know why should not be made to guess.
- Losing a deal mutates nothing else: the quote, its versions, shares, decisions, signatures, returned documents, and notifications all stand. Shares are **not** auto-revoked in this iteration.
- **A closed deal takes no client action.** `acceptsClientAction()` in `lib/deal-status.ts` is that rule, and every consequential client path composes it with the document's own gate: quote decisions, contract signing, contract change requests, and returned documents. Access and commerce stay separate — a closed deal's documents remain readable under their own share, revocation, and expiry rules. Never merge the two gates, and never add a persisted `actionable` flag.

## Types

`strict` and `noUncheckedIndexedAccess` are on. Do not weaken `tsconfig.json` to make code compile, and do not reach for `any`, unsafe assertions, or `@ts-expect-error`/`@ts-ignore` to silence a real error — ESLint fails the build on `any` and on `@ts-` suppression comments. Prefer derived types (`typeof`, schema inference, framework-generated `PageProps` / `LayoutProps` / `RouteContext`, `Route` from `next`) over hand-maintained duplicates.

## Server / client safety

- Server Components are the default; add `"use client"` only where interactivity requires it.
- Server-only modules (secrets, credentials, DB/provider clients) start with `import "server-only"` — importing them from a client component then fails the build. No package install is required; Next.js provides it.
- Only `NEXT_PUBLIC_`-prefixed environment variables reach the browser. Never read a secret in client code and never pass one through props. `.env*` files are gitignored and must stay untracked.
- Never trust client-supplied authorization state; re-check it on the server.
- Privileged operations go through the canonical guarded entry path — `requireWorkspace()` — instead of re-implementing auth or tenancy checks per feature. Rate limits, usage limits, and audit context belong there too when they arrive.

## Trust boundaries

Validate untrusted input (requests, form data, webhooks, external API responses, persisted unstructured data) where it enters the system.

Form input is parsed by a `parse<Entity>Input(formData): Parsed<T>` function beside that entity's queries in `lib/data/`, returning either the validated value or per-field errors (`lib/form-state.ts`). These are hand-written; no schema library is installed. Quote parsing is the largest so far and still reads plainly — if the next one does not, propose adopting a schema library and derive the types from the schema rather than declaring both.

Anything that decides authority is a parameter, never a form field. A quote's currency comes from the stored quote, so a submission cannot change how its own amounts are read; the workspace comes from `requireWorkspace()`. When a form must reference a row, pass its id and re-read the row scoped to the workspace — `lib/data/quotes.ts` resolves a line item and its parent quote that way.

## Dependencies

Check the framework and existing dependencies before adding anything. Every new dependency needs a concrete justification and explicit approval — including dev dependencies.

## Verification

Run before considering work complete:

```
npm run typecheck   # next typegen && tsc --noEmit
npm run lint        # eslint
npm test            # node --test (built in; no test framework installed)
npm run build       # next build (production build also type-checks)
```

Tests cover domain and security invariants — workspace isolation, quote ownership and draft mutability, money conversion, quote arithmetic, password verification — not UI rendering. Add one when a feature introduces an invariant that silently breaking would be dangerous; do not add characterization tests for markup. `tests/register.mts` lets Node load the app's TypeScript directly and forces the database to `:memory:`, so tests never touch `quoteflow.db`.

Schema changes: edit `lib/db/schema.ts`, then `npm run db:generate` (writes a migration) and `npm run db:migrate`. Never hand-edit a generated migration that has been applied.

Fix failures — do not suppress them or lower strictness to get a pass.

## Git safety

Inspecting state, diffs, and history is fine. Do not commit, push, reset, rebase, merge, switch branches, rewrite history, or run any destructive Git operation unless explicitly asked.
