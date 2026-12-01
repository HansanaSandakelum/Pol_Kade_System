import type { Db } from '../../db/prisma';

/** Name of the newest applied migration — identifies the database layout. Shop and cloud compare it. */
export async function schemaVersion(db: Db): Promise<string> {
  const [r] = await db.$queryRaw<{ name: string }[]>`
    SELECT migration_name AS name FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY migration_name DESC LIMIT 1`;
  return r?.name ?? '';
}

export async function hasMigration(db: Db, name: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ n: number }[]>`
    SELECT 1 AS n FROM _prisma_migrations
    WHERE migration_name = ${name} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  return rows.length > 0;
}
