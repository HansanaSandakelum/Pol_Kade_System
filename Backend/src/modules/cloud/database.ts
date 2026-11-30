/**
 * Cloud database setup and the guard that keeps shop and cloud databases apart.
 *
 * The cloud database is a mirror of the shop's. It runs the same migrations, then:
 *  - every user trigger is switched off (append-only / no-delete guards, walk-in credit check,
 *    sync capture): they protect business rules on the shop, but would block a mirror from
 *    receiving the shop's rows;
 *  - every foreign key is made DEFERRABLE, so a batch is checked as a whole at commit.
 * Neither step needs superuser rights (only table ownership), so it works on Neon, Supabase or a VPS.
 *
 * A comment on the cloud_devices table marks a database as "the cloud". A shop server refuses to
 * start on a marked database, and the cloud refuses to prepare a database that already holds shop data.
 */
import type { Db } from '../../db/prisma';

const MARKER = 'grocerease cloud database';

export type DatabaseRole = 'cloud' | 'shop' | 'empty';

export async function databaseRole(db: Db): Promise<DatabaseRole> {
  const [t] = await db.$queryRaw<{ devices: string | null; customers: string | null }[]>`
    SELECT to_regclass('public.cloud_devices')::text AS devices, to_regclass('public.customers')::text AS customers`;
  if (t.devices) {
    const [m] = await db.$queryRaw<{ marker: string | null }[]>`
      SELECT obj_description(to_regclass('public.cloud_devices'), 'pg_class') AS marker`;
    if (m.marker === MARKER) return 'cloud';
  }
  if (!t.customers) return 'empty';
  const [c] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM customers`;
  return c.n > 0n ? 'shop' : 'empty';
}

/** Idempotent; run after every `migrate deploy` on the cloud (the cloud server also runs it at start-up). */
export async function prepareCloudDatabase(db: Db) {
  const role = await databaseRole(db);
  if (role === 'shop') {
    throw new Error(
      'Refusing to prepare this database as the cloud: it already holds shop data and is not marked as a cloud database. ' +
        'Point the cloud DATABASE_URL at a new, empty database (see docs/SYNC.md).',
    );
  }
  const [{ ok }] = await db.$queryRaw<{ ok: string | null }[]>`SELECT to_regclass('public.cloud_devices')::text AS ok`;
  if (!ok) throw new Error('The cloud database has no tables yet — run the migrations first (npm run cloud:migrate).');
  if (role === 'empty') await db.$executeRawUnsafe(`COMMENT ON TABLE "cloud_devices" IS '${MARKER}'`);

  const [r] = await db.$queryRaw<{ triggers: number; fks: number }[]>`
    SELECT
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND c.relnamespace = 'public'::regnamespace) AS triggers,
      (SELECT count(*)::int FROM pg_constraint
        WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND NOT condeferrable) AS fks`;
  if (r.triggers > 0) {
    await db.$executeRawUnsafe(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN SELECT DISTINCT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                 WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND c.relnamespace = 'public'::regnamespace LOOP
          EXECUTE format('ALTER TABLE %I DISABLE TRIGGER USER', r.relname);
        END LOOP;
      END $$`);
  }
  if (r.fks > 0) {
    await db.$executeRawUnsafe(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN SELECT con.conname, cl.relname FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid
                 WHERE con.contype = 'f' AND con.connamespace = 'public'::regnamespace AND NOT con.condeferrable LOOP
          EXECUTE format('ALTER TABLE %I ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', r.relname, r.conname);
        END LOOP;
      END $$`);
  }
  return { markedNow: role === 'empty', triggersDisabled: r.triggers, foreignKeysMadeDeferrable: r.fks };
}
