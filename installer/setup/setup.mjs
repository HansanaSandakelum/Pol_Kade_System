#!/usr/bin/env node
/**
 * GrocerEase POS — shop PC setup. The installer runs it with the bundled Node (phase C, installer/README.md).
 *
 *   node setup.mjs install   [--server <dir>] [--data <dir>] [--no-services]   first install AND update
 *   node setup.mjs stop      [...]                                             before the installer replaces files
 *   node setup.mjs start     [...]
 *   node setup.mjs status    [...]
 *   node setup.mjs uninstall [--delete-data] [...]                             keeps the data unless --delete-data
 *
 *   --server       folder with backend/ node/ pgsql/ winsw/ vcredist/ (default: the folder above this script)
 *   --data         data folder (default %ProgramData%\GrocerEase): database, backups, photos, logs, settings
 *   --plain        ASCII-only console output (for the installer)
 *   --no-services  development / test mode — no Windows services, no admin rights: the database runs via
 *                  pg_ctl, the API is started only for the health check
 *
 * install, step by step (every step is safe to run again):
 *   1. Microsoft VC++ runtime (needed by PostgreSQL) if missing
 *   2. free ports: database 5433…, API 5050 / 5150 / … (skips ports in use, reserved by Windows, or blocked)
 *   3. database cluster (first time): UTF-8, ICU sorting, random passwords, 127.0.0.1 only
 *   4. the database as a Windows service (Network Service account), started
 *   5. the app user + database; .env with new secrets (kept on update — the PIN secret must never change)
 *   6. update: the API is stopped and a backup is made BEFORE the tables change
 *   7. migrations + starter data (idempotent)
 *   8. the API as a Windows service (WinSW), started; /health must answer "ok"
 * Never prints or logs a password or secret.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── Options ──────────────────────────────────────────────────

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i > 0 ? argv[i + 1] : undefined;
};
const flag = (name) => argv.includes(`--${name}`);
const SERVER = path.resolve(opt('server') ?? path.resolve(here, '..'));
const DATA = path.resolve(opt('data') ?? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'GrocerEase'));
const SERVICES = !flag('no-services');

const SVC_DB = 'GrocerEaseDatabase';
const SVC_API = 'GrocerEaseAPI';
const DB_NAME = 'grocerease';
const APP_USER = 'grocerease_app';
// Language-neutral account ids (names are translated on non-English Windows).
const SID = { system: '*S-1-5-18', admins: '*S-1-5-32-544', users: '*S-1-5-32-545', networkService: '*S-1-5-20' };
// Ports web clients refuse (Fetch "bad ports") — never offer them.
const BLOCKED = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697,
  10080,
]);

const p = {
  node: path.join(SERVER, 'node', 'node.exe'),
  backend: path.join(SERVER, 'backend'),
  pgBin: path.join(SERVER, 'pgsql', 'bin'),
  winsw: path.join(SERVER, 'winsw', 'WinSW.exe'),
  vcredist: path.join(SERVER, 'vcredist', 'vc_redist.x64.exe'),
  pgdata: path.join(DATA, 'pgdata'),
  backups: path.join(DATA, 'backups'),
  uploads: path.join(DATA, 'uploads'),
  logs: path.join(DATA, 'logs'),
  service: path.join(DATA, 'service'),
  env: path.join(DATA, '.env'),
  secrets: path.join(DATA, 'secrets.json'),
  runtime: path.join(DATA, 'runtime.json'),
};
const pg = (tool) => path.join(p.pgBin, `${tool}.exe`);

// ── Logging ──────────────────────────────────────────────────

// --plain: ASCII only on the console (the installer's details window cannot show ✔ ▶ ⚠ ✖); the log file keeps them.
const PLAIN = flag('plain');
const ascii = (s) => s.replace(/✔/g, 'OK').replace(/▶/g, '>').replace(/⚠/g, '!').replace(/✖/g, 'X').replace(/—/g, '-').replace(/…/g, '...').replace(/→/g, '->');
let logReady = false;
function log(msg) {
  const line = `${new Date().toISOString()}  ${msg}`;
  console.log(PLAIN ? ascii(msg) : msg);
  try {
    if (!logReady) {
      fs.mkdirSync(p.logs, { recursive: true });
      logReady = true;
    }
    fs.appendFileSync(path.join(p.logs, 'setup.log'), `${line}\n`);
  } catch {
    /* logging must never stop the setup */
  }
}
const step = (msg) => log(`\n▶ ${msg}`);
const ok = (msg) => log(`  ✔ ${msg}`);
const warn = (msg) => log(`  ⚠ ${msg}`);
class SetupError extends Error {}
const fail = (msg) => {
  throw new SetupError(msg);
};

