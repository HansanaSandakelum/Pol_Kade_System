# Shop PC test — GrocerEase POS installer (phase E)

Tick each box. If a step fails, stop and collect the files in **"If something goes wrong"** at the end.

You need: `GrocerEase-POS-Setup-1.0.0.exe` (from `frontend\dist\`, ≈ 224 MB) on a USB stick, and a Windows account
with **Administrator** rights on the shop PC.

---

## 0. Before you start

- [ ] Windows 10 or 11, **64-bit** (Settings → System → About → "System type")
- [ ] At least 2 GB free on drive C:
- [ ] **Is the old manual setup on this PC** (PostgreSQL + backend installed by hand, used for real sales)?
  - If yes: open the old app → **Setup → Backup & restore → Back up now → Save copy** to the USB stick.
    The new installer makes its **own new database** — the old data does not move by itself (step 9 moves it).
  - The old setup can stay installed during the test: the new one picks other ports (e.g. 5150) and has its own
    services and data folder.
- [ ] Write down the time — the install should take about 1–3 minutes.

## 1. Install

- [ ] Double-click the `.exe`. Windows may say **"Windows protected your PC"** (unsigned app) → **More info → Run anyway**
- [ ] Allow the Administrator prompt (UAC)
- [ ] Keep the default folder → **Install**
- [ ] While installing, click **Show details**: you should see lines like
      `OK database created`, `OK 9 migration(s) applied`, and at the end **`Shop server ready.`**
- [ ] The installer finishes and opens GrocerEase POS

**Check the services:** press `Win + R`, type `services.msc`, Enter:

- [ ] **GrocerEase POS Database** — Status *Running*, Startup type *Automatic*
- [ ] **GrocerEase POS API** — Status *Running*, Startup type *Automatic*

**Check the server address:** open `C:\ProgramData\GrocerEase\runtime.json` with Notepad and note `apiUrl`
(e.g. `http://127.0.0.1:5050`). In a browser open `<apiUrl>/api/v1/health`:

- [ ] shows `"status":"ok"` and `"db":"ok"`

## 2. Use it

- [ ] Log in: **admin** / **ChangeMe123!** → you must choose a new password → log in again
- [ ] Setup → Shop profile: your shop name → Save
- [ ] Add a product and a customer (credit)
- [ ] Open the register, sell for **cash**, sell on **credit** to the customer
- [ ] Receipt prints (if a printer is connected)
- [ ] Setup → Backup & restore → **Back up now** → a new line appears in the list

## 3. Restart the PC

- [ ] Restart Windows. **Do not open the app** for 1 minute after logging in
- [ ] services.msc: both GrocerEase services are *Running* (they started by themselves)
- [ ] Open the app: it logs in normally, the sales from step 2 are there

## 4. "Start server" button

- [ ] Open **Command Prompt as Administrator** and run: `net stop GrocerEaseAPI`
- [ ] Open the app (if it was open, close and reopen it). Wait about 1 minute → **"POS server is not running"**,
      with *Database: running · API: stopped*
- [ ] Click **Start server** → after a few seconds the app continues to the login screen
- [ ] Optional, if the PC has a normal (non-admin) Windows user: repeat this step logged in as that user —
      **Start server** must work without an Administrator prompt

## 5. Power cut (optional, recommended)

- [ ] Make a sale, wait 10 seconds, then switch the PC off at the power button (hold it) or pull the plug
- [ ] Switch on, log in to Windows, open the app → it works and the sale is there

## 6. Cloud sync (optional — only if your cloud server is ready)

- [ ] Setup → Cloud sync → cloud address + pairing code → **Connect** → the sidebar shows *Cloud synced*

## 7. Update (install a newer version over it)

You need an installer with a higher version number (ask for a 1.0.1 test build).

- [ ] Run the new `.exe` → Install → it ends with `Shop server ready.`
- [ ] Log in with **your** password (not ChangeMe123!) → the products, customers and sales are still there
- [ ] Setup → Backup & restore: a backup named `grocerease_…_pre_update.dump` appeared (made before the update)

## 8. Uninstall and reinstall

- [ ] Settings → Apps → **GrocerEase POS** → Uninstall
- [ ] It asks **"Also DELETE all shop data on this PC?"** → choose **No**
- [ ] services.msc: both GrocerEase services are **gone**
- [ ] The folder `C:\ProgramData\GrocerEase` is **still there**
- [ ] Install the `.exe` again → log in with **your** password → all data is still there

## 9. Move the old data (only if step 0 found the old manual setup)

- [ ] New app → Setup → Backup & restore → **Restore from file…** → the backup from step 0 → confirm twice
- [ ] Log in with the **old** user names and passwords → the old sales, customers and credit are there
- [ ] When everything works: stop using the old setup (its PostgreSQL and service can be uninstalled later)

## 10. When you are done testing

- Keep it as the real installation, or uninstall and answer **Yes** twice to delete the test data.

---

## If something goes wrong

Take a photo or screenshot of the message, and copy these files from the shop PC (they contain **no passwords**):

| File | What |
|---|---|
| `C:\ProgramData\GrocerEase\logs\setup.log` | everything the installer's setup did |
| `C:\ProgramData\GrocerEase\logs\setup-error.txt` | the reason, if the setup failed |
| `C:\ProgramData\GrocerEase\logs\service\*.log` | the API service |
| `C:\ProgramData\GrocerEase\logs\api.*.log` | the API itself |
| `C:\ProgramData\GrocerEase\pgdata\log\*.log` | the database |

**Do not send** `C:\ProgramData\GrocerEase\.env` or `secrets.json` — they contain the passwords.

Quick state check in **Command Prompt as Administrator**:

```
"C:\Program Files\GrocerEase POS\resources\server\node\node.exe" "C:\Program Files\GrocerEase POS\resources\server\setup\setup.mjs" status
```
