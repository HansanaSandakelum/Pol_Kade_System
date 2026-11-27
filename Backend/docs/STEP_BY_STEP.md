# GrocerEase POS API — Developer step-by-step guide

For developers working on the backend and for the frontend team integrating with it.
The shop-owner installation guide is the [README](../README.md).

---

## 0. Quick start (development)

```bash
# 1. PostgreSQL 17 — native install, or Docker:
docker run -d --name grocerease-pg -e POSTGRES_PASSWORD=devpass -p 127.0.0.1:15432:5432 postgres:17

# 2. Dependencies
npm install

# 3. .env  (copy and edit; for Docker set PG_DOCKER_CONTAINER so backups run inside the container)
cp .env.example .env
#   NODE_ENV=development
#   DATABASE_URL=postgresql://postgres:devpass@localhost:15432/grocerease?schema=public
#   JWT_SECRET=$(npm run -s gen:secret)
#   PG_DOCKER_CONTAINER=grocerease-pg      # dev only; leave empty and set PG_BIN_PATH on Windows
#   ENABLE_DOCS=true

# 4. Schema + base data (+ optional demo data, ~3 min)
npm run db:migrate
npm run db:seed
npm run db:seed:demo

# 5. Run
npm run dev                 # http://127.0.0.1:5050  — Swagger UI at /docs
```

Tests use a separate database from `.env.test` (its name **must** end in `_test`):

```bash
cp .env .env.test   # then change: NODE_ENV=test, DATABASE_URL=…/grocerease_test, BACKUP_DIR=./backups/test, LOG_LEVEL=silent
npm test            # vitest + supertest + coverage (82 tests)
```

> **Windows note:** Hyper-V/WSL/Docker can reserve TCP port ranges. On the development PC used to
> build this, `5041–5140` (which contains 5050) and `5331–5530` (which contains 5433) were reserved,
> so dev used `PORT=15050` and Postgres on `15432`. The server prints a clear message on `EACCES`.
> See README → Troubleshooting for the `netsh … excludedportrange` fix on shop PCs.

### Useful scripts

| Script | What it does |
|---|---|
| `npm run dev` | watch mode (tsx) |
| `npm run build` / `npm start` | compile to `dist/` and run |
| `npm run db:migrate` | `prisma migrate deploy` (safe, never drops data) |
| `npm run db:migrate:dev` | create a new migration from `schema.prisma` changes |
| `npm run db:seed` / `db:seed:demo` | base data / demo data (demo refuses a non-empty DB) |
| `npm test` | all tests + coverage report (`coverage/index.html`) |
| `npm run lint` / `typecheck` | ESLint / `tsc --noEmit` |
| `npm run gen:secret` | random JWT secret |
| `npm run service:install` / `service:uninstall` | Windows service (Administrator, after `build`) |

---

## 1. Architecture in one page

```
routes.ts ──► route() helper (lib/http.ts) ──► service.ts ──► Prisma / $queryRaw
               │ Zod validation (body/query/params)        │ one transaction (withTx)
               │ authenticate + requirePermission          │ row locks (lib/locks.ts)
               │ OpenAPI registration (Swagger /docs)      │ audit row in the same tx
               │ { data, meta } envelope + Idempotency-Key │ Approvals (manager override)
```

- **`route()`** (`src/lib/http.ts`) replaces the classic controller layer: it does HTTP-only work
  (validate, auth, envelope, docs) and calls the service. Business logic lives only in services.
  Simple master-data tables use the CRUD factory in `src/lib/crud.ts`.
- **Money** = `BIGINT` cents (`bigint` in code, `number` in JSON). **Quantities** = `NUMERIC(14,3)`
  (decimal.js in code, `number` in JSON). Global serializers are in `src/db/prisma.ts`.
- **Business date** = `YYYY-MM-DD` in `settings.locale.timezone` (Asia/Colombo), see `src/lib/dates.ts`.
- **Pure, unit-tested libraries:** `pricing.ts`, `money.ts`, `barcode.ts`, `inventoryMath.ts` (FEFO, WAC),
  `creditMath.ts` (FIFO, aging, status), `cashMath.ts` (expected cash).
