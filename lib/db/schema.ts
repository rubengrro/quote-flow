/**
 * SOT: database schema, tables, columns, workspace ownership, users, workspaces, clients, deals,
 * services, tax presets, quote templates, contract templates, branding, notifications,
 * quotes, quote versions, quote shares, quote decisions, contracts, contract versions,
 * contract shares, contract signatures, contract change requests, contract document
 * submissions
 *
 * WHAT:
 * Every persisted table in QuoteFlow, and the TypeScript row types derived from them.
 *
 * WHY:
 * One definition produces the migration SQL (via drizzle-kit) and the row/insert types, so a
 * column and its type can never drift. Ownership lives here too: every workspace-owned table
 * carries a non-null `workspaceId`, which is what makes the isolation invariant enforceable.
 *
 * WHERE:
 * `lib/data/*` queries the tables; `drizzle.config.ts` generates migrations from them; feature
 * code imports the derived types instead of redeclaring row shapes.
 *
 * Adding a workspace-owned table means adding `workspaceId` to it. Do not add owned data
 * without it.
 */
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import type { AdjustmentKind } from "../adjustment";
import type { BrandTypography } from "../branding";
import type { ChargeCategory } from "../charge-category";
import type { ContractStatus } from "../contract-status";
import type { NotificationKind } from "../notification-kind";
import type { CurrencyCode } from "../currency";
import type { DealStatus, LossReason } from "../deal-status";
import type { ClientDecision, QuoteStatus } from "../quote-status";

/** A person who signs in. One user owns exactly one workspace in the initial product. */
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * The unit of data ownership. Everything commercial belongs to exactly one workspace.
 *
 * Ownership is modelled as a workspace rather than directly as a user so that the future
 * team/organization model can add members without rewriting every owned table.
 */
export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id")
    .notNull()
    .unique()
    .references(() => users.id),
  name: text("name").notNull(),
  /**
   * The workspace's own timezone, as an IANA identifier.
   *
   * It decides what a *calendar date* means — a quote's validity, a share's expiry, the dashboard's
   * week — and nothing else. Stored event instants (`sentAt`, `signedAt`, `closedAt`,
   * `pipelineStartedAt`, notification times) are absolute and are never reinterpreted by it.
   *
   * The SQL default is `UTC`, which is exactly what every existing row already behaved as: dates
   * were resolved at end-of-day UTC before this column existed, so defaulting to it changes no
   * historical document. Guessing from an IP or a browser would be inventing a fact about a
   * business from an unstable signal.
   */
  timezone: text("timezone").notNull().default("UTC"),
  /**
   * What a new deal, service, tax preset, or quote template starts in.
   *
   * A creation default only. A deal fixes its currency at creation and nothing converts, so
   * changing this can never reach anything that already exists.
   */
  defaultCurrency: text("default_currency").$type<CurrencyCode>().notNull().default("EUR"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * How one workspace presents itself on client-facing documents — PRODUCT.md §5's Branding.
 *
 * Exactly one row per workspace (`workspace_branding_workspace_unique`): §5 describes a single
 * business identity, not a set of brand profiles, and the unique index is what keeps it that way.
 *
 * The values are constrained by `lib/branding.ts` rather than by this table: a colour is a hex
 * triplet and a typeface is one of three keys, because these end up in a stylesheet on a page shown
 * to someone else's client.
 *
 * `logoKey` names a file in the private logo store. It is never a client-supplied name and never
 * appears in a URL; the routes that serve a logo resolve it from a row the request had a right to.
 *
 * This row is the *current* branding. A sent document does not read it — it carries its own
 * snapshot, so §11's rule that branding changes must not alter historical documents is structural.
 */
export const workspaceBranding = sqliteTable(
  "workspace_branding",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .unique()
      .references(() => workspaces.id),
    /** The business name a client reads. Defaults to the workspace's own name. */
    name: text("name").notNull(),
    logoKey: text("logo_key"),
    primaryColor: text("primary_color").notNull(),
    accentColor: text("accent_color").notNull(),
    typography: text("typography").$type<BrandTypography>().notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("workspace_branding_workspace_idx").on(table.workspaceId)],
);

/** A person or business the freelancer does commercial work with. Clients have no account. */
export const clients = sqliteTable(
  "clients",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    company: text("company"),
    contactEmail: text("contact_email"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("clients_workspace_idx").on(table.workspaceId)],
);

