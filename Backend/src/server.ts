import http from 'node:http';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { buildApp } from './app';
import { logger } from './lib/logger';
import { startJobs, stopJobs } from './jobs';
import { databaseRole, prepareCloudDatabase } from './modules/cloud/database';
import { BLOCKED_PORTS } from './modules/sync/client';

async function main() {
  await prisma.$connect();
  // Keep shop and cloud databases apart (docs/SYNC.md).
  if (env.APP_MODE === 'cloud') {
    if (BLOCKED_PORTS.has(env.PORT)) {
      throw new Error(`PORT ${env.PORT} is blocked for web connections (Fetch "bad ports", e.g. 5060 = SIP) — the shop could never reach this cloud. Use another port, e.g. 5070.`);
    }
    logger.info(await prepareCloudDatabase(prisma), 'cloud database ready');
  } else if ((await databaseRole(prisma)) === 'cloud') {
    throw new Error('DATABASE_URL points at the cloud database — a shop server must use its own database');
  }
  const app = buildApp();
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EACCES' || err.code === 'EADDRINUSE') {
      logger.fatal(
        `Cannot listen on ${env.HOST}:${env.PORT} (${err.code}). Another program uses the port, or Windows reserved it ` +
          `(check: netsh interface ipv4 show excludedportrange protocol=tcp). See README → Troubleshooting.`,
      );
      console.error(`Cannot listen on ${env.HOST}:${env.PORT} (${err.code}). See README → Troubleshooting.`);
      process.exit(1);
    }
    throw err;
  });

  server.listen(env.PORT, env.HOST, () => {
    logger.info(`GrocerEase POS ${env.APP_MODE === 'cloud' ? 'cloud sync server' : 'API'} ${env.version} listening on http://${env.HOST}:${env.PORT}`);
    if (env.ENABLE_DOCS) logger.info(`API docs: http://${env.HOST}:${env.PORT}/docs`);
  });
  if (env.APP_MODE === 'shop') await startJobs();

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info(`${signal} received — shutting down`);
    if (env.APP_MODE === 'shop') stopJobs();
    server.close(async () => {
      await prisma.$disconnect();
      logger.info('stopped');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('message', (m) => m === 'shutdown' && shutdown('shutdown message')); // node-windows
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  console.error(err);
  process.exit(1);
});
