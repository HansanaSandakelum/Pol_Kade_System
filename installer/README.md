# One-.exe installer for the shop PC

Goal: the shop owner runs **`GrocerEase-POS-Setup.exe`** → Next → Finish → logs in. Nothing else to install:
the installer carries the POS app, the backend, its own Node.js and its own PostgreSQL, and sets them up
as Windows services. The shop works offline; cloud sync is optional (see `Backend/docs/SYNC.md`).

Development is unchanged — this folder only **packages** the existing code.

| Phase | What | Status |
|---|---|---|
| A | Backend bundle: compiled backend + runtime libraries + Prisma CLI/engines | **done** |
| B | Download Node, PostgreSQL binaries, WinSW, VC++ runtime into `vendor/` (checksums) | **done** |
| C | Setup script: first install / update / uninstall (database, services, `.env`, migrations, seed) | planned |
| D | Installer (electron-builder + NSIS hooks); the app reads `runtime.json`; "Start server" button | planned |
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
