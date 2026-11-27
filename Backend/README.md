# GrocerEase POS API — Installation guide for the shop PC

This program is the "back office brain" of your till. It keeps all sales, stock, customer credit
and reports in a PostgreSQL database **on the same Windows PC** as the POS app. It works with
**no internet**. The POS app talks to it at `http://localhost:5050`.

> **Tip:** Connect the PC to a **UPS**. If the power fails in the middle of a sale, the sale is
> either fully saved or not saved at all — but a UPS lets you finish the sale and close properly.

---

## What you need

| Item | Version | Where |
|---|---|---|
| Windows | 10 or 11, 64-bit | — |
| PostgreSQL | 18 (17 also works) | https://www.postgresql.org/download/windows/ (download it on any PC with internet, copy the installer on a USB stick) |
| Node.js | 24 LTS (22 also works) | https://nodejs.org (the "LTS" Windows installer `.msi`) |
| This program | folder `grocerease-pos-api` | from your supplier / USB stick |

Total time: about 30–45 minutes.

---

## Step-by-step installation

### Step 1 — Install PostgreSQL 18
1. Run the PostgreSQL installer. Click **Next** on every page and keep the defaults:
   - Port **5432**
   - Components: keep *PostgreSQL Server* and *Command Line Tools* ticked (Stack Builder is not needed).
2. When asked for a **password for the `postgres` user**, choose a strong password and
   **write it down** in your shop's safe book. You need it in step 2.
3. Finish. PostgreSQL now starts automatically with Windows and only listens on this PC.

### Step 2 — Create the database
1. Copy the folder `grocerease-pos-api` to `C:\GrocerEase\grocerease-pos-api`.
2. Open the Start menu, type **PowerShell**, open **Windows PowerShell**.
3. Type these lines (press Enter after each):
   ```powershell
   cd C:\GrocerEase\grocerease-pos-api
   powershell -ExecutionPolicy Bypass -File scripts\create-db.ps1
   ```
4. Type the `postgres` password from step 1 when asked.

   The script creates the database **grocerease**, a limited user **grocerease_app** (it cannot
   change anything outside the shop database) and the settings file **`.env`** with a new random
   secret key. You do not need to remember the new password — it is stored in `.env`.

   The script finds your PostgreSQL version (18, 17 …) by itself. Installed somewhere else?
   Add `-PgBin "D:\PostgreSQL\18\bin"` to the command.

### Step 3 — Install Node.js and build the program
1. Run the Node.js `.msi` installer, keep the defaults.
2. **Close and re-open PowerShell** (so it finds Node), then:
   ```powershell
   cd C:\GrocerEase\grocerease-pos-api
   npm ci
   npm run build
   ```
   `npm ci` needs internet **once** (or use the `node_modules` folder your supplier gave you).

### Step 4 — Check the settings file
Open `C:\GrocerEase\grocerease-pos-api\.env` with Notepad. It should look like this
(the passwords will be different):

```ini
NODE_ENV=production
HOST=127.0.0.1
PORT=5050
TZ=Asia/Colombo
DATABASE_URL=postgresql://grocerease_app:xxxxxxxx@localhost:5432/grocerease?schema=public
JWT_SECRET=a-long-random-text-made-by-the-script
PG_BIN_PATH=C:\Program Files\PostgreSQL\18\bin
BACKUP_DIR=./backups
CORS_ORIGINS=null,file://
```

Never send this file to anyone — it contains your database password.
(If you ever need a new secret: `npm run gen:secret` prints one.)

### Step 5 — Create the tables and the first data
```powershell
npm run db:migrate
npm run db:seed
```
This creates:
- user **admin** — password **`ChangeMe123!`**, PIN **`9999`** (you must choose a new password at first login — also change the PIN in *Users*)
- roles **Admin, Manager, Cashier**, outlet **MAIN**, register **TILL-1**
- the **Walk-in Customer**, default settings, units (pcs, kg, g, l, ml, pack, dozen),
  tax classes (No tax / VAT 18 %, tax is **off** until you switch it on), expense categories.

> Want practice data for training? Only on a **separate training PC**: `npm run db:seed:demo`
> (200 products, 30 customers, 60 days of sales). Never on the live shop database.

### Step 6 — Install it as a Windows service (starts with Windows)
Open PowerShell **as Administrator** (right-click → *Run as administrator*):
```powershell
cd C:\GrocerEase\grocerease-pos-api
npm run service:install
```
A service called **GrocerEase POS API** is created. It starts automatically when Windows starts
and restarts itself if it ever crashes. You can see it in **services.msc**.

### Step 7 — Firewall
Nothing to do. The program only listens on `127.0.0.1` (this PC). Other computers cannot reach it.

