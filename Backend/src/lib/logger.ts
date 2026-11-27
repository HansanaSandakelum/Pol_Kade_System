import fs from 'node:fs';
import pino from 'pino';
import { env } from '../config/env';

function buildLogger() {
  if (env.NODE_ENV === 'test' || env.LOG_LEVEL === 'silent') return pino({ level: 'silent' });
  fs.mkdirSync(env.LOG_DIR, { recursive: true });
  const transport = pino.transport({
    targets: [
      {
        target: 'pino-roll',
        level: env.LOG_LEVEL,
        options: {
          file: `${env.LOG_DIR}/api`,
          frequency: 'daily',
          dateFormat: 'yyyy-MM-dd',
          extension: '.log',
          mkdir: true,
          limit: { count: 30 },
        },
      },
      { target: 'pino/file', level: env.LOG_LEVEL, options: { destination: 1 } },
    ],
  });
  return pino({ level: env.LOG_LEVEL, base: { app: 'grocerease-pos-api' } }, transport);
}

export const logger = buildLogger();
