# GrocerEase POS

An offline-first point-of-sale and back-office system for a grocery shop (*pol kade*).
A desktop till app and a local API run on the same Windows PC. Sales, stock, credit and
reports all live in a local PostgreSQL database — **no internet is needed** to trade.

```
┌──────────────────────────────┐   HTTP (localhost:5050)   ┌──────────────────────────┐
│  frontend/  — Electron app   │ ────────────────────────► │  Backend/ — Node API     │
│  React till + back office    │                           │  Express + Prisma        │
│  printer · drawer · scanner  │                           │  PostgreSQL 18 (local)   │
└──────────────────────────────┘                           └──────────────────────────┘
```

---

## Features

| Area | What it does |
|---|---|
| **Sell** | Keyboard-first till: barcode / scale-label scanning, F-key shortcuts, line and bill discounts, hold & recall bills, returns, voids, receipt + credit-slip printing, cash drawer, customer display, full-screen till mode (Ctrl+Shift+F) |
| **Payments** | Cash, card and customer credit (QR, bank transfer and loyalty points are marked *coming soon*) |
| **Shifts** | Open with a float, cash in/out, X-report, close with a counted drawer and Z-report |
| **Credit book** | Quick credit registration, credit limits and terms, bills with due dates, FIFO payments, aging, overdue blocking with manager override |
| **Catalog** | Products, categories, brands, units, tax classes, customer groups, promotions (percent, amount, buy X get Y, multi-buy), CSV/XLSX import/export, bulk price updates |
| **Inventory** | Stock on hand, batches & expiry (FEFO), adjustments, stock takes, transfers, movement history |
| **Purchases** | Reorder suggestions, purchase orders, GRN (goods received) with weighted-average cost, supplier ledger and payments, supplier returns |
| **Customers & expenses** | Customer history and loyalty, shop expenses (optionally paid from the drawer) |
| **Reports** | Home dashboard, sales, inventory, payments, credit, register closures, tax, profit & loss, audit log — all exportable to CSV/XLSX/PDF |
| **Admin** | Users with PIN login, roles & permissions (Admin / Manager / Cashier), manager PIN overrides, nightly backups with USB copy, restore |

Languages: English, with Sinhala and Tamil names on products (UI translations in progress).

---

## Repository layout

```
Backend/     Node.js + TypeScript API (Express, Prisma, PostgreSQL)
  prisma/      schema, migrations, base seed and demo seed
  src/modules/ one folder per area: sales, grns, inventory, credit, reports …
  src/lib/     pure, unit-tested money / pricing / stock / credit maths
  tests/       integration tests (Vitest + Supertest)
  docs/        developer step-by-step guide
frontend/    Electron + React + Vite desktop app
  src/main/      Electron main process (windows, printing, ESC/POS, config)
  src/preload/   the typed window.pos bridge
  src/renderer/  React app: features/, components/, stores/, api/
```

---

## Quick start (development)

**Needs:** Windows 10/11, Node.js 22+ (24 LTS recommended), PostgreSQL 17 or 18.

```bash
# 1. API
cd Backend
npm install
cp .env.example .env        # set DATABASE_URL and JWT_SECRET (npm run gen:secret)
npm run db:migrate
npm run db:seed             # admin / ChangeMe123!  (PIN 9999)
npm run db:seed:demo        # optional: ~200 products, customers and 60 days of sales
npm run dev                 # http://127.0.0.1:5050  (Swagger at /docs with ENABLE_DOCS=true)

# 2. Desktop app (second terminal)
cd frontend
npm install
npm run dev                 # opens the Electron window
```

Check the API at http://localhost:5050/api/v1/health — it should say `"status":"ok"`.

> In VS Code's terminal `ELECTRON_RUN_AS_NODE` may be set and stop Electron from opening.
> Clear it first: `Remove-Item Env:\ELECTRON_RUN_AS_NODE` (PowerShell).

### Useful commands

| Where | Command | What it does |
|---|---|---|
| Backend | `npm test` | Unit + integration tests with coverage (uses a separate `*_test` database from `.env.test`) |
| Backend | `npm run typecheck` / `npm run lint` | Type check / lint |
| Backend | `npm run db:migrate:dev` | Create a migration after changing `schema.prisma` |
| frontend | `npm test` | Vitest: money, barcodes, scanner detection, cart rules |
| frontend | `npm run typecheck` / `npm run lint` | Type check / lint |
| frontend | `npm run build:win` | Build the Windows installer → `frontend/dist/GrocerEase-POS-Setup-<version>.exe` |

---

## Installing in a shop

1. Install PostgreSQL, create the database and install the API as a Windows service —
   see **[Backend/README.md](Backend/README.md)** (steps 1–10, written for shop owners).
2. Run the **GrocerEase POS** installer on the same PC and log in as `admin`
   — see **[frontend/README.md](frontend/README.md)** for first-time setup and hardware
   (receipt printer, cash drawer, scanner, weighing scale, customer display).
3. Set a **secondary backup path** (USB drive) in *Setup → Backups*.

---

## How it works (in short)

- **A sale** is re-priced on the server and saved in one database transaction: stock is
  deducted first-expiry-first-out, cost of goods is recorded per line, any credit part
  becomes a credit bill, and a unique receipt number is issued. A `clientSaleId` makes a
  retried checkout safe — it is never charged twice.
- **A GRN** adds stock as new batches (with expiry), recalculates the weighted-average cost,
  updates purchase-order progress and adds the invoice to the supplier's balance.
- **Money** is stored as integer cents; quantities as `NUMERIC(14,3)`.
- **History is immutable**: database triggers stop ledgers, payments, stock movements and
  the audit log from being edited or deleted.
- **Permissions** are checked on the server; a cashier can borrow a manager's permission
  for one action by entering the manager's PIN, and the override is audited.

More detail: [Backend/docs/STEP_BY_STEP.md](Backend/docs/STEP_BY_STEP.md) (architecture,
endpoints, data-integrity guarantees) and [frontend/README.md](frontend/README.md)
(app structure and design decisions).

---

## Tech stack

| Layer | Tools |
|---|---|
| Desktop | Electron 39, React 18, Vite (electron-vite), Tailwind CSS 3, Radix UI, TanStack Query & Table, Zustand, i18next |
| API | Node.js, Express 5, Zod (+ OpenAPI), Prisma 6, argon2, node-cron, Pino |
| Database | PostgreSQL 18 (17 supported) |
| Tests | Vitest, Supertest |
