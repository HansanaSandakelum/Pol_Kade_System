# One-.exe installer for the shop PC

Goal: the shop owner runs **`GrocerEase-POS-Setup.exe`** → Next → Finish → logs in. Nothing else to install:
the installer carries the POS app, the backend, its own Node.js and its own PostgreSQL, and sets them up
as Windows services. The shop works offline; cloud sync is optional (see `Backend/docs/SYNC.md`).

Development is unchanged — this folder only **packages** the existing code.

| Phase | What | Status |
|---|---|---|
| A | Backend bundle: compiled backend + runtime libraries + Prisma CLI/engines | **done** |
| B | Download Node, PostgreSQL binaries, WinSW, VC++ runtime into `vendor/` (checksums) | planned |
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
