# Cloud sync (shop → cloud backup)

The shop PC keeps working with or without internet. Whenever internet is available, new and
changed data is sent to a cloud copy of the database; at day end (register close) a sync is forced.
Data only flows **shop → cloud**, so the two copies can never conflict.

| Phase | What | Status |
|---|---|---|
| 1 | Change queue in the shop database (this document) | done |
| 2 | Cloud sync API (`APP_MODE=cloud`), pairing, mock cloud on `127.0.0.1:5070` | done |
| 3 | Sync agent: every 2 min when online, retry, forced sync at day end, `SYNC_STALE` | done |
| 4 | Shop screens: Setup → Cloud sync, sidebar indicator, result on register close | done |
| 5 | Restore from cloud + deployment guide ([DEPLOY-CLOUD.md](DEPLOY-CLOUD.md)) | done |

## Phase 1 — how changes are captured

Migration `20261130020000_sync_change_log` adds:

- **`sync_changes`** — the queue: `seq`, `table_name`, `row_key` (the primary-key columns as JSON),
  `op` (`U` = inserted/updated, `D` = deleted), `changed_at`.
- **`sync_state`** — one row: cloud URL, device id/key, last attempt/success/error, totals.
- **`grocerease_sync_capture()`** — an `AFTER INSERT OR DELETE` and an `AFTER UPDATE` trigger on every
  synced table. It records only the *key*; the row's current state is read when it is sent.
  Updates that change nothing are not recorded. A primary-key change is recorded as delete + insert.
- **`grocerease_sync_install()`** — (re)creates those triggers on every synced table. Safe to run again.
- **`grocerease_sync_queue_all()`** — queues every row of every synced table (first sync, or a full
  re-send to a new cloud), parents before children (foreign-key order).
- **`grocerease_sync_excluded()`** — tables that never leave this PC:
  `idempotency_keys`, `override_tokens`, `held_bills`, `backup_logs` and the two sync tables.

When the migration runs, the whole existing database is queued once, so the first sync uploads everything.

### Adding a table in a later migration

End the migration with:

```sql
SELECT grocerease_sync_install();
```

`tests/sync-queue.test.ts` fails if a table is neither tracked nor listed in `grocerease_sync_excluded()`.
Every table needs a primary key.

### Writes that must not be sent back

Inside a transaction, `SELECT set_config('grocerease.sync_capture', 'off', true);` stops capture for that
transaction (used by "restore from cloud" in phase 5).

## Reading the queue (`src/modules/sync/queue.ts`)

- `readBatch(db, limit)` → `{ seqs, ops }`. Ops are in apply order:
  - `upsert` — carries the row's **current** state as exact JSON text (`to_jsonb`, no precision loss).
    A row changed several times is sent once, at its first position, so parents still come first.
    A row deleted since it was queued is skipped (its delete entry follows).
  - `delete` — keeps its position. Delete-then-recreate with the same key is sent as delete → upsert.
- `ackBatch(db, seqs)` — removes exactly the confirmed entries; anything changed while a batch was
  in flight stays queued.
- `queueFullSnapshot()`, `queueStatus()`, `syncedTables()`.

## Phase 2 — the cloud sync server

The **same code** runs as the cloud server with `APP_MODE=cloud`. It then has only these routes
(no POS routes, no background jobs):

| Route | Auth | What |
|---|---|---|
| `POST /api/v1/cloud/pairing-codes` | `Authorization: Bearer <CLOUD_ADMIN_TOKEN>` | One-time pairing code (default 30 min) |
| `POST /api/v1/sync/pair` | the code | Returns the device id + device key (shown once). Pairing revokes any earlier PC. After 10 wrong codes an address waits 15 min |
| `GET /api/v1/sync/ping` | device key | Connection + key check |
| `POST /api/v1/sync/push` | device key | Applies one batch, all or nothing |
| `GET /api/v1/health` | — | `mode: "cloud"` |

Shop routes (`APP_MODE=shop`, the default): `GET /api/v1/sync/status`, `POST /api/v1/sync/pair` and
`/unpair` (`settings.manage`), `POST /api/v1/sync/now` (send everything waiting).

**Cloud database = a mirror.** `npm run cloud:migrate` applies the normal migrations, then switches off
every user trigger (the shop's append-only / no-delete guards would block a mirror) and makes every foreign
key `DEFERRABLE` (checked once per batch at commit). No superuser rights needed.
**Guards:** a comment on `cloud_devices` marks the cloud database. The cloud refuses to prepare a database
that already holds shop data; a shop server refuses to start on a cloud database.

**Versions:** each push carries the shop's newest migration name; the cloud answers `SCHEMA_MISMATCH`
until it has that migration too. **Update the cloud first, then the shop PC.**

**Errors on the shop:** `CLOUD_UNREACHABLE` (no internet / server down — try later), `SCHEMA_MISMATCH`
(update the cloud), `CLOUD_ERROR` (the cloud refused: wrong code, PC replaced, bad batch). A cloud 401 is
never passed on as `UNAUTHORIZED`, so the POS never logs the cashier out because of the cloud.

### Mock cloud on this PC

1. Create an empty database `grocerease_cloud` (owner `grocerease_app`) in pgAdmin.
2. `.env.cloud` holds the mock server's settings (port 5070, `grocerease_cloud`, its own secrets) — see `.env.cloud.example`.
3. `npm run cloud:migrate` — tables + mirror setup (run again after every update).
4. `npm run cloud:dev` — the cloud server on http://127.0.0.1:5070.
5. `npm run cloud:pair-code` — prints a code such as `NRQN-39W2`; enter it with the address on the shop
   (Setup → Cloud sync in phase 4, or `POST /api/v1/sync/pair` now).

Use the address **http://127.0.0.1:5070** on the shop (the app turns `localhost` into `127.0.0.1`: on some
Windows PCs `localhost` resolves only to IPv6 `::1`, while the mock cloud listens on IPv4). **Never use port
5060/5061** (SIP) or other Fetch "bad ports": web clients refuse them — the cloud server will not start on one.