// ── Small helpers ────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
const writeJson = (f, v) => fs.writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

function run(file, args, { env, input, cwd, allowFail = false } = {}) {
  try {
    return execFileSync(file, args, { encoding: 'utf8', env: env ?? process.env, input, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    if (allowFail) return null;
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim().split('\n').slice(-12).join('\n');
    fail(`${path.basename(file)} ${args[0] ?? ''} failed (exit ${e.status ?? '?'})${out ? `:\n${out}` : ''}`);
  }
}

function isAdmin() {
  try {
    execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false)); // in use, or reserved by Windows (EACCES)
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
async function pickPort(candidates, avoid = []) {
  for (const port of candidates) {
    if (BLOCKED.has(port) || avoid.includes(port)) continue;
    if (await portFree(port)) return port;
  }
  fail(`No free port among ${candidates.join(', ')}`);
}

function readEnvFile(f) {
  const out = {};
  if (!fs.existsSync(f)) return out;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// ── Windows services ─────────────────────────────────────────

function serviceState(name) {
  const out = run('sc.exe', ['query', name], { allowFail: true });
  if (out === null) return null; // 1060: does not exist
  return (out.match(/STATE\s*:\s*\d+\s+(\w+)/) ?? [])[1] ?? 'UNKNOWN';
}
async function waitServiceState(name, want, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (serviceState(name) === want) return;
    await sleep(500);
  }
  fail(`The service ${name} did not reach ${want} within ${ms / 1000} s`);
}
async function startService(name) {
  if (serviceState(name) === 'RUNNING') return;
  run('sc.exe', ['start', name], { allowFail: true });
  await waitServiceState(name, 'RUNNING');
}
async function stopService(name) {
  const s = serviceState(name);
  if (s === null || s === 'STOPPED') return;
  run('sc.exe', ['stop', name], { allowFail: true });
  await waitServiceState(name, 'STOPPED', 90_000);
}
const winswExe = () => path.join(p.service, `${SVC_API}.exe`);

/**
 * Signed-in users may START (and query) the service — so the app's "Start server" button works without an
 * admin prompt. Not stop, change or delete. AU = Authenticated Users; RP = start; CC/LC/SW/LO/RC = query.
 */
const USER_START_ACE = '(A;;CCLCSWRPLORC;;;AU)';
function allowUsersToStart(name) {
  const sd = (run('sc.exe', ['sdshow', name]) ?? '').trim();
  if (!sd.startsWith('D:') || sd.includes(USER_START_ACE)) return;
  const i = sd.indexOf('S:');
  const next = i >= 0 ? `${sd.slice(0, i)}${USER_START_ACE}${sd.slice(i)}` : `${sd}${USER_START_ACE}`;
  run('sc.exe', ['sdset', name, next]);
}

// ── Permissions (services mode) ──────────────────────────────

function lockDown() {
  // Data folder: SYSTEM + Administrators full; Users may only open it and read runtime.json (the app's ports).
  run('icacls', [DATA, '/inheritance:r', '/grant:r', `${SID.system}:(OI)(CI)F`, `${SID.admins}:(OI)(CI)F`, `${SID.users}:(RX)`, '/q']);
  run('icacls', [p.pgdata, '/grant', `${SID.networkService}:(OI)(CI)F`, '/t', '/q']); // the database service account
  if (fs.existsSync(p.runtime)) run('icacls', [p.runtime, '/grant', `${SID.users}:R`, '/q']);
  for (const f of [p.env, p.secrets]) {
    if (fs.existsSync(f)) run('icacls', [f, '/inheritance:r', '/grant:r', `${SID.system}:F`, `${SID.admins}:F`, '/q']);
  }
}

// ── Database ─────────────────────────────────────────────────

const bundledPgMajor = () => Number((run(pg('postgres'), ['-V']).match(/(\d+)\.\d+/) ?? [])[1]);
const pgReady = (port) => run(pg('pg_isready'), ['-h', '127.0.0.1', '-p', String(port), '-q'], { allowFail: true }) !== null;
async function waitPgReady(port, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pgReady(port)) return;
    await sleep(500);
  }
  fail(`The database did not start within ${ms / 1000} s — see ${path.join(p.pgdata, 'log')}`);
}
function psql(port, password, sql, db = 'postgres') {
  return run(pg('psql'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A', '-c', sql], {
    env: { ...process.env, PGPASSWORD: password, PGCLIENTENCODING: 'UTF8' },
  }).trim();
}