### Step 8 — Install the POS app
Run the **GrocerEase POS** installer (`.exe`) on the same PC. It connects to
`http://localhost:5050` by itself.

### Step 9 — Check that everything works
Open a browser on the PC and go to:

**http://localhost:5050/api/v1/health**

You should see `"status":"ok"` and `"db":"ok"`. A warning `BACKUP_STALE` simply means no backup
has been made yet — it disappears after the first backup (step 10).

### Step 10 — Backups (very important)
- A backup is made automatically **every night at 22:00** (and a few seconds after the last
  register is closed for the day) into `C:\GrocerEase\grocerease-pos-api\backups`.
  The last **30** backups are kept.
- **One PC is one point of failure.** Plug in a USB drive (or a second hard disk) and set it as the
  *secondary backup path* in the POS app (**Settings → Backup**), e.g. `E:\GrocerEaseBackups`.
  Every backup is then copied there too. Take the USB drive home once a week.
- Make a first backup now from the POS app (**Settings → Backup → Back up now**).

---

## Updating to a new version
1. Close the day on the till (Z-report) and make a backup (**Settings → Backup → Back up now**).
2. PowerShell **as Administrator**:
   ```powershell
   cd C:\GrocerEase\grocerease-pos-api
   net stop "GrocerEase POS API"
   ```
3. Copy the new program files over the old folder (keep your `.env`, `backups`, `uploads` and `logs` folders).
4. ```powershell
   npm ci
   npm run build
   npm run db:migrate
   net start "GrocerEase POS API"
   ```
5. Check http://localhost:5050/api/v1/health.

## Restoring a backup
Use this only if the database is damaged or you must go back to an earlier day.
**Everything entered after that backup is lost** (a safety copy of the current data is made first).

1. In the POS app: **Settings → Backup → Restore**, pick the file (or upload a `.dump` from your USB drive).
2. While restoring, the till shows a *maintenance* screen. It takes about a minute.
3. When it is done the till works normally again.

Without the POS app (PowerShell, replace the file name):
```powershell
$t = (Invoke-RestMethod -Method Post http://localhost:5050/api/v1/auth/login -ContentType 'application/json' -Body '{"username":"admin","password":"YOUR-PASSWORD"}').data.token
Invoke-RestMethod -Method Post http://localhost:5050/api/v1/backup/restore -Headers @{Authorization="Bearer $t"} -ContentType 'application/json' -Body '{"fileName":"grocerease_20261118_2200.dump"}'
```

## Troubleshooting

| Problem | What to do |
|---|---|
| POS says it cannot connect | Open **services.msc**, find **GrocerEase POS API**, make sure it is *Running* and *Automatic*. Right-click → *Restart*. Also check **postgresql-x64-18** is running. |
| Service starts and stops again | Look at the newest file in `C:\GrocerEase\grocerease-pos-api\logs` (open with Notepad, read the last lines). Most often the database password in `.env` is wrong or PostgreSQL is not running. |
| Log says `Cannot listen on 127.0.0.1:5050 (EACCES)` or `(EADDRINUSE)` | Another program uses port 5050, or Windows (Hyper-V / WSL / Docker) reserved it. Check with `netsh interface ipv4 show excludedportrange protocol=tcp`. If 5050 is inside a range, as Administrator run: `net stop winnat` · `netsh int ipv4 add excludedportrange protocol=tcp startport=5050 numberofports=1` · `net start winnat`, then restart the service. (Or set another `PORT` in `.env` **and** in the POS app settings.) |
| Log says `password authentication failed` | The database password in `.env` is wrong. Re-run `scripts\create-db.ps1` — it sets a new password for `grocerease_app` and prints the `DATABASE_URL=` line to paste into `.env`. Then restart the service. |
| Health shows `BACKUP_STALE` | No successful backup in the last 36 hours. Make one now (**Settings → Backup**). If it fails, check `PG_BIN_PATH` in `.env` points to the folder that contains `pg_dump.exe`. |
| Forgot the admin password | Another Admin can reset it in **Users**. If nobody can log in, contact your supplier (it can be reset from the database). |
| A user is locked after wrong PINs | Wait 5 minutes, or a manager logs in with the password. |

## Good to know
- Money is stored exactly (in cents) — never rounded wrongly.
- Sales, payments, credit ledger and stock movements can **never be edited or deleted** — mistakes are
  corrected with returns, voids or adjustments, and every sensitive action is recorded in the **audit log**.
- Credit is never possible for the *Walk-in Customer* — register the person first (POS: **Credit → Quick register**).
- Business days and reports use Sri Lanka time (Asia/Colombo).

Developers: see [docs/STEP_BY_STEP.md](docs/STEP_BY_STEP.md).
