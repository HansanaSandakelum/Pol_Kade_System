#!/usr/bin/env node
/**
 * Installer, phase B: download the third-party runtimes listed in installer/vendor.json into installer/vendor/.
 *
 *   node installer/scripts/fetch-vendor.mjs          download + verify + unpack (cached in vendor/_downloads)
 *   node installer/scripts/fetch-vendor.mjs --pin    also record the checksum of items that have none yet
 *
 * Every file must match its sha256 in vendor.json. Node.js is also checked against nodejs.org's official
 * SHASUMS256.txt. Items without a published checksum (PostgreSQL ZIP, WinSW) are pinned once with --pin
 * (review vendor.json and commit it); after that a changed file is refused.
 *
 * Output (git-ignored):
 *   vendor/node/node.exe   vendor/pgsql/{bin,lib,share}   vendor/winsw/WinSW.exe   vendor/vcredist/vc_redist.x64.exe
 *   vendor/manifest.json   what is unpacked (id, version, sha256, size)
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const manifestFile = path.join(root, 'vendor.json');
const vendor = path.join(root, 'vendor');
const downloads = path.join(vendor, '_downloads');
const pin = process.argv.includes('--pin');
const isWin = process.platform === 'win32';

const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
fs.mkdirSync(downloads, { recursive: true });

const rm = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function sha256(file) {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

async function download(url, to) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status} ${url}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  let got = 0;
  let shown = 0;
  const tmp = `${to}.part`;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => {
    got += c.length;
    if (total && got - shown > total / 20) {
      shown = got;
      process.stdout.write(`\r    ${mb(got)} / ${mb(total)}`);
    }
  });
  await pipeline(body, fs.createWriteStream(tmp));
  if (total) process.stdout.write(`\r    ${mb(got)} / ${mb(total)}\n`);
  fs.renameSync(tmp, to);
}

async function officialChecksum(url, fileName) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cannot read official checksums: HTTP ${res.status} ${url}`);
  const line = (await res.text()).split('\n').find((l) => l.trim().endsWith(`  ${fileName}`));
  if (!line) throw new Error(`${fileName} is not listed in ${url}`);
  return line.split(/\s+/)[0].toLowerCase();
}

/** Unpack a ZIP with Windows' own tar.exe (bsdtar reads ZIP); git-bash's GNU tar cannot. */
function unzip(zip, to) {
  const tar = isWin ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'unzip';
  fs.mkdirSync(to, { recursive: true });
  if (isWin) execFileSync(tar, ['-xf', zip, '-C', to], { stdio: 'inherit' });
  else execFileSync(tar, ['-q', zip, '-d', to], { stdio: 'inherit' });
}

function dirSize(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) n += fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size;
  }
  return n;
}

const installed = fs.existsSync(path.join(vendor, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(vendor, 'manifest.json'), 'utf8')) : {};
let pinned = false;

for (const item of manifest.items) {
  console.log(`\n▶ ${item.id} ${item.version} — ${item.name}`);
  const fileName = decodeURIComponent(new URL(item.url).pathname.split('/').pop());
  const cached = path.join(downloads, fileName);
  const target = path.join(vendor, item.into);

  if (!fs.existsSync(cached)) {
    console.log(`  downloading ${item.url}`);
    await download(item.url, cached);
  } else console.log(`  cached: ${path.relative(root, cached)}`);

  const actual = await sha256(cached);
  if (item.officialChecksums) {
    const official = await officialChecksum(item.officialChecksums, fileName);
    if (official !== actual) {
      rm(cached);
      throw new Error(`${item.id}: checksum does not match the official one (${official}) — download deleted, try again`);
    }
    console.log('  ✔ matches the official checksum');
  }
  if (item.sha256) {
    if (item.sha256.toLowerCase() !== actual) {
      rm(cached);
      throw new Error(`${item.id}: checksum ${actual} does not match vendor.json (${item.sha256}) — download deleted. If the publisher really changed the file, review it and update vendor.json.`);
    }
    console.log('  ✔ matches vendor.json');
  } else if (pin) {
    item.sha256 = actual;
    pinned = true;
    console.log(`  ✔ pinned sha256 ${actual} (review and commit installer/vendor.json)`);
  } else {
    throw new Error(`${item.id}: no sha256 in vendor.json yet — check the source, then run with --pin`);
  }

  if (installed[item.id]?.sha256 === actual && fs.existsSync(target)) {
    console.log(`  ✔ already unpacked in ${path.relative(root, target)}`);
    continue;
  }
  rm(target);
  if (item.zip) {
    const tmp = path.join(vendor, `_unpack_${item.id}`);
    rm(tmp);
    unzip(cached, tmp);
    let src = tmp;
    if (item.zip.stripRoot) {
      const entries = fs.readdirSync(tmp);
      if (entries.length !== 1) throw new Error(`${item.id}: expected one top folder in the ZIP, found ${entries.join(', ')}`);
      src = path.join(tmp, entries[0]);
    }
    if (item.zip.keep) {
      fs.mkdirSync(target, { recursive: true });
      for (const f of item.zip.keep) fs.copyFileSync(path.join(src, f), path.join(target, f));
    } else {
      for (const d of item.zip.dropDirs ?? []) rm(path.join(src, d));
      if (item.zip.dropFiles) {
        const re = new RegExp(item.zip.dropFiles, 'i');
        for (const e of fs.readdirSync(src, { withFileTypes: true, recursive: true })) {
          if (e.isFile() && re.test(e.name)) rm(path.join(e.parentPath ?? e.path, e.name));
        }
      }
      fs.renameSync(src, target);
    }
    rm(tmp);
  } else {
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(cached, path.join(target, item.file));
  }
  installed[item.id] = { version: item.version, sha256: actual, size: dirSize(target), unpackedAt: new Date().toISOString() };
  console.log(`  ✔ unpacked to ${path.relative(root, target)} (${mb(installed[item.id].size)})`);
}

if (pinned) fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(vendor, 'manifest.json'), JSON.stringify(installed, null, 2) + '\n');
const total = Object.values(installed).reduce((a, i) => a + i.size, 0);
console.log(`\n✔ Vendor runtimes ready in ${path.relative(path.dirname(root), vendor)} — ${mb(total)} unpacked`);
for (const [id, i] of Object.entries(installed)) console.log(`  ${id.padEnd(11)} ${i.version.padEnd(10)} ${mb(i.size).padStart(9)}  sha256 ${i.sha256.slice(0, 16)}…`);
