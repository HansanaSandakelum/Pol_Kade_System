/** Removes the "GrocerEase POS API" Windows service. Run from an Administrator terminal. */
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Service } = require('node-windows');

const svc = new Service({
  name: 'GrocerEase POS API',
  script: path.resolve(__dirname, '..', 'src', 'server.js'),
});
svc.on('uninstall', () => console.log('✔ Service removed.'));
svc.on('alreadyuninstalled', () => console.log('• Service was not installed.'));
svc.on('error', (e: unknown) => console.error('Service error:', e));
svc.uninstall();