const CONF_BEGIN = '# --- GrocerEase (managed by setup.mjs) ---';
const CONF_END = '# --- end GrocerEase ---';
function writeConf(dbPort) {
  const conf = path.join(p.pgdata, 'postgresql.conf');
  let text = fs.readFileSync(conf, 'utf8');
  const i = text.indexOf(CONF_BEGIN);
  if (i >= 0) text = text.slice(0, i).trimEnd() + '\n' + text.slice(text.indexOf(CONF_END) + CONF_END.length).trimStart();
  const block = [
    CONF_BEGIN,
    "listen_addresses = '127.0.0.1'      # this PC only",
    `port = ${dbPort}`,
    'logging_collector = on',
    "log_directory = 'log'",
    "log_filename = 'postgresql-%a.log'  # one per weekday, overwritten weekly",
    'log_truncate_on_rotation = on',
    'log_rotation_age = 1d',
    'log_rotation_size = 0',
    CONF_END,
  ].join('\n');
  fs.writeFileSync(conf, `${text.trimEnd()}\n\n${block}\n`);
}

function initCluster(secrets) {
  const pw = path.join(DATA, `.pw-${process.pid}`);
  fs.writeFileSync(pw, secrets.postgresPassword);
  try {
    run(pg('initdb'), ['-D', p.pgdata, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${pw}`, '-E', 'UTF8', '--locale-provider=icu', '--icu-locale=und', '--locale=C']);
  } finally {
    fs.rmSync(pw, { force: true });
  }
}

async function startDatabase(dbPort) {
  if (!SERVICES) {
    if (!pgReady(dbPort)) {
      // stdio 'ignore': pg_ctl hands its output handles to the server, which keeps them open (a pipe would hang).
      execFileSync(pg('pg_ctl'), ['-D', p.pgdata, '-l', path.join(p.logs, 'postgres-console.log'), '-w', '-t', '90', 'start'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 120_000,
      });
    }
    return;
  }
  // Registered with the current program folder? (After moving the install folder, re-register.)
  const qc = run('sc.exe', ['qc', SVC_DB], { allowFail: true });
  if (qc !== null && !qc.toLowerCase().includes(pg('pg_ctl').toLowerCase())) {
    await stopService(SVC_DB);
    run(pg('pg_ctl'), ['unregister', '-N', SVC_DB]);
    ok('database service registered for another folder — re-registering');
  }
  if (serviceState(SVC_DB) === null) {
    run(pg('pg_ctl'), ['register', '-N', SVC_DB, '-D', p.pgdata, '-U', 'NT AUTHORITY\\NetworkService', '-S', 'auto', '-w', '-t', '90']);
    run('sc.exe', ['config', SVC_DB, 'DisplayName=', 'GrocerEase POS Database']);
    run('sc.exe', ['description', SVC_DB, 'GrocerEase POS — PostgreSQL database (this PC only). Do not stop while the shop is selling.']);
    run('sc.exe', ['failure', SVC_DB, 'reset=', '86400', 'actions=', 'restart/5000/restart/5000/restart/30000']);
    ok(`database service ${SVC_DB} registered (starts with Windows, restarts after a crash)`);
  }
  allowUsersToStart(SVC_DB);
  lockDown();
  await startService(SVC_DB);
}

async function stopDatabase(dbPort) {
  if (SERVICES) return stopService(SVC_DB);
  if (fs.existsSync(path.join(p.pgdata, 'postmaster.pid'))) {
    run(pg('pg_ctl'), ['-D', p.pgdata, '-m', 'fast', '-w', '-t', '60', 'stop'], { allowFail: true });
  }
  void dbPort;
}

// ── API ──────────────────────────────────────────────────────

function apiEnv() {
  const info = readJson(path.join(p.backend, 'bundle.json'));
  return {
    ...process.env,
    ENV_FILE: p.env,
    NODE_ENV: 'production',
    PRISMA_QUERY_ENGINE_LIBRARY: path.join(p.backend, info.engines.queryEngineLibrary),
    PRISMA_SCHEMA_ENGINE_BINARY: path.join(p.backend, info.engines.schemaEngineBinary),
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    CHECKPOINT_DISABLE: '1',
  };
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function writeWinswConfig() {
  fs.mkdirSync(p.service, { recursive: true });
  const env = apiEnv();
  const vars = ['ENV_FILE', 'NODE_ENV', 'PRISMA_QUERY_ENGINE_LIBRARY', 'PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_HIDE_UPDATE_MESSAGE', 'CHECKPOINT_DISABLE'];
  const config = [
    '<service>',
    `  <id>${SVC_API}</id>`,
    '  <name>GrocerEase POS API</name>',
    '  <description>GrocerEase POS — the shop server the POS app talks to (this PC only). Needs GrocerEase POS Database.</description>',
    `  <executable>${xml(p.node)}</executable>`,
    `  <arguments>&quot;${xml(path.join(p.backend, 'dist', 'src', 'server.js'))}&quot;</arguments>`,
    `  <workingdirectory>${xml(p.backend)}</workingdirectory>`,
    ...vars.map((k) => `  <env name="${k}" value="${xml(env[k])}"/>`),
    `  <depend>${SVC_DB}</depend>`,
    '  <startmode>Automatic</startmode>',
    '  <onfailure action="restart" delay="5 sec"/>',
    '  <onfailure action="restart" delay="10 sec"/>',
    '  <onfailure action="restart" delay="30 sec"/>',
    '  <resetfailure>1 hour</resetfailure>',
    '  <stoptimeout>20 sec</stoptimeout>',
    `  <logpath>${xml(path.join(p.logs, 'service'))}</logpath>`,
    '  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>',
    '</service>',
  ].join('\n');
  fs.writeFileSync(path.join(p.service, `${SVC_API}.xml`), `${config}\n`);
  // A fresh WinSW copy (the service must be stopped — see install()).
  fs.copyFileSync(p.winsw, winswExe());
}

async function waitHealth(apiPort, ms = 90_000) {
  const end = Date.now() + ms;
  let last = 'no answer';
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${apiPort}/api/v1/health`, { signal: AbortSignal.timeout(3000) });
      const h = (await r.json()).data;
      if (h?.status === 'ok' && h.db === 'ok') return h;
      last = JSON.stringify(h);
    } catch (e) {
      last = e.message;
    }
    await sleep(1000);
  }
  fail(`The API did not become healthy within ${ms / 1000} s (last: ${last}) — see ${p.logs}`);
}

