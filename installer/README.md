# One-.exe installer for the shop PC

Goal: the shop owner runs **`GrocerEase-POS-Setup.exe`** → Next → Finish → logs in. Nothing else to install:
the installer carries the POS app, the backend, its own Node.js and its own PostgreSQL, and sets them up
as Windows services. The shop works offline; cloud sync is optional (see `Backend/docs/SYNC.md`).

Development is unchanged — this folder only **packages** the existing code.

| Phase | What | Status |
|---|---|---|
| A | Backend bundle: compiled backend + runtime libraries + Prisma CLI/engines | **done** |
| B | Download Node, PostgreSQL binaries, WinSW, VC++ runtime into `vendor/` (checksums) | **done** |
| C | Setup script: first install / update / uninstall (database, services, `.env`, migrations, seed) | **done** (services: tested in E) |
| D | Installer (electron-builder + NSIS hooks); the app reads `runtime.json`; "Start server" button | **done** (install itself: tested in E) |
| E | Test on a clean Windows PC / virtual machine (checklist) | planned |
| F | Docs: 1-page shop install guide + how to build the installer | planned |

## Phase A — backend bundle

```
node installer/scripts/build-backend.mjs
```

Builds **`installer/staging/backend/`** (≈ 180 MB, git-ignored):

| | |
|---|---|
| `dist/` | compiled backend: `src/` (API), `scripts/` (cloud tools), `prisma/seed.js` — no tests, no source maps |
| `prisma/` | `schema.prisma` + all migrations — the setup runs `migrate deploy` on the shop PC |
| `node_modules/` | runtime libraries only, incl. the Prisma CLI (`prisma` is a runtime dependency: migrations run on the shop PC) |
| `package.json` | runtime manifest (the version is shown by `/health`) |
| `bundle.json` | version, newest migration, and the two Prisma engine files to use |

Trimmed on purpose: TypeScript, Prisma's download cache and duplicate engines, WebAssembly engines for other
databases, non-Windows `argon2` builds, `.map` / `.md` / `.d.ts` files.

**Prisma never downloads anything on the shop PC.** Run the bundle with:

```
PRISMA_QUERY_ENGINE_LIBRARY = <bundle>\node_modules\.prisma\client\query_engine-windows.dll.node
PRISMA_SCHEMA_ENGINE_BINARY = <bundle>\node_modules\@prisma\engines\schema-engine-windows.exe
```

(paths from `bundle.json → engines`; the setup script in phase C sets them).

The bundle lives outside `Backend/` on purpose: Node looks for missing libraries in parent folders, so a test
inside `Backend/` could quietly use the development `node_modules`.

### Check that it runs on its own

```
node installer/scripts/check-backend.mjs --database-url <url of an EMPTY database>
node installer/scripts/check-backend.mjs --database-url <...>_test --reset     # test databases only
```

From the bundle only, with Prisma downloads blocked (dead mirror): all migrations from zero → starter data →
the API starts → `/health` → admin logs in and changes the first password (argon2) → settings, products,
customers, cloud sync status, dashboard → a product photo is resized (sharp) → a log file is written.

Needs internet on the **build** PC the first time (`npm ci`); the shop PC never does.

## Phase B — third-party runtimes

```
node installer/scripts/fetch-vendor.mjs          # download (cached) → verify checksums → unpack into installer/vendor/
node installer/scripts/check-vendor.mjs          # prove they work together (nothing installed on this PC is used)
```

[`vendor.json`](vendor.json) lists every file with its **sha256** — commit it. A download that does not match is
deleted and the build stops. To change a version: edit the URL, remove the `sha256`, run
`fetch-vendor.mjs --pin`, review, commit.

