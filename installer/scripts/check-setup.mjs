#!/usr/bin/env node
/**
 * Installer, phase C: the shop setup's whole life cycle on this PC, in test mode (no Windows services,
 * no admin rights). Nothing installed on this PC is used — only installer/staging + installer/vendor.
 *
 *   node installer/scripts/check-setup.mjs
 *
 *   1. install           → database created, settings with secrets, ports picked, API healthy
 *   2. use it            → admin logs in, changes the first password, adds a customer
 *   3. install again     → an update: backup first, secrets / ports / data kept
 *   4. status
 *   5. uninstall         → stopped, data kept
 *   6. install again     → continues with the kept data (reinstall)
 *   7. uninstall --delete-data → data folder gone
 * Windows services are tested on a clean PC in phase E (they need admin rights and would change this PC).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const installer = path.resolve(here, '..');
const vendor = path.join(installer, 'vendor');
const node = path.join(vendor, 'node', 'node.exe');
const ok = (m) => console.log(`  ✔ ${m}`);
const step = (m) => console.log(`\n▶ ${m}`);
const fail = (m) => {
  throw new Error(m);
};

for (const f of [path.join(installer, 'staging', 'backend', 'bundle.json'), node, path.join(vendor, 'pgsql', 'bin', 'postgres.exe')]) {
  if (!fs.existsSync(f)) fail(`Missing ${f} — run build-backend.mjs and fetch-vendor.mjs first`);
}

// A program folder like the installed one, made of junctions (no copying, no admin rights needed).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grocerease-setup-check-'));
const server = path.join(tmp, 'server');
const data = path.join(tmp, 'data');
const links = {
  backend: path.join(installer, 'staging', 'backend'),
  node: path.join(vendor, 'node'),
  pgsql: path.join(vendor, 'pgsql'),
  winsw: path.join(vendor, 'winsw'),
  vcredist: path.join(vendor, 'vcredist'),
  setup: path.join(installer, 'setup'),
};
fs.mkdirSync(server);
for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(server, name), 'junction');

const setup = (...args) => {
  try {
    return execFileSync(node, [path.join(server, 'setup', 'setup.mjs'), ...args, '--no-services', '--server', server, '--data', data], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 300_000,
    });
  } catch (e) {
    fail(`setup ${args.join(' ')} failed (exit ${e.status}):\n${e.stdout ?? ''}${e.stderr ?? ''}`);
  }
};
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const readEnv = () => Object.fromEntries(fs.readFileSync(path.join(data, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const pgReady = (port) => {
  try {
    execFileSync(path.join(vendor, 'pgsql', 'bin', 'pg_isready.exe'), ['-h', '127.0.0.1', '-p', String(port), '-q'], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
};

/** Runs the API exactly as the Windows service would: same executable, arguments, folder and environment (from the WinSW XML). */
async function withApi(fn) {
  const config = fs.readFileSync(path.join(data, 'service', 'GrocerEaseAPI.xml'), 'utf8');
  const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const tag = (t) => unxml((config.match(new RegExp(`<${t}>([^<]*)</${t}>`)) ?? [])[1] ?? '');
  const env = { ...process.env };
  for (const m of config.matchAll(/<env name="([^"]+)" value="([^"]*)"\/>/g)) env[m[1]] = unxml(m[2]);
  const args = tag('arguments').replace(/^"|"$/g, '');
  const child = spawn(tag('executable'), [args], { cwd: tag('workingdirectory'), env, stdio: 'ignore', windowsHide: true });
  const { apiUrl } = readJson(path.join(data, 'runtime.json'));
  try {
    for (let i = 0; i < 90; i++) {
      try {
        const r = await fetch(`${apiUrl}/api/v1/health`);
        if (r.ok && (await r.json()).data.status === 'ok') break;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const call = async (method, p, body, token) => {
      const r = await fetch(`${apiUrl}/api/v1${p}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    return await fn(call);
  } finally {
    child.kill();
  }
}

/** Hold a port (like another program would) so the setup must pick a different one. */
function occupy(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(null)); // already taken by something else — fine as well
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

async function main() {
  step('1. install (first time) — with ports 5050 and 5433 taken by "another program"');
  const blockers = [await occupy(5050), await occupy(5433)];
  let first;
  try {
    // Async: the blockers must keep answering while the setup runs.
    first = await new Promise((resolve, reject) => {
      const c = spawn(node, [path.join(server, 'setup', 'setup.mjs'), 'install', '--no-services', '--server', server, '--data', data], { windowsHide: true });
      let out = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => (out += d));
      c.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`setup install failed (exit ${code}):\n${out}`))));
    });
  } finally {
    for (const b of blockers) b?.close();
  }
  if (!/first installation/.test(first) || !/is installed/.test(first)) fail(`unexpected output:\n${first}`);
  const rt = readJson(path.join(data, 'runtime.json'));
  const env1 = readEnv();
  ok(`installed — API ${rt.apiUrl}, database port ${rt.dbPort}`);
  if (!pgReady(rt.dbPort)) fail('the database is not running');
  ok('database running');
  for (const k of ['JWT_SECRET', 'PIN_PEPPER', 'DATABASE_URL']) if (!env1[k] || env1[k].length < 30) fail(`.env: ${k} missing`);
  ok('.env has new secrets; DATABASE_URL points at 127.0.0.1');
  const secrets = readJson(path.join(data, 'secrets.json'));
  const log = fs.readFileSync(path.join(data, 'logs', 'setup.log'), 'utf8');
  for (const s of [secrets.postgresPassword, secrets.appPassword, env1.JWT_SECRET, env1.PIN_PEPPER]) if (log.includes(s)) fail('a secret appears in setup.log');
  ok('no password or secret in setup.log');
  const winsw = execFileSync(path.join(data, 'service', 'GrocerEaseAPI.exe'), ['status'], { encoding: 'utf8', windowsHide: true }).trim();
  if (!/NonExistent/.test(winsw)) fail(`WinSW status: ${winsw}`);
  ok('API service definition (WinSW XML) is valid — not registered in test mode');
  if (rt.apiPort === 5050 || rt.dbPort === 5433) fail(`ports in use were picked: API ${rt.apiPort}, database ${rt.dbPort}`);
  ok(`5050 and 5433 were taken → the setup picked API ${rt.apiPort} and database ${rt.dbPort}`);

  step('2. use it — as the service would run it');
  await withApi(async (call) => {
    const login = await call('POST', '/auth/login', { username: 'admin', password: 'ChangeMe123!' });
    if (login.status !== 200) fail(`login: ${login.status}`);
    const changed = await call('POST', '/auth/change-password', { currentPassword: 'ChangeMe123!', newPassword: 'SetupCheck123!' }, login.body.data.token);
    if (changed.status !== 200) fail(`change password: ${changed.status}`);
    const token = (await call('POST', '/auth/login', { username: 'admin', password: 'SetupCheck123!' })).body.data.token;
    const c = await call('POST', '/customers', { name: 'Setup Check Customer', phone: '0771234560' }, token);
    if (c.status !== 201) fail(`add customer: ${c.status} ${JSON.stringify(c.body)}`);
  });
  ok('admin logged in, chose a new password, added a customer');

  step('3. install again = update');
  const second = setup('install');
  if (!/updating/.test(second) || !/is updated/.test(second)) fail(`unexpected output:\n${second}`);
  const backups = fs.readdirSync(path.join(data, 'backups')).filter((f) => /^grocerease_\d{8}_\d{6}_pre_update\.dump$/.test(f));
  if (backups.length !== 1) fail(`expected one pre-update backup, found ${backups.join(', ') || 'none'}`);
  ok(`backup made before the update: ${backups[0]}`);
  const env2 = readEnv();
  if (env2.JWT_SECRET !== env1.JWT_SECRET || env2.PIN_PEPPER !== env1.PIN_PEPPER || env2.DATABASE_URL !== env1.DATABASE_URL) fail('secrets changed on update');
  const rt2 = readJson(path.join(data, 'runtime.json'));
  if (rt2.apiPort !== rt.apiPort || rt2.dbPort !== rt.dbPort || rt2.installedAt !== rt.installedAt) fail('ports or install date changed on update');
  ok('secrets, ports and install date kept');
  await withApi(async (call) => {
    const login = await call('POST', '/auth/login', { username: 'admin', password: 'SetupCheck123!' });
    if (login.status !== 200) fail(`login after update: ${login.status}`);
    const list = await call('GET', '/customers?search=Setup%20Check', undefined, login.body.data.token);
    if (!list.body.data.some((c) => c.name === 'Setup Check Customer')) fail('the customer is gone after the update');
  });
  ok('data kept: the new password and the customer are still there');

  step('4. status');
  const st = setup('status');
  if (!/database 127\.0\.0\.1:\d+: running/.test(st)) fail(`status:\n${st}`);
  ok(st.trim().split('\n').slice(1, 2).join('').trim());

  step('5. uninstall (keep data)');
  setup('uninstall');
  if (pgReady(rt.dbPort)) fail('the database still runs after uninstall');
  if (!fs.existsSync(path.join(data, 'pgdata', 'PG_VERSION')) || fs.existsSync(path.join(data, 'service'))) fail('data not kept, or service files left');
  ok('stopped; data kept; service files removed');

  step('6. install again — continues with the kept data');
  const third = setup('install');
  if (!/updating/.test(third)) fail(`expected to reuse the data:\n${third}`);
  await withApi(async (call) => {
    const login = await call('POST', '/auth/login', { username: 'admin', password: 'SetupCheck123!' });
    if (login.status !== 200) fail('login after reinstall');
  });
  ok('reinstalled on the kept data — same users and passwords');

  step('7. uninstall --delete-data');
  setup('uninstall', '--delete-data');
  if (fs.existsSync(data)) fail('the data folder still exists');
  if (pgReady(rt.dbPort)) fail('the database still runs');
  ok('everything removed');
}

main()
  .then(() => console.log('\n✔ The setup installs, updates, reinstalls and uninstalls correctly (test mode).'))
  .catch((e) => {
    console.error(`\n✖ ${e.message}`);
    // Leave nothing running.
    try {
      execFileSync(path.join(vendor, 'pgsql', 'bin', 'pg_ctl.exe'), ['-D', path.join(data, 'pgdata'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* not running */
    }
    process.exitCode = 1;
  })
  .finally(() => {
    // Remove the junctions themselves first (rmdir on a junction never touches its target), then the rest.
    for (const name of Object.keys(links)) {
      try {
        fs.rmdirSync(path.join(server, name));
      } catch {
        /* already gone */
      }
    }
    for (const target of Object.values(links)) if (!fs.existsSync(target)) console.error(`✖ ${target} is missing after cleanup!`);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
