/**
 * Cloud server: print a one-time pairing code for the shop PC (valid 30 minutes, or minutes given).
 *
 *   Mock cloud on this PC:  npm run cloud:pair-code [minutes]
 *   Real host (in the Backend folder):  node dist/scripts/cloud-pair-code.js [minutes]
 *   Over HTTP:              POST /api/v1/cloud/pairing-codes  with  Authorization: Bearer <CLOUD_ADMIN_TOKEN>
 */
import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { databaseRole } from '../src/modules/cloud/database';
import { createPairingCode } from '../src/modules/cloud/service';

async function main() {
  if (env.APP_MODE !== 'cloud') throw new Error('APP_MODE must be "cloud" (use .env.cloud or set it on the host)');
  if ((await databaseRole(prisma)) !== 'cloud') throw new Error('The cloud database is not set up yet — run: npm run cloud:migrate');
  const minutes = Number(process.argv[2] ?? 30);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error('Minutes must be 1–1440');
  const { code, expiresAt } = await createPairingCode(prisma, minutes);
  console.log(`\n  Pairing code:  ${code}\n  Valid until:   ${expiresAt.toLocaleString()}\n`);
  console.log('  On the shop PC: Setup → Cloud sync → enter the cloud address and this code.\n');
}

main()
  .catch((err) => {
    console.error(`✖ ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
