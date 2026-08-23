# Operating QuoteFlow

**QuoteFlow is stateful software.** It keeps everything it cannot recreate in three places on a
local disk. If you deploy it the way you would deploy a stateless web application, it will start,
accept sign-ups, store signed contracts, and lose all of it on the next deploy — with nothing in
any log to say that happened.

This document is the deployment contract for v1. It is deliberately narrow: one process, one disk.

---

## Supported topology

**One Node.js process, one replica, one persistent disk.**

- a single `next start` process;
- the SQLite database on a real block device that survives restarts and redeploys;
- both storage directories on that same device;
- TLS terminated in front of the process;
- a reverse proxy or platform enforcing request-rate and body-size limits.

That is the whole supported shape. It is an intentional MVP architecture, not an accident: at a
freelancer's scale, one process on one disk is simpler to run and to recover than anything with
more parts.

## Unsupported topologies

| Topology | Why it does not work |
| --- | --- |
| **Two or more replicas** | SQLite's WAL needs a shared-memory file (`-shm`) that only works between processes on one machine. Two processes on one volume corrupt it; two processes on two volumes are two different products. |
| **Serverless / ephemeral filesystem** (Vercel functions, Lambda, Cloud Run with no volume) | The database and every uploaded file vanish on redeploy. Because a logo key is snapshotted onto every sent document, losing the logo store breaks historical documents *permanently* — QuoteFlow guarantees a sent quote renders as it was sent, and it cannot keep that promise without the file. |
| **Network filesystem** (NFS, SMB, most "shared volumes") | SQLite's WAL is unsupported on them and their locking is unreliable. This is the one place where "it seems to work" precedes silent corruption. |
| **Rolling / blue-green deploys sharing one volume** | Old and new processes both hold the database open. Stop the old one before starting the new one. |
| **Scaling to zero** | Harmless in itself, but only if the disk is still attached on the next start. |

If you need any of these, that is a persistence and storage migration, and a different piece of
work from this one.

---

## Required persistent paths

Three environment variables, all **absolute paths on the persistent volume**. In production the
application refuses to run without them, and refuses a relative path, because a relative path
resolves against the working directory — which inside a container image is a layer that disappears.

| Variable | Holds | Lost if ephemeral |
| --- | --- | --- |
| `DATABASE_PATH` | The SQLite database file | Every workspace, client, deal, quote, contract, signature, and notification |
| `CONTRACT_UPLOAD_PATH` | Signed contracts clients returned | The evidence a deal was agreed |
| `BRAND_LOGO_PATH` | Uploaded brand logos | The logo on every document already sent — unrecoverable, because sent documents are immutable |

SQLite writes `-wal` and `-shm` files beside the database, so **the directory containing it must be
writable**, not just the file.

A worked example, with the volume mounted at `/data`:

```
/data/quoteflow.db              DATABASE_PATH
/data/contract-documents/       CONTRACT_UPLOAD_PATH
/data/brand-logos/              BRAND_LOGO_PATH
```

Neither storage directory may be inside `public/` or `app/`. Nothing in them is ever served as a
static asset — every file goes out through a route that checks a credential first.

## Required environment

