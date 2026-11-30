import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

// In test mode .env.test must win over anything already loaded: @prisma/client auto-loads `.env`
// as soon as it is imported, which would otherwise point test scripts at the dev database.
const isTest = process.env.NODE_ENV === 'test';
// ENV_FILE picks another settings file, e.g. ENV_FILE=.env.cloud for the mock cloud server.
dotenv.config({
  path: path.resolve(process.cwd(), process.env.ENV_FILE ?? (isTest ? '.env.test' : '.env')),
  override: isTest,
  quiet: true,
});

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(5050),
  TZ: z.string().default('Asia/Colombo'),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  PIN_PEPPER: z.string().optional(),
  CORS_ORIGINS: z.string().default('null,file://'),
  PG_BIN_PATH: z.string().default(''),
  /** Development only: run pg_dump / pg_restore inside this docker container. */
  PG_DOCKER_CONTAINER: z.string().default(''),
  BACKUP_DIR: z.string().default('./backups'),
  UPLOAD_DIR: z.string().default('./uploads'),
  LOG_DIR: z.string().default('./logs'),
  ENABLE_DOCS: z
    .string()
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** shop = the POS API on the shop PC (default). cloud = the cloud sync server (docs/SYNC.md). */
  APP_MODE: z.enum(['shop', 'cloud']).default('shop'),
  /** cloud mode: secret for creating pairing codes (POST /api/v1/cloud/pairing-codes). */
  CLOUD_ADMIN_TOKEN: z.string().min(32, 'CLOUD_ADMIN_TOKEN must be at least 32 characters').optional(),
});

const parsed = EnvSchema.superRefine((v, ctx) => {
  if (v.APP_MODE === 'cloud' && !v.CLOUD_ADMIN_TOKEN) ctx.addIssue({ code: 'custom', path: ['CLOUD_ADMIN_TOKEN'], message: 'required when APP_MODE=cloud' });
}).safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration (.env):');
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.')}: ${issue.message}`);
  process.exit(1);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require(path.resolve(__dirname, '../../package.json').replace(/dist[\\/]package\.json$/, 'package.json'));

export const env = {
  ...parsed.data,
  BACKUP_DIR: path.resolve(parsed.data.BACKUP_DIR),
  UPLOAD_DIR: path.resolve(parsed.data.UPLOAD_DIR),
  LOG_DIR: path.resolve(parsed.data.LOG_DIR),
  corsOrigins: parsed.data.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  pinPepper: parsed.data.PIN_PEPPER ?? parsed.data.JWT_SECRET,
  version: String(pkg.version ?? '0.0.0'),
};
export type Env = typeof env;