/**
 * A commercial opportunity. Belongs to one workspace and one client, and fixes its currency
 * at creation — QuoteFlow never converts between currencies.
 *
 * `contractRequired` is the deal's own answer to "does winning this need a signed contract?".
 * PRODUCT.md §21 makes a contract optional per deal and settles the outcome both ways: a deal
 * that requires none may be won by quote acceptance, one that requires a contract is won after
 * the contract completes. Recording it here is what lets acceptance decide without guessing, and
 * it is server-owned — no client-facing input reaches this column.
 *
 * The SQL default of false backfills deals created before the decision existed. That is the
 * accurate value for them, not a placeholder: contracts do not exist in the product yet, so no
 * such deal was ever waiting for one, and defaulting to true would strand them open with no flow
 * that could ever close them.
 */
export const deals = sqliteTable(
  "deals",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id),
    title: text("title").notNull(),
    description: text("description"),
    currency: text("currency").$type<CurrencyCode>().notNull(),
    status: text("status").$type<DealStatus>().notNull(),
    /**
     * When this deal stopped being open, written at the moment the status leaves `open` and never
     * again.
     *
     * Added because nothing else in the model could answer "which deals were won *this week*"
     * truthfully: a deal's status says what it is now, and no other column records when it changed.
     * Inferring it from a quote decision or a signature would be a guess about which of several
     * paths closed the deal, so the transition writes it directly instead.
     */
    /**
     * When this deal entered the active commercial pipeline: the moment its *first* quote version
     * was successfully sent.
     *
     * `createdAt` records when the opportunity was registered, which is not the same thing — a deal
     * can sit unquoted for weeks. Written once, at the first successful send, and never moved by a
     * revision or a later send, so "how long did this take" measures the selling rather than the
     * filing.
     *
     * Null means the deal never entered the pipeline. That is a real state, not missing data: a
     * deal closed before a quote was ever sent has no sales cycle to measure, and metrics must say
     * so rather than invent one.
     */
    pipelineStartedAt: integer("pipeline_started_at", { mode: "timestamp_ms" }),
    closedAt: integer("closed_at", { mode: "timestamp_ms" }),
    /**
     * Why it was lost, and anything the freelancer wanted to remember about it. Both optional and
     * both meaningless unless `status` is `lost` — the status is what the deal *is*, and these
     * only describe how it got there.
     *
     * The reason is a closed set (`lib/deal-status.ts`) so that losses can be compared later; the
     * note is free text that nothing interprets.
     */
    lossReason: text("loss_reason").$type<LossReason>(),
    lossNote: text("loss_note"),
    contractRequired: integer("contract_required", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("deals_workspace_idx").on(table.workspaceId),
    index("deals_client_idx").on(table.clientId),
  ],
);

/**
 * A reusable offering the freelancer sells — the catalog side of PRODUCT.md §5's Product/Service.
 *
 * A service is a *starting point*, never a live reference. Adding one to a quote copies its
 * information into a quote item, and §11 requires that changing or deleting the service afterwards
 * leave every existing quote exactly as it was. Nothing in `quote_items` points back here, which
 * is what makes that impossible to get wrong: there is no reference to follow.
 *
 * `currency` is the currency this price is quoted in, from the same Source of Truth a deal uses. A
 * service can only be added to a quote written in the same currency — QuoteFlow never converts.
 *
 * `unit` is an optional label for what one of something is ("hour", "day", "page"). It describes
 * the quantity on a line rather than the money, so it carries no arithmetic.
 */
export const services = sqliteTable(
  "services",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    description: text("description"),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    currency: text("currency").$type<CurrencyCode>().notNull(),
    unit: text("unit"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("services_workspace_idx").on(table.workspaceId)],
);

/**
 * A reusable tax or fee — the catalog side of PRODUCT.md §5's Tax or Fee.
 *
 * Like a service, a preset is a *starting point*: applying one copies its label, kind, and value
 * onto a `quote_charges` row, and nothing links the two afterwards. §11 requires that changing the
 * preset never alter an existing quote, and the absence of a reference is what guarantees it.
 *
 * `kind` and `value` mean exactly what they mean on a charge (lib/adjustment.ts): basis points for
 * a percentage, minor units for a fixed amount. There is no second definition of either.
 *
 * `currency` is null for a percentage — 21% is 21% in any currency — and required for a fixed
 * amount, whose minor units only make sense in one. That is the whole of "compatible with the
 * quote currency": a fixed preset may only be applied to a version written in its own currency,
 * and QuoteFlow never converts.
 */