If Windows reserves port 5070 after a reboot (`netsh interface ipv4 show excludedportrange protocol=tcp`),
change `PORT` in `.env.cloud`.

### Moving to your own server later

No code changes: deploy this backend with `APP_MODE=cloud`, an empty PostgreSQL database and the variables
from `.env.cloud.example`; run `npx tsx scripts/cloud-migrate.ts`; create a code with
`npx tsx scripts/cloud-pair-code.ts` (or the admin route); pair the shop with the new `https://` address.
Pairing queues a full copy, so the new cloud receives everything. Serverless hosts (Vercel): each push is
kept under 3.5 MB, and the cloud holds no timers or background jobs.

## Phase 3 — the automatic agent (`src/jobs/sync.job.ts`)

Runs inside the shop API service, so it keeps syncing while the POS window is closed.

| Situation | Next run |
|---|---|
| Connected, everything sent | every `settings.sync.intervalMinutes` (default **2**, 1–60) |
| A big queue (first upload) | slices of 100 batches, 2 s apart |
| No internet / cloud down (`CLOUD_UNREACHABLE`) | 2 → 4 → 8 → 10 min (max), then back to normal on the first success |
| The cloud refuses (`SCHEMA_MISMATCH`, `CLOUD_ERROR`) — a person must act | every 30 min |
| **Register closed** | immediately (forced day-end sync) |
| **Just paired** | immediately (first full upload) |
| Not connected | nothing to send; the queue is cleared (pairing queues a full copy) |

Only the first failure of a streak is logged, so a day offline does not flood the log.

**"Last success"** = everything that was waiting when that sync **began** reached the cloud. A sale made
during the sync goes next time, so a busy shop still counts as up to date.

**`SYNC_STALE`** — in `GET /api/v1/health` (`warnings`) and `GET /api/v1/sync/status` (`stale: true`):
connected, but nothing reached the cloud for **24 hours** (counted from pairing if no sync ever succeeded).
Not connected is never stale — the cloud is optional. `/health` also reports
`sync: { paired, lastSuccessAt, stale }`; `/sync/status` reports the agent (`nextRunAt`,
`consecutiveFailures`, `lastErrorCode`).

`POST /api/v1/sync/now` runs the agent at once and returns the result or the error; the agent then
continues on its normal schedule.

## Phase 4 — the shop screens (frontend)

- **Setup → Cloud sync** (`settings.manage`; `/setup?section=cloud` opens it directly):
  not connected → cloud address + pairing code → **Connect**; connected → status banner, last synced,
  changes waiting, sent in total, next automatic sync, last error, **Sync now**, **Disconnect**, and the
  sync interval (minutes).
- **Sidebar** (everyone, only once connected): cloud icon + coloured dot + short text —
  green "Cloud synced 2 min ago", blue "Uploading · N changes left", amber "Offline · N changes waiting" /
  "Cloud needs attention", red "Cloud: last sync …" (24 h behind). Hover for the explanation; admins click
  through to Setup.
- **Register close**: after the Z-report the app runs the day-end sync and shows "All of today's data is in
  the cloud" or "No internet right now — sent automatically when the internet is back".
- **Home**: the `SYNC_STALE` health warning in plain words with an "Open cloud sync" button.
- Wording lives in `frontend/src/renderer/src/lib/sync.ts` (`describeSync`, tested in `frontend/tests/sync.test.ts`).

## Phase 5 — restore a PC from the cloud, and deploying

**Restore** (`POST /api/v1/sync/restore`, `backup.manage`; Setup → Cloud sync → *Restore this PC from the cloud*):

1. Refused on a cloud database; a PC with sales must confirm (`replaceExisting`), otherwise `409 needsConfirm`.
2. Pairs in **restore mode** (the old PC's key is revoked) and reads `GET /sync/manifest` (tables in
   foreign-key order + row counts). This PC must already have the cloud's newest migration.
3. Background job, progress in `GET /health → restore` (the app shows it on the maintenance screen):
   safety backup → maintenance on → **one transaction**: empty all synced tables, download each table with
   `GET /sync/export` (key-ordered pages of ≤ 1000 rows / 3 MB) and insert it; `categories` (self-reference)
   in rounds, parents first; sync capture off. Any error rolls everything back — the PC is unchanged and the
   new key is not kept.
4. Saves the connection; the PC continues as the shop and syncs on. Users come from the cloud → everyone logs
   in again. Not restored: product photos (files) and per-PC settings.

**Two shops never mix:** normal pairing sends the shop's outlet ids; a cloud that holds data refuses a shop
with different outlets ("use Restore this PC from the cloud") — without using up the code.

The maintenance pause (`503 MAINTENANCE`) applies to the shop API only; the cloud server never pauses.

**Deploying:** [DEPLOY-CLOUD.md](DEPLOY-CLOUD.md) — VPS + Caddy (recommended), Railway / Render; Vercel needs a
small adapter that is not built yet. Compiled scripts: `node dist/scripts/cloud-migrate.js`,
`node dist/scripts/cloud-pair-code.js` (run in the Backend folder).

## Notes for the next phases

- **Vercel adapter** (if chosen): an entry file exporting `buildApp({ mode: 'cloud' })` and console-only logging.
- **Product photos** are not synced (files, not database rows).
- **Before pairing**, the agent clears the queue every run; pairing queues a fresh full snapshot, so nothing
  is lost and nothing is sent twice.
