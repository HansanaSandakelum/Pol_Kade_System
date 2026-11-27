/**
 * Installs "GrocerEase POS API" as a Windows service (auto-start with Windows, auto-restart on crash).
 * Run from an Administrator terminal:  npm run service:install
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..');
const script = path.join(root, 'dist', 'src', 'server.js');

if (process.platform !== 'win32') {
  console.error('Windows only. On Linux use systemd, on macOS launchd.');
  process.exit(1);
}
if (!fs.existsSync(script)) {
  console.error(`Build first (npm run build) — missing ${script}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(root, '.env'))) {
  console.error('Missing .env — run scripts\\create-db.ps1 first (see README step 4).');
  process.exit(1);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Service } = require('node-windows');

const svc = new Service({
  name: 'GrocerEase POS API',
  description: 'GrocerEase POS local API (http://127.0.0.1:5050). Needs PostgreSQL.',
  script,
  workingDirectory: root,
  env: [{ name: 'NODE_ENV', value: 'production' }],
  // restart policy: wait 2 s, growing by 50 %, up to 40 restarts before giving up
  wait: 2,
  grow: 0.5,
  maxRestarts: 40,
  stopparentfirst: true,
});

svc.on('install', () => {
  console.log('✔ Service installed. Starting…');
  svc.start();
});
svc.on('alreadyinstalled', () => console.log('• Service is already installed. Use: npm run service:uninstall to remove it first.'));
svc.on('start', () => console.log('✔ Service started. Check http://localhost:5050/api/v1/health'));
svc.on('error', (e: unknown) => console.error('Service error:', e));
svc.install();