async function startApi(apiPort) {
  if (SERVICES) {
    if (serviceState(SVC_API) === null) {
      run(winswExe(), ['install']);
      ok(`API service ${SVC_API} registered (starts with Windows after the database, restarts after a crash)`);
    }
    allowUsersToStart(SVC_API);
    await startService(SVC_API);
    return waitHealth(apiPort);
  }
  // Test mode: start the API only for the health check.
  const child = spawn(p.node, [path.join(p.backend, 'dist', 'src', 'server.js')], { cwd: p.backend, env: apiEnv(), stdio: 'ignore', windowsHide: true });
  try {
    return await waitHealth(apiPort);
  } finally {
    child.kill();
  }
}

// ── Commands ─────────────────────────────────────────────────

function checkLayout() {
  for (const [what, f] of [
    ['Node', p.node],
    ['backend', path.join(p.backend, 'bundle.json')],
    ['PostgreSQL', pg('postgres')],
    ['WinSW', p.winsw],
  ]) {
    if (!fs.existsSync(f)) fail(`Program files incomplete: ${what} missing (${f})`);
  }
}

async function ensureVcRuntime() {
  const works = run(pg('postgres'), ['-V'], { allowFail: true }) !== null;
  const reg = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64', '/v', 'Installed'], { allowFail: true });
  if (works && reg && /0x1/.test(reg)) return ok('Microsoft VC++ runtime present');
  if (!SERVICES) {
    if (works) return ok('PostgreSQL runs (VC++ runtime check skipped in test mode)');
    fail('PostgreSQL cannot start: the Microsoft VC++ runtime is missing (install mode installs it)');
  }
  log('  installing the Microsoft VC++ runtime…');
  try {
    execFileSync(p.vcredist, ['/install', '/quiet', '/norestart'], { stdio: 'ignore', windowsHide: true, timeout: 300_000 });
  } catch (e) {
    // 1638 = a newer version is installed, 3010 = done, restart recommended
    if (![1638, 3010].includes(e.status)) fail(`The VC++ runtime installer failed (exit ${e.status})`);
    if (e.status === 3010) warn('VC++ runtime installed — Windows recommends a restart later');
  }
  if (run(pg('postgres'), ['-V'], { allowFail: true }) === null) fail('PostgreSQL still cannot start after installing the VC++ runtime');
  ok('Microsoft VC++ runtime installed');
}

