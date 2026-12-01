#!/usr/bin/env node
/**
 * A demo database as a backup file, for showing GrocerEase POS to a shop owner on an installed PC
 * (Setup → Backup & restore → Restore from file…). Your development database is not touched.
 *
 *   node installer/scripts/build-demo-dump.mjs
 *
 * Output: installer/staging/grocerease_<date>_<time>_demo.dump  (git-ignored)
 *
 * "GrocerEase Demo Mart": ~200 products, 10 suppliers, 30 customers (10 credit accounts in every state),
 * 60 days of sales up to today with daily Z-reports, returns, voids, credit payments, GRNs, expenses
 * (Backend/prisma/seed-demo.ts — every transaction goes through the real services).
 *
 * Built in a throw-away PostgreSQL from installer/vendor/pgsql (the same version and ICU sorting as an
 * installed shop), then deleted. Logins — passwords work on any PC:
 *   admin / admin123!    mala / mala123! (manager)    kasun / kasun123!, nirosha / nirosha123! (cashiers)
 * PINs (1111, 2222, 3333) are tied to the PC's secret: on the shop PC set them again in Setup → Users once,
 * if you want to show PIN log-in or manager approval by PIN.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const backend = path.join(repo, 'Backend');
const bin = path.join(repo, 'installer', 'vendor', 'pgsql', 'bin');
const outDir = path.join(repo, 'installer', 'staging');
const step = (m) => console.log(`\n▶ ${m}`);
const ok = (m) => console.log(`  ✔ ${m}`);

if (!fs.existsSync(path.join(bin, 'postgres.exe'))) throw new Error('Run node installer/scripts/fetch-vendor.mjs first');

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'grocerease-demo-'));
const data = path.join(work, 'pgdata');
let started = false;

async function main() {
  step('A throw-away PostgreSQL (same version and sorting as the shop)');
  const superPw = crypto.randomBytes(18).toString('base64url');
  const appPw = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(path.join(work, 'pw'), superPw);
  execFileSync(path.join(bin, 'initdb.exe'), ['-D', data, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${path.join(work, 'pw')}`, '-E', 'UTF8', '--locale-provider=icu', '--icu-locale=und', '--locale=C'], { stdio: 'pipe' });
  fs.rmSync(path.join(work, 'pw'));
  const port = await freePort();
  // stdio 'ignore': pg_ctl hands its output handles to the server (a pipe would wait forever).
  execFileSync(path.join(bin, 'pg_ctl.exe'), ['-D', data, '-l', path.join(work, 'pg.log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-w', '-t', '60', 'start'], { stdio: 'ignore', timeout: 90_000 });
  started = true;
  const psql = (sql, db = 'postgres', user = 'postgres', pw = superPw) =>
    execFileSync(path.join(bin, 'psql.exe'), ['-h', '127.0.0.1', '-p', String(port), '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A', '-c', sql], { env: { ...process.env, PGPASSWORD: pw }, encoding: 'utf8' }).trim();
  psql(`CREATE ROLE grocerease_app LOGIN PASSWORD '${appPw}'`);
  psql('CREATE DATABASE grocerease OWNER grocerease_app');
  ok(`running on 127.0.0.1:${port}`);

  const url = `postgresql://grocerease_app:${appPw}@127.0.0.1:${port}/grocerease?schema=public`;
  const env = { ...process.env, DATABASE_URL: url, NODE_ENV: 'development', LOG_LEVEL: 'silent', SEED_ADMIN_PASSWORD: 'admin123!', SEED_ADMIN_PIN: '9999' };
  const npx = (args, label) => {
    step(label);
    execFileSync('npx', args, { cwd: backend, env, stdio: 'inherit', shell: true });
  };
  npx(['prisma', 'migrate', 'deploy'], 'Tables (all migrations)');
  npx(['tsx', 'prisma/seed.ts'], 'Starter data');
  npx(['tsx', 'prisma/seed-demo.ts'], 'Demo shop: products, customers, 60 days of sales (takes a few minutes)');

  step('Tidy up for the demo');
  psql("UPDATE users SET must_change_password = false WHERE username = 'admin'", 'grocerease', 'grocerease_app', appPw);
  psql('DELETE FROM sync_changes', 'grocerease', 'grocerease_app', appPw); // the change queue is not needed (not paired)
  const counts = psql(
    "SELECT (SELECT count(*) FROM products) || ' products, ' || (SELECT count(*) FROM customers) || ' customers, ' || (SELECT count(*) FROM sales) || ' sales, ' || (SELECT count(*) FROM register_sessions) || ' register days'",
    'grocerease',
    'grocerease_app',
    appPw,
  );
  ok(counts);

  step('Save as a backup file');
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const file = path.join(outDir, `grocerease_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}_demo.dump`);
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(path.join(bin, 'pg_dump.exe'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'grocerease_app', '-d', 'grocerease', '-Fc', '-f', file], { env: { ...process.env, PGPASSWORD: appPw }, stdio: 'inherit' });
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
  fs.writeFileSync(`${file}.sha256.txt`, `${hash}  ${path.basename(file)}\r\n`);
  ok(`${path.relative(repo, file)} (${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB)`);
  ok(`SHA-256 ${hash}`);
}

main()
  .then(() => console.log('\n✔ Demo backup ready. Logins: admin / admin123!, mala / mala123!, kasun / kasun123!'))
  .catch((e) => {
    console.error(`\n✖ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    if (started) {
      try {
        execFileSync(path.join(bin, 'pg_ctl.exe'), ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      } catch {
        /* already stopped */
      }
    }
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