| In `installer/vendor/` (git-ignored) | Version | Size | Verified by |
|---|---|---|---|
| `node/node.exe` | Node.js 22.23.5 (LTS, security release) | 83 MB | official `SHASUMS256.txt` + pinned sha256 + OpenJS Foundation signature |
| `pgsql/` (`bin`, `lib`, `share`) | PostgreSQL 18.7 (EnterpriseDB ZIP build -2) | 114 MB (from a 390 MB ZIP: no pgAdmin, docs, headers, debug symbols) | pinned sha256 + EnterpriseDB signature |
| `winsw/WinSW.exe` | WinSW 2.12.0, .NET Framework build (Windows 10/11 have .NET 4.8) | 0.6 MB | pinned sha256 (the upstream file is unsigned) |
| `vcredist/vc_redist.x64.exe` | Microsoft Visual C++ runtime (needed by PostgreSQL) | 24 MB | sha256 in Microsoft's download address + Microsoft signature |

`check-vendor.mjs` checks the signatures, runs WinSW, starts a **throw-away PostgreSQL** from `vendor/pgsql`
(UTF-8, ICU sorting, passwords required, 127.0.0.1 only), then runs the whole backend check
(`check-backend.mjs`) with **`vendor/node/node.exe`** and a **backup made by `vendor/pgsql/bin/pg_dump.exe`**,
and deletes everything again. `check-backend.mjs` takes `--node <node.exe>` and `--pg-bin <folder>` for this.

### Lessons for phase C (setup script)

- **`pg_ctl start` must run with no output pipes** (`stdio: 'ignore'` + `-l logfile`). On Windows the server
  inherits pg_ctl's output handles and keeps them open, so a caller reading them waits forever.
- **Sorting: ICU, not the Windows language.** `initdb -E UTF8 --locale-provider=icu --icu-locale=und --locale=C`
  sorts the same on every PC (`apple Banana zebra ஆப்பிள் ඇපල්`). The development databases use the Windows
  setting (`English_United States.1252`), which differs between PCs and does not know Sinhala / Tamil.
- **WinSW needs its XML next to it** (`WinSW.exe` + `WinSW.xml`, same name) even for `version` / `status`.
- Non-ASCII text passed on a Windows command line turns into `?` — use files, environment variables or SQL
  `U&''` escapes.

## Phase C — the shop setup ([`setup/setup.mjs`](setup/setup.mjs))

Run by the installer with the bundled Node, from the installed program folder:

```
node.exe setup\setup.mjs install      first install AND update (safe to run again)
node.exe setup\setup.mjs stop         before the installer replaces program files
node.exe setup\setup.mjs start
node.exe setup\setup.mjs status
node.exe setup\setup.mjs uninstall [--delete-data]     keeps the data unless --delete-data
   options: --server <program folder with backend\ node\ pgsql\ winsw\ vcredist\>   (default: the folder above setup\)
            --data <data folder>   (default %ProgramData%\GrocerEase)
            --no-services          test mode: no Windows services, no admin rights
```

Exit code 0 = done, 1 = failed (the last line says why: `✖ SETUP FAILED: …`), 2 = wrong command.
Everything is logged to `<data>\logs\setup.log` — never a password or secret.

**install**, step by step:

| | |
|---|---|
| 1 | Microsoft VC++ runtime installed if missing (checked by actually starting `postgres -V`) |
| 2 | Free ports on 127.0.0.1: database 5433…, API 5050 / 5150 / 5250 … — skips ports in use, reserved by Windows, or blocked for web clients. Kept on update |
| 3 | First time: database cluster with random passwords (`secrets.json`), UTF-8, ICU sorting, `listen_addresses = 127.0.0.1` |
| 4 | Service **GrocerEase POS Database** (`GrocerEaseDatabase`, PostgreSQL via `pg_ctl register`, account Network Service, automatic, restarts after a crash). Re-registered if the program folder moved |
| 5 | App user + database; `.env` written — **`JWT_SECRET` and `PIN_PEPPER` are never changed on update** (a new PIN secret would break every PIN) |
| 6 | Update: the API service is stopped and **`grocerease_<date>_<time>_pre_update.dump`** is made before the tables change (listed in Setup → Backup & restore) |
| 7 | `prisma migrate deploy` + the idempotent starter data (admin `ChangeMe123!` with forced change, roles, walk-in customer, settings) |
| 8 | `runtime.json` (ports — the app reads it); service **GrocerEase POS API** (`GrocerEaseAPI`, WinSW: bundled `node.exe` + backend, depends on the database, automatic, restarts after a crash, logs in `<data>\logs\service`); `/health` must answer `ok` |

**Data folder** (`%ProgramData%\GrocerEase`, kept on uninstall):

| | |
|---|---|
| `pgdata\` | the database (Network Service has full access) |
| `backups\`, `uploads\`, `logs\` | backups, product photos, logs |
| `.env`, `secrets.json` | settings and passwords — **SYSTEM and Administrators only** |
| `runtime.json` | ports and versions — the only file ordinary Windows users may read |
| `service\` | the API's WinSW copy + XML |

Permissions use language-neutral SIDs (names like "NETWORK SERVICE" are translated on non-English Windows).
The API service runs as LocalSystem so it can write backups to a USB drive the owner chooses.

### Check (test mode, this PC)

```
installer\vendor\node\node.exe installer\scripts\check-setup.mjs
```

A program folder made of junctions to `staging\` + `vendor\` (no copying), then the whole life cycle: install with
ports 5050 and 5433 deliberately taken (→ 5150 / 5434) → admin logs in, changes the password, adds a customer (the API
run exactly as the WinSW XML says) → install again = update (backup first; secrets, ports, data kept) → status →
uninstall (data kept) → install again (same users) → uninstall `--delete-data`. Also checked: no secret in the log,
the WinSW XML is valid, services mode refuses without Administrator rights before changing anything.

## Phase D — the installer

```
node installer/scripts/build-installer.mjs          backend bundle → runtimes (verified) → app + installer
node installer/scripts/build-installer.mjs --reuse  keep the existing backend bundle
```

Output: **`frontend/dist/GrocerEase-POS-Setup-<version>.exe`** (and `frontend/dist/win-unpacked/` to look inside).
The script stops if the packaged `resources\server\` is missing anything.

**What is packed** ([`frontend/electron-builder.yml`](../frontend/electron-builder.yml) → `extraResources`):
`resources\server\{backend, node, pgsql, winsw, vcredist, setup}` next to the app.

**Installer hooks** ([`frontend/build/installer.nsh`](../frontend/build/installer.nsh)):

| When | What |
|---|---|
| After the files are copied (first install and every update) | `setup.mjs install --plain` — output in the installer's details. If it fails: a message with the reason (first line of `logs\setup-error.txt`) and the log path; the installation is marked failed; the data is safe |
| Update — the old version's uninstall (electron-builder runs it in "updated" mode) | `net stop` both services, **before** the old files are removed (they lock `node.exe`, `postgres.exe`) — nothing else |
| Uninstall | asks *"Also DELETE all shop data?"* — **No is the default**, and a second "Are you sure?" follows a Yes. Then `setup.mjs uninstall [--delete-data]`. If that fails, the services are removed with `sc delete` so none points at deleted files. Silent uninstall keeps the data |

electron-builder's `customUnInstall` runs *after* the program files are deleted, so the uninstall work is in
`customRemoveFiles` (which runs before), followed by electron-builder's own file removal, unchanged.
Cancelling the installer changes nothing: no service is stopped before **Install** is pressed.

**The app**

- Reads **`%ProgramData%\GrocerEase\runtime.json` → `apiUrl`** (the port the setup chose) instead of assuming 5050 —
  unless someone types another server address in Settings → Connection; **Reset to default** brings the installer's
  address back. Main process: `src/main/services/server.ts`, `configStore.ts`.
- **"POS server is not running"** screen: shows the state of both services and a **Start server** button. Signed-in
  Windows users may start (only start, not stop or change) the two services — the setup grants this
  (`(A;;CCLCSWRPLORC;;;AU)`), so there is no admin prompt.