async function install() {
  const info = readJson(path.join(p.backend, 'bundle.json')) ?? {};
  log(`GrocerEase setup — install / update ${info.version ?? '?'} (${info.schemaVersion ?? '?'})`);
  log(`  program files: ${SERVER}`);
  log(`  data:          ${DATA}${SERVICES ? '' : '   [test mode: no Windows services]'}`);
  if (process.platform !== 'win32') fail('Windows only');
  checkLayout();
  if (SERVICES && !isAdmin()) fail('Administrator rights are needed (run the installer as Administrator)');

  step('Folders and runtimes');
  for (const d of [DATA, p.backups, p.uploads, p.logs, p.service]) fs.mkdirSync(d, { recursive: true });
  await ensureVcRuntime();

  const runtime = readJson(p.runtime) ?? {};
  const update = fs.existsSync(path.join(p.pgdata, 'PG_VERSION'));
  log(update ? '  existing installation found — updating (data and passwords are kept)' : '  first installation');

  // Stop the API first: nothing may write while the tables change.
  if (SERVICES && serviceState(SVC_API) !== null) {
    await stopService(SVC_API);
    ok('API stopped for the update');
  }

  step('Ports');
  const dbPort = runtime.dbPort ?? (await pickPort(Array.from({ length: 40 }, (_, i) => 5433 + i)));
  const apiPort = runtime.apiPort ?? (await pickPort([5050, 5150, 5250, 5350, 5450, 5550, 5650, 5750, 5850, 5950, 6050, 6150], [dbPort]));
  ok(`database 127.0.0.1:${dbPort}, API 127.0.0.1:${apiPort}${runtime.apiPort ? ' (kept)' : ''}`);

  step('Database');
  let secrets = readJson(p.secrets);
  if (!update) {
    if (fs.existsSync(p.pgdata) && fs.readdirSync(p.pgdata).length) fail(`${p.pgdata} is not empty but holds no database — move it away and run the setup again`);
    secrets = { postgresPassword: secret(24), appPassword: secret(24) };
    writeJson(p.secrets, secrets);
    initCluster(secrets);
    ok('database created (UTF-8, ICU sorting — the same on every PC, knows Sinhala and Tamil)');
  } else {
    if (!secrets) fail(`${p.secrets} is missing — the existing database cannot be opened. Restore it from a backup of the data folder.`);
    const major = Number(fs.readFileSync(path.join(p.pgdata, 'PG_VERSION'), 'utf8').trim());
    if (major !== bundledPgMajor()) fail(`The database is PostgreSQL ${major}, this version brings ${bundledPgMajor()} — a major-version upgrade is not supported by this installer yet`);
  }
  writeConf(dbPort);
  await startDatabase(dbPort);
  await waitPgReady(dbPort);
  ok(`database running${SERVICES ? ` (service ${SVC_DB})` : ' (pg_ctl)'}`);

  const role = psql(dbPort, secrets.postgresPassword, `SELECT count(*) FROM pg_roles WHERE rolname = '${APP_USER}'`);
  if (role === '0') psql(dbPort, secrets.postgresPassword, `CREATE ROLE ${APP_USER} LOGIN PASSWORD '${secrets.appPassword}'`);
  else psql(dbPort, secrets.postgresPassword, `ALTER ROLE ${APP_USER} LOGIN PASSWORD '${secrets.appPassword}'`);
  if (psql(dbPort, secrets.postgresPassword, `SELECT count(*) FROM pg_database WHERE datname = '${DB_NAME}'`) === '0') {
    psql(dbPort, secrets.postgresPassword, `CREATE DATABASE ${DB_NAME} OWNER ${APP_USER}`);
  }
  ok(`app user ${APP_USER} and database ${DB_NAME}`);

  step('Settings (.env)');
  const prev = readEnvFile(p.env);
  const env = {
    ...prev, // keeps any extra setting someone added
    APP_MODE: 'shop',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(apiPort),
    TZ: prev.TZ ?? 'Asia/Colombo',
    DATABASE_URL: `postgresql://${APP_USER}:${secrets.appPassword}@127.0.0.1:${dbPort}/${DB_NAME}?schema=public`,
    JWT_SECRET: prev.JWT_SECRET ?? secret(48), // kept on update: changing it logs everyone out
    PIN_PEPPER: prev.PIN_PEPPER ?? secret(32), // kept on update: changing it breaks every PIN
    CORS_ORIGINS: prev.CORS_ORIGINS ?? 'null,file://',
    PG_BIN_PATH: p.pgBin,
    BACKUP_DIR: p.backups,
    UPLOAD_DIR: p.uploads,
    LOG_DIR: p.logs,
    LOG_LEVEL: prev.LOG_LEVEL ?? 'info',
    ENABLE_DOCS: 'false',
    ENV_FILE: p.env,
  };
  fs.writeFileSync(p.env, `# GrocerEase POS — written by setup.mjs. Secrets: keep private.\n${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
  ok(prev.JWT_SECRET ? 'updated (secrets kept)' : 'written with new secrets');

  const hasTables = psql(dbPort, secrets.postgresPassword, `SELECT to_regclass('public._prisma_migrations') IS NOT NULL`, DB_NAME) === 't';
  if (hasTables) {
    step('Backup before the update');
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const file = `grocerease_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}_pre_update.dump`;
    run(pg('pg_dump'), ['-h', '127.0.0.1', '-p', String(dbPort), '-U', APP_USER, '-d', DB_NAME, '-Fc', '-f', path.join(p.backups, file)], {
      env: { ...process.env, PGPASSWORD: secrets.appPassword },
    });
    ok(`${file} (${(fs.statSync(path.join(p.backups, file)).size / 1024 / 1024).toFixed(1)} MB) — listed in Setup → Backup & restore`);
  }

  step('Tables and starter data');
  const nodeEnv = { ...apiEnv(), DATABASE_URL: env.DATABASE_URL };
  const migrate = run(p.node, [path.join(p.backend, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'], { cwd: p.backend, env: nodeEnv });
  const applied = (migrate.match(/migration\.sql/g) ?? []).length;
  ok(applied ? `${applied} migration(s) applied` : 'tables already up to date');
  run(p.node, [path.join(p.backend, 'dist', 'prisma', 'seed.js')], { cwd: p.backend, env: nodeEnv });
  ok('starter data checked (admin, roles, walk-in customer, settings)');

  writeJson(p.runtime, {
    product: 'GrocerEase POS',
    version: info.version,
    schemaVersion: info.schemaVersion,
    apiUrl: `http://127.0.0.1:${apiPort}`,
    apiPort,
    dbPort,
    services: SERVICES,
    serverDir: SERVER,
    dataDir: DATA,
    installedAt: runtime.installedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  step('API');
  writeWinswConfig();
  if (SERVICES) lockDown();
  const h = await startApi(apiPort);
  if (h.version !== info.version) warn(`the API reports version ${h.version}, the bundle is ${info.version}`);
  ok(`healthy at http://127.0.0.1:${apiPort} — version ${h.version}, database ${h.db}${SERVICES ? ` (service ${SVC_API})` : ''}`);

  log(`\n✔ GrocerEase POS is ${update ? 'updated' : 'installed'}.${update ? '' : ' First login: admin / ChangeMe123! (you must choose a new password).'}`);
}

