import { execSync } from 'node:child_process';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Apply all migrations to the separate test database once per run (non-destructive;
 * creates the database if it does not exist). Tests isolate themselves with TRUNCATE
 * in tests/helpers.ts, which refuses to run unless the database name ends in "_test".
 */
export default function setup() {
  const env = dotenv.config({ path: path.resolve(__dirname, '../.env.test'), quiet: true }).parsed ?? {};
  if (!/\/[^/?]+_test(\?|$)/.test(env.DATABASE_URL ?? '')) {
    throw new Error('.env.test DATABASE_URL must point to a database whose name ends with "_test"');
  }
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, ...env, NODE_ENV: 'test' },
    stdio: 'pipe',
  });
}