| Variable | Required | Notes |
| --- | --- | --- |
| `AUTH_SECRET` | **Yes** | Signs session cookies **and** share unlock proofs. Refused below 32 characters. Generate with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` |
| `AUTH_TRUST_HOST` or `AUTH_URL` | **Yes**, unless the platform sets the origin | Auth.js refuses an untrusted `Host` in production and sign-in fails with a 500 |
| `DATABASE_PATH` | **Yes** in production | Absolute |
| `CONTRACT_UPLOAD_PATH` | **Yes** in production | Absolute |
| `BRAND_LOGO_PATH` | **Yes** in production | Absolute |
| `NODE_ENV` | Set by `next start` | Leave it alone. Setting it to anything but `production` disables the path rules above |

### What changing `AUTH_SECRET` invalidates

Both things it signs, at once:

- **every session** — everyone is signed out and signs in again;
- **every outstanding share unlock** — a client who had entered an access key is asked for it again.

It invalidates **no share link**, revokes nothing, and destroys no data. Access keys themselves are
stored as `scrypt` hashes and are unaffected. Rotating it is safe; doing it during business hours is
merely inconvenient.

---

## Startup procedure

In this order, every time:

1. **Persistent storage available.** The volume is mounted and writable before the process starts.
2. **Environment validated.** `npm run preflight` — checks the secret, resolves all three paths,
   creates and write-tests the storage directories, and confirms migrations are current. It exits
   non-zero with a sentence per problem. `npm start` runs it automatically.
3. **Migrations applied.** `npm run db:migrate`, as an explicit deployment step, with the
   application stopped. See below.
4. **Application starts.** `npm start`.

```bash
npm ci --omit=dev
npm run build
npm run db:migrate     # explicit step, app not running
npm start              # preflight, then next start
```

## Migration procedure

```bash
npm run db:migrate
```

Applies the migrations committed under `drizzle/` using the runtime driver, so it works against a
production install with dev dependencies omitted. It is idempotent: running it twice applies
nothing the second time.

- **Nothing migrates automatically.** Not on boot, not per request, not from application code. A
  migration that ran on boot would be a schema change racing a live database the moment anyone
  tried a second replica.
- **`npm run db:generate` is a development command.** It uses `drizzle-kit` to *author* a migration
  from `lib/db/schema.ts`, and `drizzle-kit` is a dev dependency on purpose.
- **Take a backup before migrating.** A migration is the one routine operation that rewrites the
  schema, and SQLite has no transactional DDL rollback you can rely on across a whole migration set.

---

## Backup procedure

```bash
npm run backup -- /backups/quoteflow-$(date +%Y%m%dT%H%M%S)
```

**The application may keep running.** The database is copied with SQLite's own online backup API,
which produces a consistent snapshot including everything currently in the write-ahead log.

> Do **not** back up by copying `quoteflow.db` with `cp` while the server is running. That captures
> a main file whose recent commits are still in the `-wal`, and restoring it silently loses them.
> This is the single most likely way to end up with a backup that looks fine and is not.

The backup directory contains exactly:

```
database.db            a self-contained SQLite database (WAL folded in)
contract-documents/    every returned signed contract
brand-logos/           every uploaded logo
manifest.json          when, from where, migration state, counts, database digest
```

The script refuses to write inside any live path, refuses a destination that already has files in
it, and verifies what it just wrote before reporting success.

### Consistency, and its limits

The database snapshot is taken **first**, then the files are copied. A file is always written before
the row that references it, so **anything the snapshot references was already on disk and will be
copied — a backup never contains a dangling reference.**

The reverse can happen and is harmless: a file uploaded during the copy lands in the backup without
a row. `verify` reports it as an unreferenced file, and it costs disk rather than correctness.

**These three are one logical backup set.** A database restored without its files has contract rows
whose documents are gone; files restored without their database are bytes nobody can reach. Keep,
ship, and expire them together.

### What is not implemented here, on purpose

Scheduling, retention, off-site copies, and encryption at rest. Running the command on a timer,
keeping N of them, and getting them off the machine is the operator's job — a backup that never
leaves the disk it is backing up protects against corruption but not against losing the disk.

## Restore procedure

**Restoration is destructive. Stop the application first** — it holds an open connection to the
database being replaced, and what it would then read and write is undefined.

```bash
# 1. see what would happen; changes nothing
npm run restore -- /backups/quoteflow-20260823T090000

# 2. stop the application, then:
npm run restore -- /backups/quoteflow-20260823T090000 --confirm