async function stopAll() {
  const runtime = readJson(p.runtime) ?? {};
  if (SERVICES) {
    await stopService(SVC_API);
    await stopService(SVC_DB);
  } else {
    await stopDatabase(runtime.dbPort);
  }
  ok('GrocerEase services stopped');
}

async function startAll() {
  const runtime = readJson(p.runtime);
  if (!runtime) fail(`Not installed (${p.runtime} missing)`);
  await startDatabase(runtime.dbPort);
  await waitPgReady(runtime.dbPort);
  const h = await startApi(runtime.apiPort);
  ok(`running — API ${runtime.apiUrl}, version ${h.version}`);
}

async function status() {
  const runtime = readJson(p.runtime);
  if (!runtime) return log(`Not installed (no ${p.runtime})`);
  log(`GrocerEase POS ${runtime.version} — data ${DATA}`);
  log(`  database 127.0.0.1:${runtime.dbPort}: ${pgReady(runtime.dbPort) ? 'running' : 'not running'}${SERVICES ? ` (service ${serviceState(SVC_DB) ?? 'not registered'})` : ''}`);
  try {
    const h = (await (await fetch(`${runtime.apiUrl}/api/v1/health`, { signal: AbortSignal.timeout(3000) })).json()).data;
    log(`  API ${runtime.apiUrl}: ${h.status}, database ${h.db}, version ${h.version}${h.warnings?.length ? `, warnings ${h.warnings.join(', ')}` : ''}`);
  } catch {
    log(`  API ${runtime.apiUrl}: not answering${SERVICES ? ` (service ${serviceState(SVC_API) ?? 'not registered'})` : ''}`);
  }
}