export const taxPresets = sqliteTable(
  "tax_presets",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    label: text("label").notNull(),
    /**
     * What it is commercially (lib/charge-category.ts), which is a different question from how it
     * is expressed. The SQL default exists only so the column could be added to existing rows;
     * every insert sets it.
     */
    category: text("category").$type<ChargeCategory>().notNull().default("tax"),
    kind: text("kind").$type<AdjustmentKind>().notNull(),
    value: integer("value").notNull(),
    /** Null for a percentage; the currency its minor units are in for a fixed amount. */
    currency: text("currency").$type<CurrencyCode>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("tax_presets_workspace_idx").on(table.workspaceId)],
);

/**
 * A reusable starting point for preparing a quote — PRODUCT.md §5's Quote Template.
 *
 * A template is *not* a quote: it belongs to no deal and no client, has no status, no version
 * history, no validity, and no discount. It holds the content a freelancer would otherwise retype,
 * and applying it copies that content into a draft version that then owns it. §5 is explicit that
 * templates "reduce repetitive preparation without controlling historical quotes after they have
 * been created", so nothing in a quote ever points back here.
 *
 * `title` is the client-facing quote title the template proposes; `name` is what the freelancer
 * calls the template in their own catalog. `currency` is the one its items and fixed charges are
 * priced in — a template may only be applied to a version written in the same currency, because
 * QuoteFlow never converts.
 */
export const quoteTemplates = sqliteTable(
  "quote_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** The freelancer's own name for it. Never shown to a client. */
    name: text("name").notNull(),
    /** The client-facing quote title this template proposes. */
    title: text("title").notNull(),
    /** The same commercial content a quote version holds, ready to be copied onto one. */
    summary: text("summary"),
    timeline: text("timeline"),
    terms: text("terms"),
    currency: text("currency").$type<CurrencyCode>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("quote_templates_workspace_idx").on(table.workspaceId)],
);

/**
 * One reusable line on a template, in the same shape a quote line has.
 *
 * The shape is shared because the content is the same content; the *rows* are separate because a
 * template line is a starting point and a quote line is a commercial commitment. A line added here
 * from a service was already snapshotted at that moment, and applying the template snapshots it
 * again into the quote — by the time a client sees it, nothing live remains behind it.
 */
export const quoteTemplateItems = sqliteTable(
  "quote_template_items",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    templateId: text("template_id")
      .notNull()
      .references(() => quoteTemplates.id),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    unit: text("unit"),
    quantityThousandths: integer("quantity_thousandths").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("quote_template_items_workspace_idx").on(table.workspaceId),
    index("quote_template_items_template_idx").on(table.templateId),
  ],
);

/** One reusable tax or fee on a template, in the same shape a quote charge has. */
export const quoteTemplateCharges = sqliteTable(
  "quote_template_charges",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    templateId: text("template_id")
      .notNull()
      .references(() => quoteTemplates.id),
    position: integer("position").notNull(),
    label: text("label").notNull(),
    category: text("category").$type<ChargeCategory>().notNull(),
    kind: text("kind").$type<AdjustmentKind>().notNull(),
    value: integer("value").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("quote_template_charges_workspace_idx").on(table.workspaceId),
    index("quote_template_charges_template_idx").on(table.templateId),
  ],
);

/**
 * The quote *process* for a deal. One per deal (`quotes_deal_unique`), which is the "one quote
 * process per deal" rule from PRODUCT.md §11.
 *
 * The quote itself holds nothing commercial. Everything a client is shown — currency, lines,
 * discount, taxes and fees, status — belongs to a `quoteVersions` row, because PRODUCT.md §11
 * requires a sent version keep the exact proposal it presented. A quote is therefore an identity
 * and an ordered history, nothing more.
 */
export const quotes = sqliteTable(
  "quotes",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    dealId: text("deal_id")
      .notNull()
      .unique()
      .references(() => deals.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("quotes_workspace_idx").on(table.workspaceId)],
);

