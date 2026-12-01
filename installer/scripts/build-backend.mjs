#!/usr/bin/env node
/**
 * Installer, phase A: build a self-contained backend folder for the one-.exe installer.
 *
 *   node installer/scripts/build-backend.mjs
 *
 * Output: installer/staging/backend/
 *   dist/            compiled backend (src, scripts, prisma seed) — no tests, no source maps
 *   prisma/          schema.prisma + migrations (the setup runs `migrate deploy` on the shop PC)
 *   node_modules/    runtime libraries only (+ the Prisma CLI and its Windows engines)
 *   package.json     runtime manifest (no scripts, no dev dependencies)
 *   bundle.json      what was built: version, newest migration, Node version, time
 *
 * Needs internet the first time (npm ci; Prisma engines are cached afterwards).
 * The folder lives outside Backend/ on purpose: Node looks for missing libraries in parent folders,
 * so a test inside Backend/ could quietly use the development node_modules.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const backend = path.join(repo, 'Backend');
const out = path.join(repo, 'installer', 'staging', 'backend');
const isWin = process.platform === 'win32';

const step = (msg) => console.log(`\n▶ ${msg}`);
function run(cmd, args, cwd, extraEnv = {}) {
  // npm / npx are .cmd files on Windows and need a shell there.
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: isWin && /^(npm|npx)$/.test(cmd), env: { ...process.env, ...extraEnv } });
}
function rm(p) {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); // Windows: antivirus / indexer locks
}
function copy(from, to, filter = () => true) {
  fs.cpSync(from, to, { recursive: true, filter: (src) => filter(src) });
}
function sizeOf(dir) {
  let total = 0;
  let files = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) {
      total += fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size;
      files++;
    }
  }
  return { mb: (total / 1024 / 1024).toFixed(1), files };
}

if (!isWin) console.warn('⚠ Not on Windows: the Prisma engines and native libraries will be for this OS, not for the shop PC.');

const pkg = JSON.parse(fs.readFileSync(path.join(backend, 'package.json'), 'utf8'));
for (const need of ['prisma', '@prisma/client']) {
  if (!pkg.dependencies?.[need]) throw new Error(`Backend/package.json: "${need}" must be a runtime dependency (the shop PC runs migrations)`);
}

step('Compile the backend (fresh dist/)');
rm(path.join(backend, 'dist'));
run('npx', ['tsc', '-p', 'tsconfig.build.json'], backend);

step(`Assemble ${path.relative(repo, out)}`);
rm(out);
fs.mkdirSync(out, { recursive: true });
copy(path.join(backend, 'dist'), path.join(out, 'dist'), (src) => !/\.map$/.test(src) && !/\.test\.js$/.test(src));
fs.mkdirSync(path.join(out, 'prisma'), { recursive: true });
fs.copyFileSync(path.join(backend, 'prisma', 'schema.prisma'), path.join(out, 'prisma', 'schema.prisma'));
copy(path.join(backend, 'prisma', 'migrations'), path.join(out, 'prisma', 'migrations'));
fs.copyFileSync(path.join(backend, 'package-lock.json'), path.join(out, 'package-lock.json'));
const runtimePkg = {
  name: pkg.name,
  version: pkg.version,
  private: true,
  description: 'GrocerEase POS API — runtime bundle for the Windows installer',
  engines: pkg.engines,
  dependencies: pkg.dependencies,
  devDependencies: pkg.devDependencies, // listed so `npm ci` accepts the lock file; --omit=dev skips them
};
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n');

step('Install runtime libraries only (npm ci --omit=dev)');
// PRISMA_SKIP_POSTINSTALL_GENERATE: generate explicitly below, against the bundled schema.
// --omit=peer: npm would otherwise add optional peers such as TypeScript (19 MB) that nothing needs at runtime.
run('npm', ['ci', '--omit=dev', '--omit=peer', '--no-audit', '--no-fund'], out, { PRISMA_SKIP_POSTINSTALL_GENERATE: '1' });

step('Generate the Prisma client for this bundle');
run(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'), 'generate'], out);

step('Trim files the shop PC never uses');
const nm = path.join(out, 'node_modules');
// Prisma: one query engine (next to the generated client) + the schema engine (migrations) are all that run.
// Their paths are given to Prisma explicitly (bundle.json → "engines"), so it never tries to download one.
rm(path.join(nm, '@prisma', 'engines', 'node_modules', '.cache')); // download cache
rm(path.join(nm, 'prisma', 'query_engine-windows.dll.node')); // duplicate
rm(path.join(nm, '@prisma', 'engines', 'query_engine-windows.dll.node')); // duplicate
// TypeScript (19 MB) is kept by npm as "devOptional" (a dev tool + an optional peer of the Prisma CLI, used
// only for a prisma.config.ts, which this project does not have). Nothing needs it at runtime.
rm(path.join(nm, 'typescript'));
const runtimeDir = path.join(nm, '@prisma', 'client', 'runtime');
for (const f of fs.readdirSync(runtimeDir)) {
  // WebAssembly engines for other databases and for edge runtimes — the native engine is used.
  if (/^(query_engine_bg|query_compiler_bg)\./.test(f) || /\.wasm$/.test(f)) rm(path.join(runtimeDir, f));
}
const argonPrebuilds = path.join(out, 'node_modules', 'argon2', 'prebuilds');
if (isWin && fs.existsSync(argonPrebuilds)) {
  for (const d of fs.readdirSync(argonPrebuilds)) if (d !== 'win32-x64') rm(path.join(argonPrebuilds, d));
}
for (const e of fs.readdirSync(path.join(out, 'node_modules'), { withFileTypes: true, recursive: true })) {
  if (e.isFile() && /\.(map|md|markdown|d\.ts|d\.mts|d\.cts)$/i.test(e.name) && !/^LICEN[CS]E/i.test(e.name)) {
    fs.rmSync(path.join(e.parentPath ?? e.path, e.name), { force: true });
  }
}
// The lock file served npm ci; the runtime manifest stays.
rm(path.join(out, 'package-lock.json'));

const migrations = fs
  .readdirSync(path.join(out, 'prisma', 'migrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const engines = {
  // Set as PRISMA_QUERY_ENGINE_LIBRARY / PRISMA_SCHEMA_ENGINE_BINARY when running the bundle.
  queryEngineLibrary: 'node_modules/.prisma/client/query_engine-windows.dll.node',
  schemaEngineBinary: 'node_modules/@prisma/engines/schema-engine-windows.exe',
};
for (const [k, rel] of Object.entries(engines)) {
  if (isWin && !fs.existsSync(path.join(out, rel))) throw new Error(`Prisma engine missing after trimming: ${k} (${rel})`);
}
const info = {
  name: pkg.name,
  version: pkg.version,
  schemaVersion: migrations.at(-1),
  migrations: migrations.length,
  engines,
  builtWithNode: process.version,
  platform: `${process.platform}-${process.arch}`,
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(out, 'bundle.json'), JSON.stringify(info, null, 2) + '\n');

const s = sizeOf(out);
console.log(`\n✔ Backend bundle ready: ${path.relative(repo, out)} — ${s.mb} MB, ${s.files} files`);
console.log(`  version ${info.version}, ${info.migrations} migrations (newest ${info.schemaVersion}), ${info.platform}`);
