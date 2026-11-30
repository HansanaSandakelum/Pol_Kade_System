/**
 * Applies a batch of shop changes to the cloud database (inside the caller's transaction).
 *
 * Consecutive operations on the same table with the same kind are sent as one statement:
 *   upsert → INSERT … SELECT FROM jsonb_populate_recordset … ON CONFLICT (pk) DO UPDATE … WHERE changed
 *   delete → DELETE … USING jsonb_populate_recordset … WHERE pk matches
 * Re-sending a row that is already identical changes nothing. Only the columns the shop sent are
 * written, so a cloud that is one migration ahead (an extra column) still accepts an older shop.
 * Table and column names are checked against the cloud's own catalogue before use.
 */
import type { Prisma } from '@prisma/client';
import { AppError } from '../../lib/errors';
import type { RowKey, SyncOp } from '../sync/queue';

type Tx = Prisma.TransactionClient;

export interface TableMeta {
  columns: Set<string>;
  pk: string[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const q = (name: string) => `"${name}"`;

/** Synced tables of the cloud database with their columns and primary key. */
export async function loadTableMeta(tx: Tx): Promise<Map<string, TableMeta>> {
  const rows = await tx.$queryRaw<{ t: string; cols: string[]; pk: string[] | null }[]>`
    SELECT s.t,
      (SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_attribute a
        WHERE a.attrelid = format('public.%I', s.t)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '') AS cols,
      grocerease_sync_pk_columns(format('public.%I', s.t)::regclass) AS pk
    FROM grocerease_sync_tables() AS s(t)`;
  return new Map(rows.filter((r) => r.pk).map((r) => [r.t, { columns: new Set(r.cols), pk: r.pk! }]));
}

function tableMeta(meta: Map<string, TableMeta>, table: string): TableMeta {
  const m = meta.get(table);
  if (!m) throw new AppError('VALIDATION_ERROR', `Table "${table}" is not synced to the cloud`);
  return m;
}

function checkKey(table: string, m: TableMeta, key: RowKey) {
  const cols = Object.keys(key);
  if (cols.length !== m.pk.length || !m.pk.every((c) => c in key)) {
    throw new AppError('VALIDATION_ERROR', `Wrong key for table "${table}": expected ${m.pk.join(', ')}`);
  }
}

async function upsertRun(tx: Tx, table: string, m: TableMeta, rows: string[]) {
  const first = JSON.parse(rows[0]) as Record<string, unknown>;
  if (!first || typeof first !== 'object' || Array.isArray(first)) throw new AppError('VALIDATION_ERROR', `Row for "${table}" is not an object`);
  const cols = Object.keys(first);
  for (const c of cols) {
    if (!IDENT.test(c)) throw new AppError('VALIDATION_ERROR', `Bad column name "${c}"`);
    if (!m.columns.has(c)) {
      throw new AppError('SCHEMA_MISMATCH', `The cloud database has no column "${table}.${c}" — update the cloud server first`);
    }
  }
  if (!m.pk.every((c) => cols.includes(c))) throw new AppError('VALIDATION_ERROR', `Row for "${table}" is missing its key`);
  for (const r of rows) {
    const o = JSON.parse(r);
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new AppError('VALIDATION_ERROR', `Row for "${table}" is not an object`);
  }

  const list = cols.map(q).join(', ');
  const rest = cols.filter((c) => !m.pk.includes(c));
  const onConflict = rest.length
    ? `DO UPDATE SET ${rest.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(', ')}
       WHERE (${rest.map((c) => `t.${q(c)}`).join(', ')}) IS DISTINCT FROM (${rest.map((c) => `EXCLUDED.${q(c)}`).join(', ')})`
    : 'DO NOTHING';
  await tx.$executeRawUnsafe(
    `INSERT INTO ${q(table)} AS t (${list})
     SELECT ${list} FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb)
     ON CONFLICT (${m.pk.map(q).join(', ')}) ${onConflict}`,
    `[${rows.join(',')}]`,
  );
}

async function deleteRun(tx: Tx, table: string, m: TableMeta, keys: RowKey[]) {
  for (const k of keys) checkKey(table, m, k);
  const on = m.pk.map((c) => `t.${q(c)} = k.${q(c)}`).join(' AND ');
  await tx.$executeRawUnsafe(
    `DELETE FROM ${q(table)} t USING jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb) k WHERE ${on}`,
    JSON.stringify(keys),
  );
}

export async function applyOps(tx: Tx, ops: SyncOp[], meta: Map<string, TableMeta>) {
  let i = 0;
  while (i < ops.length) {
    const head = ops[i];
    let j = i + 1;
    while (j < ops.length && ops[j].op === head.op && ops[j].table === head.table) j++;
    const run = ops.slice(i, j);
    const m = tableMeta(meta, head.table);
    if (head.op === 'upsert') {
      for (const o of run) checkKey(head.table, m, o.key);
      await upsertRun(tx, head.table, m, run.map((o) => (o as Extract<SyncOp, { op: 'upsert' }>).row));
    } else {
      await deleteRun(tx, head.table, m, run.map((o) => o.key));
    }
    i = j;
  }
}
