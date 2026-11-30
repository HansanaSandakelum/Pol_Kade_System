#!/usr/bin/env node
/**
 * Installer, phase B: prove the downloaded runtimes work together — nothing installed on this PC is used.
 *
 *   node installer/scripts/check-vendor.mjs
 *
 *  1. Digital signatures (Windows Authenticode): node.exe (OpenJS Foundation), vc_redist (Microsoft),
 *     postgres.exe (EnterpriseDB) must be validly signed; WinSW (unsigned upstream) only reports its version.
 *  2. A throw-away PostgreSQL from vendor/pgsql: initdb (UTF-8, ICU sorting — independent of the Windows
 *     language), start on a free port on 127.0.0.1 only, create the app user and an empty database.
 *  3. check-backend.mjs on it, run by vendor/node/node.exe, with backups made by vendor/pgsql/bin/pg_dump.exe.
 *  4. Stop the server and delete everything.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.resolve(here, '..', 'vendor');
const v = (...p) => path.join(vendor, ...p);
const bin = v('pgsql', 'bin');
const ok = (m) => console.log(`  ✔ ${m}`);
const step = (m) => console.log(`\n▶ ${m}`);

if (process.platform !== 'win32') throw new Error('Windows only');
for (const f of [v('node', 'node.exe'), path.join(bin, 'postgres.exe'), v('winsw', 'WinSW.exe'), v('vcredist', 'vc_redist.x64.exe')]) {
  if (!fs.existsSync(f)) throw new Error(`Missing ${f} — run: node installer/scripts/fetch-vendor.mjs`);
}

function signature(file) {
  const ps = `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  const [status, subject] = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim().split('|');
  return { status, signer: (subject.match(/CN=([^,]+)/) ?? [])[1] ?? subject };
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'grocerease-vendor-check-'));
const data = path.join(work, 'pgdata');
let started = false;

async function main() {
  step('Digital signatures');
  for (const [file, expect] of [
    [v('node', 'node.exe'), /OpenJS Foundation/i],
    [v('vcredist', 'vc_redist.x64.exe'), /Microsoft/i],
    [path.join(bin, 'postgres.exe'), /EnterpriseDB/i],
  ]) {
    const s = signature(file);
    if (s.status !== 'Valid' || !expect.test(s.signer)) throw new Error(`${path.basename(file)}: signature ${s.status}, signer "${s.signer}"`);
    ok(`${path.basename(file)} — signed by ${s.signer}`);
  }
  // WinSW 2 needs its XML next to it even for "version": a copy + a minimal service definition (never installed).
  const winswDir = path.join(work, 'winsw');
  fs.mkdirSync(winswDir);
  fs.copyFileSync(v('winsw', 'WinSW.exe'), path.join(winswDir, 'WinSW.exe'));
  fs.writeFileSync(
    path.join(winswDir, 'WinSW.xml'),
    '<service><id>GrocerEaseVendorCheck</id><name>GrocerEase vendor check</name><description>never installed</description><executable>cmd.exe</executable><log mode="none"/></service>\n',
  );
  const winsw = execFileSync(path.join(winswDir, 'WinSW.exe'), ['version'], { encoding: 'utf8' }).trim();
  const status = execFileSync(path.join(winswDir, 'WinSW.exe'), ['status'], { encoding: 'utf8' }).trim();
  if (!/\b2\.12\./.test(winsw) || !/NonExistent/i.test(status)) throw new Error(`WinSW: version "${winsw}", status "${status}"`);
  ok(`WinSW.exe ${winsw} runs on Windows' own .NET Framework (test service: ${status}) — unsigned upstream; sha256 pinned in vendor.json`);
  ok(`node.exe ${execFileSync(v('node', 'node.exe'), ['-v'], { encoding: 'utf8' }).trim()}`);
  ok(execFileSync(path.join(bin, 'postgres.exe'), ['-V'], { encoding: 'utf8' }).trim());

  step('A throw-away PostgreSQL from vendor/pgsql');
  const superPw = crypto.randomBytes(18).toString('base64url');
  const appPw = crypto.randomBytes(18).toString('base64url');
  const pwFile = path.join(work, 'pw');
  fs.writeFileSync(pwFile, superPw);
  execFileSync(
    path.join(bin, 'initdb.exe'),
    ['-D', data, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${pwFile}`, '-E', 'UTF8', '--locale-provider=icu', '--icu-locale=und', '--locale=C'],
    { stdio: 'pipe' },
  );
  fs.rmSync(pwFile);
  ok('initdb: UTF-8, ICU sorting (und), passwords required');
  const port = await freePort();
  // stdio 'ignore': on Windows pg_ctl hands its output handles to the server it starts, which keeps them open —
  // with pipes, this call would wait forever. The server writes to its log file instead.
  execFileSync(path.join(bin, 'pg_ctl.exe'), ['-D', data, '-l', path.join(work, 'postgres.log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-w', '-t', '60', 'start'], {
    stdio: 'ignore',
    timeout: 90_000,
  });
  started = true;
  ok(`running on 127.0.0.1:${port}`);
  const psql = (sql) =>
    execFileSync(path.join(bin, 'psql.exe'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-c', sql], {
      env: { ...process.env, PGPASSWORD: superPw, PGCLIENTENCODING: 'UTF8' },
      encoding: 'utf8',
    });
  psql(`CREATE ROLE grocerease_app LOGIN PASSWORD '${appPw}'`);
  psql('CREATE DATABASE grocerease OWNER grocerease_app');
  // Sorting: ICU ignores capital letters at first (apple < Banana; plain "C" sorting would put Banana first) and
  // knows Tamil and Sinhala. The words are sent as code points: the Windows command line would turn them into "?".
  const tamil = String.raw`U&'\0B86\0BAA\0BCD\0BAA\0BBF\0BB3\0BCD'`; // ஆப்பிள்
  const sinhala = String.raw`U&'\0D87\0DB4\0DBD\0DCA'`; // ඇපල්
  const sorted = psql(`SELECT string_agg(x, ' ' ORDER BY x) FROM unnest(ARRAY['zebra','Banana',${sinhala},'apple',${tamil}]) x`).trim();
  const want = 'apple Banana zebra ஆப்பிள் ඇපල්';
  if (sorted !== want) throw new Error(`sorting: got "${sorted}", expected "${want}"`);
  ok(`app user + empty database; ICU sorting: ${want}`);

  step('The backend bundle on it — run by vendor/node/node.exe, backups by vendor/pgsql');
  execFileSync(
    process.execPath,
    [
      path.join(here, 'check-backend.mjs'),
      '--database-url',
      `postgresql://grocerease_app:${appPw}@127.0.0.1:${port}/grocerease?schema=public`,
      '--node',
      v('node', 'node.exe'),
      '--pg-bin',
      bin,
      '--port',
      String(await freePort()),
    ],
    { stdio: 'inherit' },
  );
}

main()
  .then(() => console.log('\n✔ The vendor runtimes work together, without anything installed on this PC.'))
  .catch((e) => {
    console.error(`\n✖ ${e.message}`);
    const log = path.join(work, 'postgres.log');
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').split('\n').slice(-15).join('\n'));
    process.exitCode = 1;
  })
  .finally(() => {
    if (started) {
      try {
        execFileSync(path.join(bin, 'pg_ctl.exe'), ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'pipe' });
      } catch {
        /* already stopped */
      }
    }
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
