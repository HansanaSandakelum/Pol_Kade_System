import type { Db } from '../../db/prisma';

/**
 * Synced tables in foreign-key order: a table comes after every table it points to, so rows can be
 * inserted parents-first (a restore). Self-references (categories.parent_id) are left to the caller.
 */
export async function tablesInInsertOrder(db: Db): Promise<string[]> {
  const tables = (await db.$queryRaw<{ t: string }[]>`SELECT grocerease_sync_tables() AS t`).map((r) => r.t);
  const fks = await db.$queryRaw<{ child: string; parent: string }[]>`
    SELECT c.relname::text AS child, p.relname::text AS parent
    FROM pg_constraint fk
    JOIN pg_class c ON c.oid = fk.conrelid
    JOIN pg_class p ON p.oid = fk.confrelid
    WHERE fk.contype = 'f' AND fk.connamespace = 'public'::regnamespace AND fk.conrelid <> fk.confrelid`;
  const set = new Set(tables);
  const parents = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const f of fks) if (set.has(f.child) && set.has(f.parent)) parents.get(f.child)!.add(f.parent);

  const out: string[] = [];
  const done = new Set<string>();
  let pending = [...tables].sort();
  while (pending.length) {
    const ready = pending.filter((t) => [...parents.get(t)!].every((p) => done.has(p)));
    const take = ready.length ? ready : [pending[0]]; // a cycle (none today): take one anyway
    for (const t of take) {
      out.push(t);
      done.add(t);
    }
    pending = pending.filter((t) => !done.has(t));
  }
  return out;
}

/** Single-column self-references, e.g. categories.parent_id → categories.id. */
export async function selfReferences(db: Db): Promise<Map<string, { column: string; references: string }>> {
  const rows = await db.$queryRaw<{ t: string; col: string; ref: string }[]>`
    SELECT c.relname::text AS t, a.attname::text AS col, r.attname::text AS ref
    FROM pg_constraint fk
    JOIN pg_class c ON c.oid = fk.conrelid
    JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = fk.conkey[1]
    JOIN pg_attribute r ON r.attrelid = fk.confrelid AND r.attnum = fk.confkey[1]
    WHERE fk.contype = 'f' AND fk.conrelid = fk.confrelid AND array_length(fk.conkey, 1) = 1
      AND fk.connamespace = 'public'::regnamespace`;
  return new Map(rows.map((r) => [r.t, { column: r.col, references: r.ref }]));
}