/**
 * One revision of a quote: the unit that is drafted, sent, and thereafter never modified.
 *
 * `versionNumber` starts at 1 and is unique within the quote, so a version stays historically
 * identifiable by a number the freelancer and the client can both name. The highest-numbered
 * version is the current one; nothing stores that separately, so "current" cannot drift from the
 * history it is derived from.
 *
 * `currency` is copied from the deal when the version is created rather than joined at read time.
 * It is a snapshot, not a duplicate: a version must always present the currency it was written
 * in, even if the deal's were ever to change.
 *
 * The discount is a pair — both columns are null, or both are set. `discountValue` is basis
 * points or minor units depending on `discountKind` (see lib/adjustment.ts).
 *
 * Everything from `sentAt` down is written once, when the version is sent, and never again:
 *
 * - `validUntil` is the commercial validity the client was given. Expiry is derived from it
 *   (lib/quote-status.ts), not stored as a status, so no clock has to write to a sent version.
 * - the five `*Minor` columns are the totals presented to the client, snapshotted from
 *   `calculateQuoteTotals`. PRODUCT.md §11 requires a sent version preserve the calculation it
 *   showed, so history is read from here rather than recomputed.
 */
export const quoteVersions = sqliteTable(
  "quote_versions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    quoteId: text("quote_id")
      .notNull()
      .references(() => quotes.id),
    versionNumber: integer("version_number").notNull(),
    /**
     * What the client sees this quote called. Seeded from the deal's title and editable while
     * the version is a draft, so the deal's own title — and its description — stay internal.
     * The SQL default exists only so the column could be added; every insert sets it.
     */
    title: text("title").notNull().default("Quote"),
    /**
     * The commercial content a professional quote carries beside its numbers: what is being
     * proposed, when it would happen, and on what terms. All optional, all client-facing, and all
     * owned by the version — PRODUCT.md §8 lists scope, timing, and commercial terms as things a
     * quote defines, and §11 freezes them with the rest of a sent version.
     *
     * Plain text, stored and rendered as written. Nothing here is a document format.
     */
    summary: text("summary"),
    timeline: text("timeline"),
    terms: text("terms"),
    currency: text("currency").$type<CurrencyCode>().notNull(),
    status: text("status").$type<QuoteStatus>().notNull(),
    discountKind: text("discount_kind").$type<AdjustmentKind>(),
    discountValue: integer("discount_value"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
    validUntil: integer("valid_until", { mode: "timestamp_ms" }),
    /**
     * The branding this version was presented with, snapshotted when it was sent — the same idea
     * as the totals below, applied to presentation. A sent version renders from these columns, so
     * changing the workspace's branding afterwards cannot alter what a client already saw.
     */
    brandName: text("brand_name"),
    brandLogoKey: text("brand_logo_key"),
    brandPrimaryColor: text("brand_primary_color"),
    brandAccentColor: text("brand_accent_color"),
    brandTypography: text("brand_typography").$type<BrandTypography>(),
    subtotalMinor: integer("subtotal_minor"),
    discountMinor: integer("discount_minor"),
    netMinor: integer("net_minor"),
    chargesTotalMinor: integer("charges_total_minor"),
    totalMinor: integer("total_minor"),
  },
  (table) => [
    index("quote_versions_workspace_idx").on(table.workspaceId),
    uniqueIndex("quote_versions_number_unique").on(table.quoteId, table.versionNumber),
  ],
);

/**
 * One line on a quote version. Amounts are integers: `unitPriceMinor` in the version's currency
 * minor units, `quantityThousandths` scaled by 1000 so 2.5 hours is 2500.
 *
 * A line may be typed in by hand or copied from a service, and the row is identical either way: no
 * service id, no origin flag. That is the copy-on-use rule made structural — nothing here can be
 * resolved back to a catalog record, so no view can accidentally render today's price onto
 * yesterday's quote.
 *
 * `unit` is the optional label a service brought with it ("hour", "day"). It is copied at that
 * moment like everything else, and is not part of `QuoteItemInput`: editing a line's description,
 * quantity, or price leaves the label it was created with alone.
 */
