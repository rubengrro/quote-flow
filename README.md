# QuoteFlow

A workspace for freelancers to move a commercial opportunity from proposal to agreement. See
[`PRODUCT.md`](./PRODUCT.md) for what the product is, [`CLAUDE.md`](./CLAUDE.md) for how the code is
meant to be extended, and [`OPERATIONS.md`](./OPERATIONS.md) before deploying it anywhere.

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS v4 · SQLite via Drizzle · Auth.js.

## Setup

```bash
npm install
cp .env.example .env.local        # then fill in AUTH_SECRET
npm run db:migrate
npm run dev
```

Generate `AUTH_SECRET` with:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Open http://localhost:3000 and create an account — signing up creates your personal workspace.

The database is a local SQLite file (`quoteflow.db` by default) and uploads land under `storage/`.
Both, and `.env.local`, are gitignored.

## Deploying

**QuoteFlow is stateful software.** One Node process, one replica, one persistent disk. Serverless
and horizontally scaled deployments are not supported, and a network filesystem for the database is
not supported. [`OPERATIONS.md`](./OPERATIONS.md) is the deployment contract: required paths,
startup order, migrations, backup, restore, integrity verification, and what the proxy in front has
to provide.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm start` | Preflight checks, then the production server |
| `npm run typecheck` | Route typegen, then `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm test` | Node's built-in test runner |
| `npm run db:generate` | Generate a migration after editing `lib/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations |
| `npm run preflight` | Validate environment, paths, and migration state |
| `npm run db:verify` | Check the database and the files it references |
| `npm run backup -- DIR` | Back up the database and both file stores |
| `npm run restore -- DIR --confirm` | Restore from a backup (destructive) |

## What exists today

Clients and deals, each deal belonging to one client with a currency fixed at creation. A quote per
deal with versions: custom line items, lines and taxes copied from reusable services and tax
presets, quote templates, a discount, calculated totals, scope, timing, terms, and a validity date.
Sending freezes a version and snapshots its totals and branding; a revocable client link — optionally
access-key protected and time-limited — shows it. Clients accept, decline, or request changes, and a
revision answers them.

Where a deal requires a contract, an accepted quote can be formalized into one: contract templates,
versions, its own client link, in-product signing, client change requests, and the manual path of
downloading, returning a signed copy, and the freelancer confirming it. Either route wins the deal;
the freelancer alone can mark one lost.

Around all that: reusable services, taxes and fees, quote and contract templates, workspace branding
snapshotted onto sent documents, downloadable quote and contract PDFs, in-app notifications for
client actions, a weekly dashboard, and workspace timezone and default-currency settings.

Not built: email delivery, countersigning and multiple signatories, teams, billing, and analytics
infrastructure.
