/**
 * Cloud server: create / update the cloud database, then prepare it as a mirror
 * (switch off the shop's safety triggers, make foreign keys deferrable). Safe to run again.
 *
 *   Mock cloud on this PC:  npm run cloud:migrate          (reads .env.cloud)
 *   Real host:              npx tsx scripts/cloud-migrate.ts  (with the variables set by the host)
 *
 * Run it after every update of the cloud server — before updating the shop PC.
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { databaseRole, prepareCloudDatabase } from '../src/modules/cloud/database';
import { schemaVersion } from '../src/modules/sync/schema';

async function main() {
  if (env.APP_MODE !== 'cloud') throw new Error('APP_MODE must be "cloud" (use .env.cloud or set it on the host)');
  if ((await databaseRole(prisma)) === 'shop') throw new Error('DATABASE_URL points at a database with shop data — the cloud needs its own, empty database');
  const db = new URL(env.DATABASE_URL).pathname.slice(1);
  console.log(`Applying migrations to the cloud database "${db}"…`);
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: env.DATABASE_URL },
    stdio: 'inherit',
  });
  const r = await prepareCloudDatabase(prisma);
  console.log(`✔ Cloud database ready (${await schemaVersion(prisma)})`, r);
}

main()
  .catch((err) => {
    console.error(`✖ ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
