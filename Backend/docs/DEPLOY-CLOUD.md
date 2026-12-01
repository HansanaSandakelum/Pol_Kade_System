# Deploying the cloud sync server

The cloud server is **this same Backend**, started with `APP_MODE=cloud`, plus an **empty PostgreSQL
database** of its own. It only receives the shop's data (and gives it back for a restore); it has no POS
screens and no background jobs. How the sync works: [SYNC.md](SYNC.md).

You need:

| | |
|---|---|
| A server | VPS (recommended), or Railway / Render. Vercel: see the note at the end |
| Node.js | 22 or newer |
| PostgreSQL | 15 or newer (18 is what the shop uses), an **empty** database just for the cloud |
| A domain name | e.g. `sync.yourshop.lk` → HTTPS. The shop only talks to the cloud over `https://` |

## Settings (environment variables)

The same variables as [`.env.cloud.example`](../.env.cloud.example). On a server set them in the host's
dashboard, or in a file the service reads.

| Variable | Value |
|---|---|
| `APP_MODE` | `cloud` |
| `NODE_ENV` | `production` |
| `HOST` / `PORT` | `127.0.0.1` / `5070` behind a reverse proxy (VPS). Railway / Render: `0.0.0.0` and their `PORT`. **Never 5060/5061** — web clients refuse those ports |
| `DATABASE_URL` | the cloud database, e.g. `postgresql://grocerease_cloud:PASSWORD@localhost:5432/grocerease_cloud?schema=public` |
| `JWT_SECRET` | random, ≥ 32 characters (`npm run gen:secret`) — required by the app, not used for sync |
| `CLOUD_ADMIN_TOKEN` | random, ≥ 32 characters — lets you create pairing codes over HTTP. Keep it secret |
| `TZ` | `Asia/Colombo` |
| `LOG_LEVEL` / `LOG_DIR` | `info` / a writable folder (logs roll daily, 30 days kept) |
| `ENABLE_DOCS` | `false` |

## Option A — a VPS (Ubuntu 24.04), recommended

About 30 minutes. Cheapest for one shop (≈ $5–12 / month).

```bash
# 1. Node.js 22 and PostgreSQL
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs postgresql

# 2. An empty database + its own user
sudo -u postgres psql -c "CREATE USER grocerease_cloud WITH PASSWORD 'CHANGE_ME';"
sudo -u postgres psql -c "CREATE DATABASE grocerease_cloud OWNER grocerease_cloud;"

# 3. The program (copy the Backend folder, e.g. with git or scp) and build it
cd /opt/grocerease/Backend
npm ci                 # includes the Prisma CLI needed for the migrations
npm run build

# 4. Settings: create /opt/grocerease/Backend/.env  (see the table above)
#    APP_MODE=cloud, NODE_ENV=production, HOST=127.0.0.1, PORT=5070, DATABASE_URL=…, JWT_SECRET=…, CLOUD_ADMIN_TOKEN=…

# 5. Create the tables and prepare the mirror (run again after every update)
node dist/scripts/cloud-migrate.js
```

**6. Keep it running** — `/etc/systemd/system/grocerease-cloud.service`:

```ini
[Unit]
Description=GrocerEase cloud sync server
After=network.target postgresql.service

[Service]
WorkingDirectory=/opt/grocerease/Backend
ExecStart=/usr/bin/node dist/src/server.js
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now grocerease-cloud
```

**7. HTTPS** with Caddy (gets and renews the certificate by itself). Point the domain's DNS `A` record at
the server first, then `/etc/caddy/Caddyfile`:

```
sync.yourshop.lk {
    reverse_proxy 127.0.0.1:5070
}
```

```bash
sudo apt-get install -y caddy && sudo systemctl reload caddy
```

**8. Check:** open `https://sync.yourshop.lk/api/v1/health` → `"mode":"cloud"`, `"db":"ok"`.

Keep PostgreSQL closed to the internet (the default on Ubuntu) and back the cloud database up too — e.g. a
nightly `pg_dump` by cron, or your provider's snapshots.

## Option B — Railway or Render

1. Create a **PostgreSQL** database and a **web service** from your repository, root directory `Backend`.
2. Build command: `npm ci && npm run build`
3. Start command: `node dist/scripts/cloud-migrate.js && node dist/src/server.js`
   (the migrations run before every start — they do nothing when there is nothing new)
4. Variables: the table above, with `HOST=0.0.0.0`; leave `PORT` to the platform; `DATABASE_URL` from
   their database; `LOG_DIR=/tmp/logs`.
5. Add your domain (both platforms give HTTPS), then check `/api/v1/health`.

## Option C — Vercel (not ready yet)

Vercel runs functions, not a server: it needs a small entry file that exports the cloud app, console-only
logging (only `/tmp` is writable) and a PostgreSQL from its marketplace (Neon / Supabase — use the
*pooled* URL for the app and the *direct* URL to run `cloud-migrate`). The sync itself already fits Vercel's
limits (pushes < 3.5 MB, restore pages < 3 MB, no timers on the cloud side). This adapter is **not built
yet** — ask for it if you choose Vercel. Note: Vercel's free plan is for non-commercial use.

## Connect the shop to the new cloud

1. On the server, create a pairing code:
   `node dist/scripts/cloud-pair-code.js` (valid 30 minutes), or over HTTP:
   ```bash
   curl -X POST https://sync.yourshop.lk/api/v1/cloud/pairing-codes \
        -H "Authorization: Bearer <CLOUD_ADMIN_TOKEN>" -H "content-type: application/json" -d '{}'
   ```
2. On the shop PC (admin): **Setup → Cloud sync**.
   - Connected to the mock cloud? **Disconnect** first.
   - Enter `https://sync.yourshop.lk` and the code → **Connect**. A full copy is uploaded straight away.
3. The sidebar shows **Cloud synced**. Done.

**Connect** refuses a cloud that already holds a *different* shop's data, so two shops never mix. To continue
a shop on a new PC, use **Restore** (below).

## When the shop PC breaks — restore from the cloud

1. New PC: install PostgreSQL, the backend and the POS app as usual (Backend README) and log in as `admin`.
2. On the server, create a new pairing code.
3. **Setup → Cloud sync → Restore this PC from the cloud**: the cloud address + the code → confirm.
4. The screen shows the progress. Then everyone logs in with their **usual** user names and passwords — users,
   products, customers, credit, sales history and settings all come back. The old PC is disconnected; the new
   one carries on syncing.

Not in the cloud: product photos (files on the old PC) and this PC's own settings (printer, register code).

## Updating

Always **update the cloud first, then the shop PC**: deploy, `npm ci && npm run build`,
`node dist/scripts/cloud-migrate.js`, restart. A shop that is newer than its cloud is told
*"The cloud server is older than this shop PC — update the cloud server first"* and simply keeps its data
queued until then.