export const quoteItems = sqliteTable(
  "quote_items",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    quoteVersionId: text("quote_version_id")
      .notNull()
      .references(() => quoteVersions.id),
    position: integer("position").notNull(),
    /**
     * The line's label — what the client reads first. The SQL column is still called
     * `description` because that is what it was created as, before a line had a longer
     * description beside it; the field name here is the one the code should read.
     */
    name: text("description").notNull(),
    /** Optional detail under the label. Copied from a service, editable while the version is a draft. */
    description: text("item_description"),
    quantityThousandths: integer("quantity_thousandths").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    /** Copied from a service when the line came from one; null for a hand-written line. */
    unit: text("unit"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("quote_items_workspace_idx").on(table.workspaceId),
    index("quote_items_version_idx").on(table.quoteVersionId),
  ],
);

/**
 * A tax or fee on a quote version — an amount shown separately from the value of the services,
 * which PRODUCT.md requires stay distinguishable from commercial revenue. `value` is basis points
 * or minor units depending on `kind`.
 *
 * A charge may be typed in by hand or copied from a preset, and the row is identical either way:
 * no preset id, no origin flag. Copy-on-use is structural here for the same reason it is on a
 * line — there is nothing to resolve back to, so no total can be recomputed from today's catalog.
 */
export const quoteCharges = sqliteTable(
  "quote_charges",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    quoteVersionId: text("quote_version_id")
      .notNull()
      .references(() => quoteVersions.id),
    position: integer("position").notNull(),
    label: text("label").notNull(),
    /**
     * What it is commercially (lib/charge-category.ts), on every charge however it was created:
     * a client reading a quote needs to know whether an amount is levied or charged. The SQL
     * default exists only so the column could become non-null on rows written before it was
     * asked for; every insert sets it.
     */
    category: text("category").$type<ChargeCategory>().notNull().default("tax"),
    kind: text("kind").$type<AdjustmentKind>().notNull(),
    value: integer("value").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("quote_charges_workspace_idx").on(table.workspaceId),
    index("quote_charges_version_idx").on(table.quoteVersionId),
  ],
);

/**
 * A revocable client access credential for exactly one quote version.
 *
 * The row *is* the authority: an unauthenticated request presents a token, and the workspace,
 * the deal, and the version it may see are all read from the matching share. Nothing a client
 * sends decides what it can reach.
 *
 * `revokedAt` is what makes access revocable — the row is kept, so a revoked link stays
 * identifiable rather than silently disappearing. Revocation and `quoteVersions.validUntil` are
 * deliberately separate: an expired quote may still be viewable, and a revoked link is not.
 */
export const quoteShares = sqliteTable(
  "quote_shares",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    quoteVersionId: text("quote_version_id")
      .notNull()
      .references(() => quoteVersions.id),
    /** The secret in the client's URL. Unique, so a lookup can only ever match one share. */
    token: text("token").notNull().unique(),
    /**
     * Optional access controls on the link itself, both independent of the document's own
     * lifecycle (PRODUCT.md §7 keeps commercial expiry and access apart):
     *
     * - `expiresAt` stops the link working at a moment the freelancer chose. An expired link is
     *   indistinguishable from one that never existed;
     * - `accessKeyHash` is a `scrypt` hash of a key the client must enter first. The plaintext is
     *   shown once when it is generated and is never stored, so it cannot be recovered — only
     *   replaced. Regenerating writes a new hash, which invalidates every outstanding unlock.
     *
     * Neither may be selected into anything a client or a workspace view returns.
     */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    accessKeyHash: text("access_key_hash"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("quote_shares_workspace_idx").on(table.workspaceId),
    index("quote_shares_version_idx").on(table.quoteVersionId),
  ],
);

/**
 * One decision a client took on one quote version: accepted, rejected, or asked for changes.
 *
 * The version's `status` is its current state; this table is what happened and when, which a
 * status column cannot hold — a client may ask for changes and later accept, and the message
 * they wrote has to survive that. Both are written in the same transaction, so they cannot
 * disagree.
 *
 * `quoteShareId` records which credential was used, which is what makes a decision attributable
 * without a client account.
 */
export const quoteDecisions = sqliteTable(
  "quote_decisions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    quoteVersionId: text("quote_version_id")
      .notNull()
      .references(() => quoteVersions.id),
    quoteShareId: text("quote_share_id")
      .notNull()
      .references(() => quoteShares.id),
    decision: text("decision").$type<ClientDecision>().notNull(),
    /** Required when changes are requested, absent otherwise. Client-written, untrusted text. */
    message: text("message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("quote_decisions_workspace_idx").on(table.workspaceId),
    index("quote_decisions_version_idx").on(table.quoteVersionId),
  ],
);

