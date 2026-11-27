import { Prisma, PrismaClient } from '@prisma/client';
import { logger } from '../lib/logger';

// ── Global JSON serialization: BigInt cents → number, Decimal qty → number ──
declare global {
  interface BigInt {
    toJSON(): number;
  }
}
BigInt.prototype.toJSON = function toJSON(this: bigint) {
  if (this > BigInt(Number.MAX_SAFE_INTEGER) || this < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('BigInt outside the safe JSON range');
  }
  return Number(this);
};
(Prisma.Decimal.prototype as any).toJSON = function toJSON(this: Prisma.Decimal) {
  return this.toNumber();
};

export const prisma = new PrismaClient({
  log: [
    { level: 'warn', emit: 'event' },
    { level: 'error', emit: 'event' },
  ],
});
prisma.$on('warn', (e) => logger.warn(e, 'prisma warning'));
prisma.$on('error', (e) => logger.error(e, 'prisma error'));

export type Tx = Prisma.TransactionClient;
export type Db = PrismaClient | Tx;

const RETRYABLE_PG = new Set(['40001', '40P01']);

export function isRetryableDbError(err: unknown): boolean {
  const e = err as any;
  if (!e) return false;
  if (e.code === 'P2034') return true; // Prisma: write conflict / deadlock
  const pgCode = e.meta?.code ?? e.meta?.database_error_code ?? e.code;
  if (RETRYABLE_PG.has(pgCode)) return true;
  const msg = String(e.message ?? '');
  return msg.includes('deadlock detected') || msg.includes('could not serialize access') || msg.includes('40P01') || msg.includes('40001');
}

/**
 * Run `fn` in one interactive transaction (READ COMMITTED + explicit row locks).
 * Retries automatically (max 3 attempts) on serialization failures and deadlocks.
 */
export async function withTx<T>(
  fn: (tx: Tx) => Promise<T>,
  opts: { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number } = {},
): Promise<T> {
  let attempt = 0;
  for (;;) {
    attempt++;
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: opts.isolationLevel ?? Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: opts.timeout ?? 30_000,
        maxWait: 10_000,
      });
    } catch (err) {
      if (attempt < 3 && isRetryableDbError(err)) {
        logger.warn({ attempt, err: (err as Error).message }, 'retrying transaction');
        await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
        continue;
      }
      throw err;
    }
  }
}