- **Stock engine:** `src/modules/inventory/stock.ts` (`deductStock` FEFO, `addStock`, `restoreAllocations`).
  Invariant: `Σ batch.qty_remaining = max(stock_level.qty, 0)` — a GRN first fills a negative balance.

### Data-integrity guarantees

| Guarantee | How |
|---|---|
| One sale per `clientSaleId` | `pg_advisory_xact_lock(hash(clientSaleId))` + unique index + P2002 fallback → `200` with `meta.duplicate` |
| No deadlocks | lock order: `credit_accounts → stock_levels (sorted by product id) → gift_cards → receipt_sequences` |
| Unique receipt numbers | `INSERT … ON CONFLICT DO UPDATE … RETURNING` on `receipt_sequences` (row lock until commit) |
| No credit-limit bypass | `SELECT … FOR UPDATE` on `credit_accounts` before checks |
| Retries | `withTx()` retries 40001 / 40P01 / P2034 up to 3 times |
| Immutable history | DB triggers forbid UPDATE/DELETE on ledgers, payments, movements, audit log; sales/returns/bills can't be deleted |
| No credit for walk-in | DB trigger on `credit_accounts` and `credit_bills` |
| One open session per register | partial unique index |
| Idempotent payments/returns/GRNs | `Idempotency-Key` header → `idempotency_keys` table (24 h) |

---

## 2. Build phases — what exists, how to try it

All examples use bash + curl (Git Bash on Windows works). Set once:

```bash
API=http://127.0.0.1:5050/api/v1
TOKEN=$(curl -s -X POST $API/auth/login -H 'content-type: application/json' \
  -d '{"username":"mala","password":"mala123!","registerId":"TILL-1"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.token')
H="Authorization: Bearer $TOKEN"
```
(`mala` exists after the demo seed; with only the base seed use `admin` / `ChangeMe123!` and change the password first via `POST /auth/change-password`.)

### Phase 1 — Setup, schema, envelope, logging, health, OpenAPI
- Files: `prisma/schema.prisma`, `prisma/migrations/*`, `src/{server,app}.ts`, `src/config/env.ts`,
  `src/db/prisma.ts`, `src/lib/{errors,http,zod,logger,pagination}.ts`, `src/middleware/*`, `src/modules/health`.
- Migrations: `…_init` (all tables), `…_constraints` (checks, partial indexes, triggers), `…_doc_sequences`, `…_credit_bill_voided`.
- Try: `curl $API/health` · open `http://127.0.0.1:5050/docs` (when `ENABLE_DOCS=true`).

### Phase 2 — Auth, users, roles, permissions, overrides, audit, settings
- Files: `src/modules/{auth,users,roles,settings}`, `src/lib/{tokens,override,permissions,audit}.ts`.
- Try:
  ```bash
  curl $API/auth/users-for-login
  curl -X POST $API/auth/login -H 'content-type: application/json' -d '{"userId":"<id>","pin":"1111","registerId":"TILL-1"}'
  curl -X POST $API/auth/verify-pin -H "$H" -H 'content-type: application/json' -d '{"pin":"2222","permission":"sale.void"}'
  curl $API/settings -H "$H"
  curl -X PATCH $API/settings -H "$H" -H 'content-type: application/json' -d '{"tax":{"enabled":true}}'
  ```

### Phase 3 — Outlets, registers, sessions, cash movements, X/Z reports
- Files: `src/modules/sessions`, `src/modules/catalog.routes.ts` (outlets, registers), `src/lib/cashMath.ts`.
- Try:
  ```bash
  curl -X POST $API/register-sessions/open -H "$H" -H 'content-type: application/json' -d '{"openingFloat":500000}'
  curl "$API/register-sessions/current" -H "$H"
  curl -X POST $API/register-sessions/<id>/cash-movement -H "$H" -H 'content-type: application/json' -d '{"type":"in","amount":20000,"reason":"Change"}'
  curl $API/register-sessions/<id>/x-report -H "$H"
  curl -X POST $API/register-sessions/<id>/close -H "$H" -H 'content-type: application/json' -d '{"countedCash":520000}'
  ```