/**
 * The contract *process* for a deal, and the same shape as `quotes` for the same reason: one per
 * deal (`contracts_deal_unique`), holding identity and history and nothing commercial.
 *
 * PRODUCT.md §11 makes a contract something that follows an accepted quote on a deal that
 * requires one, so a contract row cannot exist without a deal — there is no independent contract
 * in the initial product. Whether the deal was *allowed* to start one is decided when the row is
 * written (`canStartContract`), from the deal and quote as stored.
 */
export const contracts = sqliteTable(
  "contracts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    dealId: text("deal_id")
      .notNull()
      .unique()
      .references(() => deals.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("contracts_workspace_idx").on(table.workspaceId)],
);

/**
 * One revision of a contract: the document the client is eventually asked to sign.
 *
 * `versionNumber` starts at 1 and is unique within the contract, so a version stays historically
 * identifiable. The highest-numbered version is the current one, derived from the history exactly
 * as a quote's is — nothing records "current" separately.
 *
 * `quoteVersionId` is the accepted quote version this contract formalizes, and it is what keeps
 * PRODUCT.md §11's "a contract follows an accepted quote" true of the document rather than only
 * of the moment it was created. It is a reference, not a snapshot, and deliberately so: a sent
 * quote version is already immutable, so copying its title, currency, or totals here would create
 * a second definition of numbers that can never change anyway. The commercial content of the
 * agreement is read through this reference; the contract never writes to it.
 *
 * `title` is what the client will read, and `body` is the agreement text. Both are freelancer
 * input, edited while the version is a draft and frozen thereafter. Nothing interprets `body`:
 * it is stored and rendered as text, not as a document format.
 */
export const contractVersions = sqliteTable(
  "contract_versions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    contractId: text("contract_id")
      .notNull()
      .references(() => contracts.id),
    versionNumber: integer("version_number").notNull(),
    /** The exact accepted quote version this contract formalizes. Never reassigned. */
    quoteVersionId: text("quote_version_id")
      .notNull()
      .references(() => quoteVersions.id),
    title: text("title").notNull(),
    body: text("body").notNull(),
    status: text("status").$type<ContractStatus>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * When this version was sent, written once and never again. It is also what a sent version
     * *is*: the title and body above stop being writable at the same moment, so this column is
     * the record of what the client was given and when.
     */
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
    /** The branding this version was presented with, snapshotted when it was sent. */
    brandName: text("brand_name"),
    brandLogoKey: text("brand_logo_key"),
    brandPrimaryColor: text("brand_primary_color"),
    brandAccentColor: text("brand_accent_color"),
    brandTypography: text("brand_typography").$type<BrandTypography>(),
  },
  (table) => [
    index("contract_versions_workspace_idx").on(table.workspaceId),
    uniqueIndex("contract_versions_number_unique").on(table.contractId, table.versionNumber),
  ],
);

/**
 * A reusable starting point for drafting a contract — PRODUCT.md §5's Contract Template.
 *
 * Deliberately smaller than a quote template, because a contract is smaller: it has a title and a
 * body, and no commercial content of its own. What the agreement is *worth* lives on the accepted
 * quote version the contract formalizes, and a template can neither carry that nor change it —
 * there is no currency, no line, and no amount here to do it with.
 *
 * A template is not a parent: applying one copies its text into a draft version that then owns it,
 * and nothing in a contract points back. §5 asks templates to "reduce repetitive work without
 * becoming a general-purpose legal document builder", which is why the body is plain text with no
 * variables, placeholders, or formatting.
 */
export const contractTemplates = sqliteTable(
  "contract_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** The freelancer's own name for it. Never shown to a client. */
    name: text("name").notNull(),
    /** The client-facing contract title this template proposes. */
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("contract_templates_workspace_idx").on(table.workspaceId)],
);

/**
 * A revocable client access credential for exactly one contract version.
 *
 * The same shape as `quoteShares`, and separate from it on purpose: the row *is* the authority
 * for one document type, and a single shares table would make "which document does this token
 * open" a runtime question instead of a foreign key. A quote token can therefore never resolve to
 * a contract, or the reverse.
 *
 * `revokedAt` is what makes access revocable — the row is kept, so a revoked link stays
 * identifiable. Revocation is an access fact and is deliberately independent of the contract's
 * own lifecycle: revoking a link does not un-send a version, and a signed version is not
 * unreachable because it was signed.
 */
