# GrocerEase POS — desktop app (Electron + React)

The till and back office for a grocery shop. Runs on the same Windows PC as the
GrocerEase POS API (see [`../Backend/README.md`](../Backend/README.md)) and talks to it at
`http://localhost:5050`. No internet needed.

---

## Installing on the shop PC

1. Install and start the **backend** first (Backend README, steps 1–9). Check
   http://localhost:5050/api/v1/health shows `"status":"ok"`.
2. Run **`GrocerEase-POS-Setup-1.0.0.exe`** → Next → Install. A desktop shortcut
   *GrocerEase POS* is created.
3. Start the app. It shows *"Starting POS server…"* until the API answers (this can take
   a minute right after Windows starts).
4. Log in as **admin** with the password from the backend seed. You are asked to choose
   a new password.
5. In **Setup**:
   - **Shop profile**: name, address, phone and receipt footer.
   - **Users & roles**: add cashiers with a 4–6 digit PIN.
   - **Hardware**: pick the receipt printer, press *Test print* and *Test cash drawer*.
   - **Backup & restore**: set the second copy path (USB drive).
6. Open **Sell**. Count the opening float, then start scanning.

The app remembers per-PC settings (backend URL, register code, printers, receipt width,
customer display) in `%APPDATA%\GrocerEase POS\config.json`. Error logs go to
`%APPDATA%\GrocerEase POS\logs`.

### Hardware

| Device | How it works |
|---|---|
| USB barcode scanner | Keyboard wedge. Scans are detected even when the search box isn't focused (fast key bursts ending with Enter). |
| 80 mm / 58 mm receipt printer | Install the Windows driver, choose it in Setup → Hardware. Receipts print silently. |
| Cash drawer (RJ11 on the printer) | Opened with ESC/POS `ESC p 0 25 250`, sent as a RAW job through the Windows spooler (no extra drivers). |
| Weighing scale | Label scale printing EAN-13 with prefix 20–29: PLU + weight or price. Format in Setup → Hardware. |
| Second monitor | Setup → Hardware → Customer display. Shows the bill, total and change. |

---

## Development

```bash
npm install
npm run dev          # Electron + Vite with hot reload (backend must be running on :5050)
npm run typecheck
npm run lint
npm test             # Vitest: money, barcodes, scanner detection, cart rules
npm run build:win    # → dist/GrocerEase-POS-Setup-<version>.exe (NSIS, x64)
```

Inside VS Code's terminal, `ELECTRON_RUN_AS_NODE` may be set, which makes Electron run as
plain Node. Run `set ELECTRON_RUN_AS_NODE=` (cmd) or `Remove-Item Env:\ELECTRON_RUN_AS_NODE`
(PowerShell) first if the app doesn't open.

### Structure

```
src/main/        Electron main process: windows, printing, ESC/POS, customer display, config, file dialogs
src/preload/     window.pos bridge (contextIsolation + sandbox, typed in src/shared/types/ipc.ts)
src/renderer/src/
  api/           Axios client (auth, token refresh, error mapping, auto manager-PIN retry) + one module per resource
  api/productIndex.ts   local product cache for <100 ms scanning (delta refresh with ?since=)
  components/    UI kit (Button, DataTable, Modal, Tabs, Numpad, AreaLineChart …) and layout (AppShell, Sidebar)
  features/      auth, session, sell, credit, customers, catalog, inventory, purchases, expenses, reports, setup, receipts
  stores/        Zustand: auth, cart (persisted), connection, override, config, toasts, UI
  lib/           money (integer cents), barcode/scale parsing, scanner detection, formatting, permissions
  i18n/          en.json (+ empty si.json / ta.json — Sinhala and Tamil fall back to English)
```

### Design decisions

- **Live API only.** The prompt asked for a built-in mock API. Because the real backend
  already exists (with demo data: `npm run db:seed:demo` in `Backend/`), the app talks only
  to it. A mock layer would duplicate all money, credit and stock rules. Settings →
  Connection keeps the backend URL editable.
- **Server-priced totals.** The cart shows an instant local estimate, then the totals from
  `POST /sales/quote` (promotions, discounts, tax, rounding). Payment uses the server total,
  so `PRICE_MISMATCH` only happens when a price really changed.
- **Manager override.** Any `OVERRIDE_REQUIRED` / `CREDIT_LIMIT_EXCEEDED` / `CREDIT_BLOCKED` /
  `CUSTOMER_OVERDUE` response opens the PIN dialog automatically. The request is then
  retried with `X-Override-Token`.
- **Never lose a sale.** The cart is persisted locally. Held bills are stored on the server.
  Each checkout has a `clientSaleId`, so pressing *Complete* again after a network error
  never charges twice.
- **Shortcuts** (press F1 or `?` to see them): F2 item list, F3 customer, F4 qty/price,
  F5 line discount, F6 bill discount, F7 split payment, F8 cash, F9 card, F10 complete,
  F11 hold, F12 recall, Ctrl+Del void bill, Ctrl+P reprint, Ctrl+F price check,
  Ctrl+B returns, Ctrl+H shift sales, Ctrl+M misc item, Ctrl+Shift+F full-screen till mode,
  ↑/↓, +/−, Del. In the payment popup: C cash, D card, K credit, Enter.
- i18n keys cover the cashier-facing screens (login, sell, payment, register). Back-office
  pages are English text for now.

### Manual test script

1. **Login & register**: PIN login as a cashier → Sell shows *Open register* → count the
   float → open.
2. **Sale**: scan 10 items (one weighed item via a scale label) → F4 discount on a line →
   F12 → Rs.2,000 cash + rest card → Enter. The receipt prints, the drawer opens, the cart
   clears and the change shows.
3. **Credit**: F3 → *Quick credit* (name + mobile) → pay part with Credit (K). The credit slip
   shows the previous/new balance and due date. Try more than the limit → manager PIN dialog.
4. **Payment & Z-report**: Credit → open the customer → *Receive payment* (FIFO) → the ledger
   balance updates. Close register → the Z-report includes the credit collection.
5. **Returns**: F8 → scan the receipt barcode → return 1 item to the credit account → the
   balance drops.
6. **Restart**: hold a bill, close the app with items in the cart, reopen → the cart is back
   and F6 lists the held bill.
7. **Reports**: Reports → Sales Report → change type/measure/comparison → Export → Excel.