### Phase 4 — Catalog
- Files: `src/modules/{products,promotions}`, `src/modules/catalog.routes.ts`, `src/lib/{barcode,tabular,upload}.ts`.
- Try:
  ```bash
  curl "$API/products?search=rice&pageSize=5" -H "$H"
  curl "$API/products/lookup?barcode=4790000000017" -H "$H"
  curl "$API/products/lookup?barcode=2000001012345" -H "$H"         # scale barcode: PLU 00001, 1.234 kg
  curl "$API/products/lookup-index?since=2026-11-01T00:00:00Z" -H "$H"
  curl -X POST $API/products/bulk-price-update -H "$H" -H 'content-type: application/json' -d '{"categoryId":"<id>","mode":"percent","value":5,"roundToCents":500,"preview":true}'
  curl -X POST "$API/products/import?dryRun=true" -H "$H" -F file=@products.csv
  curl "$API/products/export?format=xlsx" -H "$H" -o products.xlsx
  curl -X POST $API/products/<id>/image -H "$H" -F file=@photo.jpg
  ```
  Import columns: `sku,name,name_si,name_ta,category,brand,unit,barcodes,plu_code,sold_by_weight,cost_price,selling_price,wholesale_price,mrp,tax_class,reorder_level,reorder_qty,track_stock,track_batches,credit_allowed,active`
  — prices in **rupees**, barcodes separated by `|`, pack barcodes as `code*12`.

### Phase 5 — Pricing engine, quote, sales, held bills
- Files: `src/lib/pricing.ts`, `src/modules/sales`.
- Try:
  ```bash
  curl -X POST $API/sales/quote -H "$H" -H 'content-type: application/json' \
    -d '{"lines":[{"productId":"<id>","qty":2}],"paymentMethods":["cash"]}'
  curl -X POST $API/sales -H "$H" -H 'content-type: application/json' -d '{
    "clientSaleId":"0f6c3b1e-2a9d-4c1f-9b7e-111111111111","sessionId":"<session>",
    "lines":[{"productId":"<id>","qty":2}],
    "payments":[{"method":"cash","amount":52000,"tendered":60000}],
    "total":52000 }'
  curl "$API/sales/by-receipt/MAIN-TILL-1-20261119-0001" -H "$H"
  ```

### Phase 6 — Customers, credit, loyalty, gift cards
- Files: `src/modules/{customers,credit,giftCards}`, `src/lib/creditMath.ts`, `src/jobs/creditStatus.job.ts`.
- Try:
  ```bash
  curl -X POST $API/customers/quick-credit -H "$H" -H 'content-type: application/json' -d '{"name":"Sunil","phone":"0771234567"}'
  curl -X POST $API/credit/accounts/<customerId>/payments -H "$H" -H 'Idempotency-Key: pay-001' \
       -H 'content-type: application/json' -d '{"amount":50000,"method":"cash","sessionId":"<session>"}'
  curl $API/credit/accounts/<customerId>/ledger -H "$H"
  curl $API/credit/aging -H "$H"
  curl $API/credit/verify -H "$H"                     # admin
  curl $API/credit/accounts/<customerId>/reminder-text -H "$H"
  ```

### Phase 7 — Returns and voids
- Files: `src/modules/returns/service.ts` (routes in `sales/routes.ts`).
- Try:
  ```bash
  curl -X POST $API/sales/<saleId>/returns -H "$H" -H 'content-type: application/json' \
    -d '{"lines":[{"saleLineId":"<lineId>","qty":1}],"reason":"Damaged","restock":false,"refundMethod":"cash"}'
  curl -X POST $API/sales/<saleId>/void -H "$H" -H 'content-type: application/json' -d '{"reason":"Wrong customer"}'
  ```

### Phase 8 — Inventory
- Files: `src/modules/inventory/{stock,service,routes}.ts`, `src/lib/inventoryMath.ts`.
- Try: `GET /inventory/stock?lowStock=true` · `GET /inventory/batches?expiringWithinDays=14` ·
  `POST /inventory/adjustments` · `POST /inventory/stock-takes` → `PATCH …/:id` (counts) → `POST …/:id/approve` ·
  `POST /inventory/transfers` → `/dispatch` → `/receive`.