# 3. start the application
npm start
```

Three things make an accident hard:

1. **Nothing happens without `--confirm`.** The dry run prints exactly which paths would be replaced.
2. **The backup is verified before anything live is touched.** A corrupt or partial backup is
   refused rather than swapped in.
3. **The current state is moved aside, never deleted** — to `<path>.superseded-<timestamp>`, and the
   database's `-wal` and `-shm` go with it, because leaving them beside a restored file is how a
   "successful" restore ends up serving a mixture of the two.

Deleting the superseded copies is left to you. The scripts never remove anything the product cannot
recreate.

## Integrity verification

```bash
npm run db:verify                      # the live set
npm run db:verify -- --from /backups/… # a backup
```

Checks, and exits non-zero if any of them fail:

- SQLite `integrity_check`;
- `foreign_key_check`;
- migration state against the migrations committed in this repository;
- every returned signed contract the database references exists on disk;
- every brand logo referenced by workspace branding *or by a sent quote or contract version* exists
  on disk.

It **reports and never repairs.** A missing signed contract is a fact that needs a decision — is it
in an older backup, can the client resend it, should the row stay for the record — and this script
does not have the information to make it. Unreferenced files are reported as a note, not a failure:
they are what a crash between writing bytes and committing a row leaves behind, and they cost disk
rather than correctness.

Run it after every backup (the backup script does this itself), after every restore, and after any
incident.

---

## What the deployment must provide

The application cannot enforce these for itself. They are real requirements, written down rather
than faked with a local substitute that would stop being true on the first real deployment.

### TLS and HSTS

Terminate TLS in front of the process, redirect HTTP to HTTPS, and set
`Strict-Transport-Security` **there**.

The application sets framing, referrer, sniffing, and permissions headers itself, and deliberately
does not send HSTS: it cannot know whether it is reachable over plain HTTP, and sending it from a
process that is would pin browsers to a scheme that does not answer.

Referrer policy matters more than usual here: **a share token is the credential and it lives in the
URL path.**

### Rate limiting at the edge

Four unauthenticated endpoints do deliberately expensive or storage-consuming work:

| Endpoint | Cost per request |
| --- | --- |
| `POST /sign-in` | one `scrypt` derivation, for any address |
| `POST /sign-up` | one `scrypt` derivation, plus a user and a workspace row |
| the share unlock action | one `scrypt` derivation on any key-protected link |
| the signed-copy upload | up to 6MB of body, up to 10 stored files per contract version |

Set per-IP request-rate and body-size limits at the proxy or platform.

**This is not implemented in the application, and should not be.** An in-memory limiter would count
per process. Today that happens to be one process, so it would appear to work — and it would keep
appearing to work right up until someone added a second replica or restarted during an attack, at
which point it would be a guarantee the product had stopped providing without telling anyone. A
control that is only correct because of a constraint documented somewhere else is worse than no
control, because it stops anyone looking for a real one. It also does not belong in the domain: the
question "how many requests has this IP made" is about the deployment, not about quotes.

The access key's 80 bits defeat *guessing*. They say nothing about the cost of **answering** a
guess, which is paid on our side per attempt regardless of whether the guess is right.

### Request body size

Server Actions accept 6MB so a 5MB signed contract fits. That ceiling applies to every action,
including the unauthenticated ones. Cap request bodies at the proxy as well.

### Proxy headers

Server Actions reject any request whose `Origin` does not match `Host` or `X-Forwarded-Host`. A
proxy that rewrites `Host` without setting `X-Forwarded-Host` breaks every form in the product.

### Backups

Nothing in this repository schedules a backup, keeps old ones, or copies them anywhere. Running
`npm run backup`, retaining what it produces, moving it off the machine, and **rehearsing a
restore** are all yours.

An untested backup is a hypothesis. `npm run db:verify -- --from <backup>` tests the artefact; only
an actual restore tests the procedure.

---

## Operational reference

| Command | What it does |
| --- | --- |
| `npm run preflight` | Validate secret, paths, storage writability, migration state |
| `npm run db:migrate` | Apply committed migrations (idempotent, explicit deploy step) |
| `npm run db:verify` | Check the live persistence set |
| `npm run db:verify -- --from DIR` | Check a backup |
| `npm run backup -- DIR` | Back up database + both stores into a new directory |
| `npm run restore -- DIR` | Dry run: show what a restore would replace |
| `npm run restore -- DIR --confirm` | Restore (destructive; stop the app first) |
| `npm start` | Preflight, then start the server |