async function uninstall() {
  const runtime = readJson(p.runtime) ?? {};
  log(`GrocerEase setup — uninstall${flag('delete-data') ? ' (and delete all data)' : ' (data is kept)'}`);
  if (SERVICES && !isAdmin()) fail('Administrator rights are needed');
  if (SERVICES) {
    if (serviceState(SVC_API) !== null) {
      await stopService(SVC_API);
      if (fs.existsSync(winswExe())) run(winswExe(), ['uninstall'], { allowFail: true });
      if (serviceState(SVC_API) !== null) run('sc.exe', ['delete', SVC_API], { allowFail: true });
      ok(`service ${SVC_API} removed`);
    }
    if (serviceState(SVC_DB) !== null) {
      await stopService(SVC_DB);
      if (fs.existsSync(pg('pg_ctl'))) run(pg('pg_ctl'), ['unregister', '-N', SVC_DB], { allowFail: true });
      if (serviceState(SVC_DB) !== null) run('sc.exe', ['delete', SVC_DB], { allowFail: true });
      ok(`service ${SVC_DB} removed`);
    }
  } else {
    await stopDatabase(runtime.dbPort);
    ok('database stopped');
  }
  if (flag('delete-data')) {
    logReady = false; // the log lives in the folder being deleted
    fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    console.log(PLAIN ? `  OK data folder deleted (${DATA})` : `  ✔ data folder deleted (${DATA})`);
  } else {
    fs.rmSync(p.service, { recursive: true, force: true });
    ok(`data kept in ${DATA} — installing again continues with it`);
  }
}

const commands = { install, stop: stopAll, start: startAll, status, uninstall };
if (!commands[command]) {
  console.error('Usage: node setup.mjs install|stop|start|status|uninstall [--server <dir>] [--data <dir>] [--no-services] [--delete-data]');
  process.exit(2);
}
// The installer shows the first line of logs\setup-error.txt when the setup fails.
const errorFile = path.join(p.logs, 'setup-error.txt');
commands[command]()
  .then(() => {
    fs.rmSync(errorFile, { force: true });
    process.exit(0);
  })
  .catch((e) => {
    const msg = e instanceof SetupError ? e.message : (e.stack ?? e.message);
    log(`\n✖ SETUP FAILED: ${msg}`);
    log(`  Log: ${path.join(p.logs, 'setup.log')}`);
    try {
      fs.mkdirSync(p.logs, { recursive: true });
      fs.writeFileSync(errorFile, `${msg.split('\n')[0]}\r\n\r\nDetails: ${path.join(p.logs, 'setup.log')}\r\n`);
    } catch {
      /* the data folder may be unwritable — the installer then shows its general message */
    }
    process.exit(1);
  });