### Phase 9 — Suppliers, purchase orders, GRN, supplier returns/payments
- Files: `src/modules/{suppliers,purchaseOrders,grns,supplierReturns}`.
- Try:
  ```bash
  curl $API/purchase-orders/suggest -H "$H"
  curl -X POST $API/grns -H "$H" -H 'content-type: application/json' -d '{"supplierId":"<id>","invoiceNo":"INV-9",
    "lines":[{"productId":"<id>","qty":24,"freeQty":2,"unitCost":21000,"batchNo":"B1","expiryDate":"2027-03-01"}]}'
  curl -X POST $API/suppliers/<id>/payments -H "$H" -H 'content-type: application/json' -d '{"amount":100000,"method":"bank"}'
  ```

### Phase 10 — Expenses
- Files: `src/modules/expenses/routes.ts`. Cash from the drawer: pass `paidFromSessionId` (needs `expenses.cash_out`).

### Phase 11 — Reports + exports
- Files: `src/modules/reports`. Every report accepts `?export=csv|xlsx` (`&section=` picks the CSV sheet).
  ```bash
  curl "$API/reports/dashboard?period=week" -H "$H"
  curl "$API/reports/sales?type=category&measure=gross_profit&groupBy=week&compare=previous_period&from=2026-10-01&to=2026-10-31" -H "$H"
  curl "$API/reports/profit-loss?from=2026-10-01&to=2026-10-31&export=xlsx" -H "$H" -o pnl.xlsx
  ```

### Phase 12 — Backup/restore, maintenance, Windows service, seeds
- Files: `src/modules/backup`, `src/jobs/backup.job.ts`, `src/middleware/maintenance.ts`, `scripts/*`, `prisma/seed*.ts`.
- Try: `POST /backup` · `GET /backup/list` · `GET /backup/<file>` (download) · `POST /backup/restore {"fileName": "…"}`.

---

## 3. Notes for the frontend (additions and decisions)

The frontend master prompt was not available while building this backend, so the contract was
implemented from the endpoint list in the backend prompt (§9). Nothing was renamed or removed. The
decisions below are the ones the UI must know about:

**Responses & errors**
1. `POST /sales` → `201 { data: sale }`. A repeated `clientSaleId` → `200 { data: existingSale, meta: { duplicate: true, code: "DUPLICATE_SALE" } }`.
2. Extra error codes: `CONFLICT` (409, unique/state conflicts), `PASSWORD_CHANGE_REQUIRED` (403, first admin login), `ACCOUNT_LOCKED` (423, 5 wrong PINs).
3. Credit refusals use `CREDIT_BLOCKED` with `details.reason`: `walk_in` (register via quick-credit first), `no_account`, `disabled`, or the block reason. All three credit errors (`CREDIT_BLOCKED`, `CUSTOMER_OVERDUE`, `CREDIT_LIMIT_EXCEEDED`) carry `details.permission = "credit.override"`; `CREDIT_LIMIT_EXCEEDED` also has `balance, limit, available, requested`.
4. `PRICE_MISMATCH.details` = `{ clientTotal, serverTotals: { subtotal, …, total, lines:[{key, productId, unitPrice, lineTotal}] } }`.
5. `VALIDATION_ERROR.details.issues = [{ path, message, … }]`.

**Auth**
6. `registerId` at login accepts the register UUID **or** its code (`"TILL-1"`).
7. Sliding session: when a token is older than 1 h, responses include a fresh token in the `X-Access-Token` header. `POST /auth/refresh` also exists.
8. Added: `POST /auth/change-password`, `GET /roles/permissions`.
9. Manager override: send the token as header `X-Override-Token` **or** `body.overrideToken`. One token covers every permission the approving manager holds, within that one request. It is consumed only if the request succeeds (a failed sale leaves it usable for the retry). `POST /auth/verify-pin` returns `{ overrideToken, expiresAt, approvedBy: {id,name}, permission }`.