export const contractShares = sqliteTable(
  "contract_shares",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    contractVersionId: text("contract_version_id")
      .notNull()
      .references(() => contractVersions.id),
    /** The secret in the client's URL. Unique, so a lookup can only ever match one share. */
    token: text("token").notNull().unique(),
    /**
     * Optional access controls on the link itself, both independent of the document's own
     * lifecycle (PRODUCT.md §7 keeps commercial expiry and access apart):
     *
     * - `expiresAt` stops the link working at a moment the freelancer chose. An expired link is
     *   indistinguishable from one that never existed;
     * - `accessKeyHash` is a `scrypt` hash of a key the client must enter first. The plaintext is
     *   shown once when it is generated and is never stored, so it cannot be recovered — only
     *   replaced. Regenerating writes a new hash, which invalidates every outstanding unlock.
     *
     * Neither may be selected into anything a client or a workspace view returns.
     */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    accessKeyHash: text("access_key_hash"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("contract_shares_workspace_idx").on(table.workspaceId),
    index("contract_shares_version_idx").on(table.contractVersionId),
  ],
);

/**
 * One in-product signing event: who signed a contract version, when, and through which link.
 *
 * The row is the *event*, not the signature. PRODUCT.md §5 keeps those apart deliberately: the
 * signature is one field of a broader action that also carries the signer's stated identity and
 * their explicit confirmation of this exact version. The version's `signed` status is the current
 * state; this table is what happened, which a status column cannot hold. Both are written in the
 * same transaction, so they cannot disagree.
 *
 * `signerName` and `signerEmail` are what the signer *stated*. Nothing verifies them — there is no
 * account, no OTP, no identity check — and no code may treat them as proof of identity. §16 is
 * explicit that QuoteFlow claims no certified or legally equivalent signing status.
 *
 * `signature` is the typed signature: the smallest input a web form can carry, stored as text and
 * never interpreted. `confirmationStatement` is the exact wording the signer confirmed, copied in
 * at signing time rather than joined from the UI, so re-wording the form later cannot change what
 * a past signer is recorded as having agreed to.
 *
 * `contractShareId` records which credential was used, which is what makes a signature
 * attributable without a client account.
 */
export const contractSignatures = sqliteTable(
  "contract_signatures",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    contractVersionId: text("contract_version_id")
      .notNull()
      .references(() => contractVersions.id),
    contractShareId: text("contract_share_id")
      .notNull()
      .references(() => contractShares.id),
    /** Stated by the signer, never verified. */
    signerName: text("signer_name").notNull(),
    signerEmail: text("signer_email").notNull(),
    /** Typed by the signer. Part of the record, not proof on its own. */
    signature: text("signature").notNull(),
    /** What they were shown and confirmed, as worded at the time. */
    confirmationStatement: text("confirmation_statement").notNull(),
    signedAt: integer("signed_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("contract_signatures_workspace_idx").on(table.workspaceId),
    uniqueIndex("contract_signatures_version_unique").on(table.contractVersionId),
  ],
);

/**
 * One change the client asked for on one contract version.
 *
 * The event, beside the version's `changes_requested` status: the status is the current state,
 * this row is what was said and when. PRODUCT.md §11 is explicit that the client may request
 * changes but never edits the freelancer's document, so this table is the whole of what a client
 * can contribute — free text, stored and never interpreted.
 *
 * `contractShareId` records which credential was used, which is what makes a request attributable
 * without a client account. A request stays attached to the exact version it was made about; a
 * revision answers it with a new version rather than moving it.
 */
export const contractChangeRequests = sqliteTable(
  "contract_change_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    contractVersionId: text("contract_version_id")
      .notNull()
      .references(() => contractVersions.id),
    contractShareId: text("contract_share_id")
      .notNull()
      .references(() => contractShares.id),
    /** Client-written, untrusted text. Required: a request with no message says nothing. */
    message: text("message").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("contract_change_requests_workspace_idx").on(table.workspaceId),
    index("contract_change_requests_version_idx").on(table.contractVersionId),
  ],
);

