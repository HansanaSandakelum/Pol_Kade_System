#!/usr/bin/env node
/**
 * Installer, phase A: prove the backend bundle runs on its own — no development tools, no internet.
 *
 *   node installer/scripts/check-backend.mjs --database-url <url of an EMPTY database> [--reset] [--port 5052]
 *
 *   --reset   empty the database first and again at the end (only for a database whose name ends in "_test")
 *   --node    the node.exe that runs the bundle (default: this Node) — e.g. installer/vendor/node/node.exe
 *   --pg-bin  PostgreSQL bin folder for the backup check (pg_dump) — e.g. installer/vendor/pgsql/bin
 *
 * Steps, all from installer/staging/backend with the bundle's own libraries:
 *   1. Prisma downloads are blocked (dead mirror) and the bundled engines are named explicitly;
 *   2. `prisma migrate deploy` creates every table from zero;
 *   3. the starter data (dist/prisma/seed.js);
 *   4. the API starts (dist/src/server.js) → /health, log in as admin, change the first password, read data.
 */
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundle = path.resolve(here, '..', 'staging', 'backend');
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const databaseUrl = arg('database-url');
const reset = process.argv.includes('--reset');
const port = Number(arg('port') ?? 5052);
const nodeExe = arg('node') ? path.resolve(arg('node')) : process.execPath;
const pgBin = arg('pg-bin') ? path.resolve(arg('pg-bin')) : null;
if (!databaseUrl) {
  console.error('Usage: node installer/scripts/check-backend.mjs --database-url <url> [--reset] [--port 5052]');
  process.exit(2);
}
if (!fs.existsSync(path.join(bundle, 'bundle.json'))) {
  console.error('No bundle — run: node installer/scripts/build-backend.mjs');
  process.exit(2);
}
const info = JSON.parse(fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8'));
const dbName = new URL(databaseUrl).pathname.slice(1);
if (reset && !dbName.endsWith('_test')) {
  console.error(`--reset only on a database whose name ends in "_test" (got "${dbName}")`);
  process.exit(2);
}

const ok = (m) => console.log(`  ✔ ${m}`);
const step = (m) => console.log(`\n▶ ${m}`);
const fail = (m) => {
  throw new Error(m);
};

// A private work folder for this check: settings file, logs, backups, uploads.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'grocerease-bundle-check-'));
const envFile = path.join(work, '.env');
const env = {
  ...process.env,
  NODE_ENV: 'production',
  APP_MODE: 'shop',
  ENV_FILE: envFile,
  // Prisma: use the bundled engines; any download attempt hits a dead address and fails loudly.
  PRISMA_QUERY_ENGINE_LIBRARY: path.join(bundle, info.engines.queryEngineLibrary),
  PRISMA_SCHEMA_ENGINE_BINARY: path.join(bundle, info.engines.schemaEngineBinary),
  PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:9',
  PRISMA_HIDE_UPDATE_MESSAGE: '1',
  CHECKPOINT_DISABLE: '1',
  DATABASE_URL: databaseUrl,
};
// Never let the development settings leak in.
for (const k of ['NODE_PATH', 'DOTENV_CONFIG_PATH']) delete env[k];
fs.writeFileSync(
  envFile,
  [
    `ENV_FILE=${envFile}`,
    'APP_MODE=shop',
    'NODE_ENV=production',
    'HOST=127.0.0.1',
    `PORT=${port}`,
    'TZ=Asia/Colombo',
    `DATABASE_URL=${databaseUrl}`,
    `JWT_SECRET=${crypto.randomBytes(48).toString('base64url')}`,
    `PIN_PEPPER=${crypto.randomBytes(32).toString('base64url')}`,
    `BACKUP_DIR=${path.join(work, 'backups')}`,
    `UPLOAD_DIR=${path.join(work, 'uploads')}`,
    `LOG_DIR=${path.join(work, 'logs')}`,
    'LOG_LEVEL=info',
    'ENABLE_DOCS=false',
    ...(pgBin ? [`PG_BIN_PATH=${pgBin}`] : []),
  ].join('\n') + '\n',
);

// The bundle's own Prisma client, for setting up / checking the database.
const requireBundle = createRequire(path.join(bundle, 'package.json'));
process.env.PRISMA_QUERY_ENGINE_LIBRARY = env.PRISMA_QUERY_ENGINE_LIBRARY;
const { PrismaClient } = requireBundle('@prisma/client');
const db = new PrismaClient({ datasourceUrl: databaseUrl });

async function emptyDatabase() {
  await db.$executeRawUnsafe('DROP SCHEMA IF EXISTS public CASCADE');
  await db.$executeRawUnsafe('CREATE SCHEMA public');
}

const node = (args, label) => {
  try {
    return execFileSync(nodeExe, args, { cwd: bundle, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    fail(`${label} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
  }
};

let server;
async function main() {
  console.log(`Bundle ${info.version} (${info.schemaVersion}) — database "${dbName}" — work folder ${work}`);
  console.log(`Node ${execFileSync(nodeExe, ['-v'], { encoding: 'utf8' }).trim()} (${nodeExe})`);

  step('Database');
  if (reset) {
    await emptyDatabase();
    ok('emptied (--reset)');
  } else {
    const [{ n }] = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`);
    if (n > 0) fail(`"${dbName}" is not empty (${n} tables) — use an empty database, or --reset on a *_test one`);
    ok('empty');
  }

  step('Migrations from zero, with the bundled Prisma CLI (downloads blocked)');
  const out = node([path.join('node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'], 'migrate deploy');
  if (/download/i.test(out)) fail(`Prisma tried to download something:\n${out}`);
  const applied = (out.match(/^\s+└─ \d{14}_/gm) ?? []).length || (out.match(/migration\.sql/g) ?? []).length;
  if (!/successfully applied/i.test(out)) fail(`unexpected migrate output:\n${out}`);
  ok(`${applied} migrations applied (bundle has ${info.migrations})`);
  if (applied !== info.migrations) fail('not every migration was applied');

  step('Starter data (dist/prisma/seed.js)');
  node([path.join('dist', 'prisma', 'seed.js')], 'seed');
  const [{ users }] = await db.$queryRawUnsafe(`SELECT count(*)::int AS users FROM users`);
  const [{ walkin }] = await db.$queryRawUnsafe(`SELECT count(*)::int AS walkin FROM customers WHERE is_walk_in_default`);
  if (users < 1 || walkin !== 1) fail(`seed incomplete: ${users} users, ${walkin} walk-in customer`);
  ok(`${users} user(s), walk-in customer, settings`);

  step(`API from the bundle on http://127.0.0.1:${port}`);
  const log = [];
  server = spawn(nodeExe, [path.join('dist', 'src', 'server.js')], { cwd: bundle, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => log.push(String(d)));
  server.stderr.on('data', (d) => log.push(String(d)));
  const base = `http://127.0.0.1:${port}/api/v1`;
  let health = null;
  for (let i = 0; i < 60 && !health; i++) {
    if (server.exitCode !== null) fail(`the API stopped:\n${log.join('')}`);
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) health = (await r.json()).data;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!health) fail(`the API did not answer within 30 s:\n${log.join('')}`);
  if (health.status !== 'ok' || health.db !== 'ok' || health.mode !== 'shop') fail(`health: ${JSON.stringify(health)}`);
  ok(`/health → status ${health.status}, db ${health.db}, mode ${health.mode}, version ${health.version}`);

  const call = async (method, p, body, token) => {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const login = await call('POST', '/auth/login', { username: 'admin', password: 'ChangeMe123!' });
  if (login.status !== 200) fail(`admin login: ${login.status} ${JSON.stringify(login.body)}`);
  let token = login.body.data.token;
  ok('admin logs in with the first password');
  const pw = await call('POST', '/auth/change-password', { currentPassword: 'ChangeMe123!', newPassword: 'BundleCheck123!' }, token);
  if (pw.status !== 200) fail(`change password: ${pw.status} ${JSON.stringify(pw.body)}`);
  token = (await call('POST', '/auth/login', { username: 'admin', password: 'BundleCheck123!' })).body.data.token;
  ok('first password changed (argon2 native library works)');
  for (const p of ['/settings', '/products?pageSize=5', '/customers?pageSize=5', '/sync/status', '/reports/dashboard?period=today']) {
    const r = await call('GET', p, undefined, token);
    if (r.status !== 200) fail(`GET ${p}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  ok('settings, products, customers, cloud sync status, dashboard');

  // Product photos are resized with sharp (native libvips) — make a picture and resize it with the bundle's copy.
  const sharp = requireBundle('sharp');
  const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#3a7' } }).png().toBuffer();
  const small = await sharp(png).resize({ width: 400 }).webp().toBuffer();
  const meta = await sharp(small).metadata();
  if (meta.width !== 400 || meta.format !== 'webp') fail(`sharp resize gave ${meta.width}px ${meta.format}`);
  ok('product photo resizing (sharp / libvips native library)');

  if (pgBin) {
    const b = await call('POST', '/backup', undefined, token);
    if (b.status !== 201) fail(`backup: ${b.status} ${JSON.stringify(b.body)}`);
    const file = path.join(work, 'backups', b.body.data.fileName);
    if (!fs.existsSync(file) || fs.statSync(file).size < 1000) fail(`backup file missing or empty: ${file}`);
    ok(`backup with ${path.join(pgBin, 'pg_dump.exe')} → ${b.body.data.fileName} (${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);
  }

  const logs = fs.existsSync(path.join(work, 'logs')) ? fs.readdirSync(path.join(work, 'logs')) : [];
  if (!logs.some((f) => f.endsWith('.log'))) fail('no log file was written');
  ok(`log file written (${logs.join(', ')})`);
}

main()
  .then(() => console.log('\n✔ The backend bundle runs on its own.'))
  .catch((e) => {
    console.error(`\n✖ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (server && server.exitCode === null) server.kill();
    if (reset) await emptyDatabase().catch(() => undefined);
    await db.$disconnect();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });
