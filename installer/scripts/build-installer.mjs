#!/usr/bin/env node
/**
 * Installer, phase D: build GrocerEase-POS-Setup-<version>.exe — everything in one command.
 *
 *   node installer/scripts/build-installer.mjs            backend bundle → runtimes → app + installer
 *   node installer/scripts/build-installer.mjs --reuse    keep an existing backend bundle (faster)
 *
 * Output: frontend/dist/GrocerEase-POS-Setup-<version>.exe (and frontend/dist/win-unpacked/ for inspection)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const frontend = path.join(repo, 'frontend');
const reuse = process.argv.includes('--reuse');
const step = (m) => console.log(`\n━━ ${m}`);
const node = (script, ...args) => execFileSync(process.execPath, [path.join(here, script), ...args], { stdio: 'inherit' });

if (process.platform !== 'win32') throw new Error('Build the Windows installer on Windows');

step('1/3  Backend bundle');
if (reuse && fs.existsSync(path.join(repo, 'installer', 'staging', 'backend', 'bundle.json'))) console.log('  reusing installer/staging/backend (--reuse)');
else node('build-backend.mjs');

step('2/3  Runtimes (Node, PostgreSQL, WinSW, VC++) — verified against vendor.json');
node('fetch-vendor.mjs');

step('3/3  App + installer (electron-vite + electron-builder)');
execFileSync('npm', ['run', 'build:win'], { cwd: frontend, stdio: 'inherit', shell: true });

// What went in: the packaged program folder must hold the whole shop server.
const unpacked = path.join(frontend, 'dist', 'win-unpacked', 'resources', 'server');
const must = [
  'backend/bundle.json',
  'backend/dist/src/server.js',
  'backend/node_modules/.prisma/client/query_engine-windows.dll.node',
  'backend/node_modules/@prisma/engines/schema-engine-windows.exe',
  'node/node.exe',
  'pgsql/bin/postgres.exe',
  'pgsql/bin/pg_dump.exe',
  'winsw/WinSW.exe',
  'vcredist/vc_redist.x64.exe',
  'setup/setup.mjs',
];
const missing = must.filter((f) => !fs.existsSync(path.join(unpacked, f)));
if (missing.length) throw new Error(`The packaged app is missing: ${missing.join(', ')}`);

const pkg = JSON.parse(fs.readFileSync(path.join(frontend, 'package.json'), 'utf8'));
const exe = path.join(frontend, 'dist', `GrocerEase-POS-Setup-${pkg.version}.exe`);
if (!fs.existsSync(exe)) throw new Error(`Installer not found: ${exe}`);
// A fingerprint next to the installer: copy both, then compare on the shop PC
// (PowerShell: Get-FileHash <exe> -Algorithm SHA256) — catches a damaged USB copy before NSIS does.
const { createHash } = await import('node:crypto');
const hash = createHash('sha256').update(fs.readFileSync(exe)).digest('hex').toUpperCase();
fs.writeFileSync(`${exe}.sha256.txt`, `${hash}  ${path.basename(exe)}\r\nSize: ${fs.statSync(exe).size} bytes\r\n`);
console.log(`\n✔ ${path.relative(repo, exe)} — ${(fs.statSync(exe).size / 1024 / 1024).toFixed(0)} MB`);
console.log(`  SHA-256 ${hash} (also in ${path.basename(exe)}.sha256.txt)`);
console.log('  contains the app + resources/server (backend, Node, PostgreSQL, WinSW, VC++ runtime, setup)');