**Sales**
10. Line input: `{ productId | misc:{name,price}, qty, barcode?, unitPrice? (override), linePrice? (price-embedded scale), discount?:{type:'percent',value:0–100} | {type:'amount',value:cents}, note? }`. Cart discount has the same shape.
11. Payments: `{ method, amount, tendered?, reference?, giftCardCode?|giftCardId? }`. For cash, `amount` may exceed what is due, or send `tendered`. Stored `sale_payments.amount` for cash = cash handed over; `change` is stored on the row; reports use `amount − change`.
12. `POST /sales/quote` also returns `requiredPermissions`, `missingPermissions`, `creditAllowedTotal`, and the customer's credit snapshot — use it to ask for the manager PIN *before* pressing Pay.
13. Receipt numbers: `MAIN-TILL-1-20261119-0001`; return receipts: `RET-TILL-1-20261119-0001`.
14. `GET /sales/:id` → `customer.credit = { balance, available, creditLimit, dueDate, billAmount, status, … }` for the credit slip.
15. Added: `GET /sales/returns` (list of returns).
16. Return body: `{ lines:[{saleLineId, qty}], reason, restock=true, refundMethod: cash|card|store_credit|credit_account, excessMethod?, sessionId? }`. Response: `{ return, sale }`. A store credit refund creates a voucher; its code is in `return.refundBreakdown[].giftCardCode`.

**Products & catalog**
17. Product responses add `imageUrl`, `taxRateBp`, `effectiveCreditAllowed` (product AND category), `stockOnHand`, `lowStock`.
18. `GET /products/lookup` → `{ product, qty, barcode, source: barcode|scale|sku, linePrice?, valueType? }`.
19. `GET /products/lookup-index` → `{ items, serverTime }`. Pass the previous `serverTime` as `since`; deleted/inactive products come back with `active: false` so the cache can drop them.
20. Promotions: for `type=percent`, `value` is a percent (10 = 10 %); for `amount`, cents off per unit. Responses also give `valuePercent`, `productIds`, `categoryIds`. Customer-group `discountBp` is applied automatically and reported inside `promoDiscount`.

**Credit**
21. `POST /customers/quick-credit` → `{ customer: {..., credit}, existing }` (reuses a customer by phone).
22. Adjustments: `type: debit` creates a bill due in `termDays`; `credit` / `write_off` reduce open bills FIFO (or `billId`). Voided credit sales get the new bill status `voided`.
23. `PATCH /credit/accounts/:customerId` creates the account if the customer has none.

**Settings additions** (all have defaults): `credit.reminderTemplate`, `stock.expiringSoonDays` (30), `backup.afterLastSessionClose` (true), `targets.dailySales / monthlySales` (cents, used by the dashboard).

**Reports**
24. `revenue` in reports is **net of tax** (`line_total − tax_amount`); `tax` is a separate column. Cash rounding is a sale-level amount and is not attributed to products (it is in P&L via sale totals). With tax and rounding disabled (the defaults) the sales report equals Σ sales − Σ returns exactly.

**Not built (outside the §9 endpoint list)**
- A "return without receipt" flow. The `sale.return_no_receipt` permission exists, but returns always need the original sale.

---

## 4. Project layout vs. the prompt

| Prompt | Here | Why |
|---|---|---|
| `controller.ts` per module | `route()` handlers in `routes.ts` | One helper does validation + auth + docs + envelope; services hold all logic |
| `middleware/validate.ts` | inside `lib/http.ts` | validation is part of `route()` |
| `lib/money.ts …` | plus `pricing.ts`, `inventoryMath.ts`, `creditMath.ts`, `cashMath.ts`, `crud.ts`, `tabular.ts` | pure, unit-tested helpers |
| `*.test.ts` next to modules | unit tests in `src/lib/*.test.ts`, integration tests in `tests/` | integration tests share DB helpers |
| Node 24 | `engines: >=22` | developed and tested on Node 22.12; Node 24 LTS recommended for shops |

Coverage (lib + services): ~90 % statements, 82 tests (unit + integration + safety tests).