/**
 * A contract that was signed outside QuoteFlow and returned by the client.
 *
 * This is the third of four things PRODUCT.md keeps apart, and none of them stands in for another:
 * the *version* is the document, `contract_signatures` is an in-product signing event, this row is
 * a returned file awaiting review, and `confirmedAt` is the freelancer's own act of accepting it.
 * §11 is explicit that a manually uploaded contract does not close a deal — only the confirmation
 * does, which is why the two are one nullable column apart and never written together.
 *
 * The row is a record of a submission, not a claim about its contents. Nothing inspects the file:
 * `contentType` is the allowlisted type it was accepted as, `fileName` is the client's own label
 * kept for display only, and `storageKey` is generated by `lib/contract-documents.ts` — a client
 * name never decides a path.
 *
 * `contractShareId` records which credential was used, which is what makes a submission
 * attributable without a client account.
 */
export const contractDocumentSubmissions = sqliteTable(
  "contract_document_submissions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    contractVersionId: text("contract_version_id")
      .notNull()
      .references(() => contractVersions.id),
    contractShareId: text("contract_share_id")
      .notNull()
      .references(() => contractShares.id),
    /** Client-supplied, shown back to the freelancer and used for nothing else. */
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    /** Server-generated; the only thing that ever locates the stored file. */
    storageKey: text("storage_key").notNull(),
    submittedAt: integer("submitted_at", { mode: "timestamp_ms" }).notNull(),
    /** The freelancer's confirmation. Null means "returned, awaiting review". */
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("contract_document_submissions_workspace_idx").on(table.workspaceId),
    index("contract_document_submissions_version_idx").on(table.contractVersionId),
  ],
);

/**
 * Something a client did that the freelancer should see — PRODUCT.md §5's Notification.
 *
 * Deliberately *not* a second source of truth. It records that an event happened, when, and enough
 * to write one sentence and open the right page; what a quote or contract currently *is* stays on
 * the version. Nothing in the product may branch on a row here.
 *
 * `subject` is the client's name as it stood when it happened — a snapshot, so an old notification
 * still reads correctly after a client is renamed, and so rendering one needs no join.
 *
 * `dealId` is the whole of the navigation context. The route is built from it and the kind
 * (`lib/notification-kind.ts`); no URL is stored, so a stored destination cannot be external or
 * `javascript:`.
 *
 * `sourceId` is the id of the row that caused it — a decision, a signature, a change request, a
 * returned document. It is unique per workspace, which is what makes a retried or double-submitted
 * client action produce one notification rather than two.
 *
 * `readAt` belongs to the notification alone. Marking one read changes nothing about a deal.
 */
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text("kind").$type<NotificationKind>().notNull(),
    /** The client's name when it happened. Display only. */
    subject: text("subject").notNull(),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id),
    /** The domain row this came from, and the reason a retry cannot duplicate it. */
    sourceId: text("source_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    readAt: integer("read_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("notifications_workspace_idx").on(table.workspaceId),
    uniqueIndex("notifications_source_unique").on(table.workspaceId, table.sourceId),
  ],
);

export type User = typeof users.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type WorkspaceBranding = typeof workspaceBranding.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type Client = typeof clients.$inferSelect;
export type Service = typeof services.$inferSelect;
export type TaxPreset = typeof taxPresets.$inferSelect;
export type QuoteTemplate = typeof quoteTemplates.$inferSelect;
export type QuoteTemplateItem = typeof quoteTemplateItems.$inferSelect;
export type QuoteTemplateCharge = typeof quoteTemplateCharges.$inferSelect;
export type Deal = typeof deals.$inferSelect;
export type Quote = typeof quotes.$inferSelect;
export type QuoteVersion = typeof quoteVersions.$inferSelect;
export type QuoteShare = typeof quoteShares.$inferSelect;
export type QuoteDecision = typeof quoteDecisions.$inferSelect;
export type QuoteItem = typeof quoteItems.$inferSelect;
export type QuoteCharge = typeof quoteCharges.$inferSelect;
export type Contract = typeof contracts.$inferSelect;
export type ContractVersion = typeof contractVersions.$inferSelect;
export type ContractTemplate = typeof contractTemplates.$inferSelect;
export type ContractShare = typeof contractShares.$inferSelect;
export type ContractSignature = typeof contractSignatures.$inferSelect;
export type ContractChangeRequest = typeof contractChangeRequests.$inferSelect;
export type ContractDocumentSubmission = typeof contractDocumentSubmissions.$inferSelect;
