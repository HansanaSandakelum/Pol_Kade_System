import type { Tx } from '../db/prisma';
import { dateOnly, ymdCompact } from './dates';

/**
 * Next receipt sequence for (register, business date). The upsert row-locks the
 * counter until the transaction commits, so two sales can never share a number.
 */
export async function nextReceiptSeq(tx: Tx, registerId: string, businessDateYmd: string): Promise<number> {
  const rows = await tx.$queryRaw<{ last_seq: number }[]>`
    INSERT INTO receipt_sequences (register_id, business_date, last_seq)
    VALUES (${registerId}::uuid, ${dateOnly(businessDateYmd)}::date, 1)
    ON CONFLICT (register_id, business_date)
    DO UPDATE SET last_seq = receipt_sequences.last_seq + 1
    RETURNING last_seq`;
  return Number(rows[0].last_seq);
}

/** {OUTLET}-{REGISTER}-{YYYYMMDD}-{SEQ:4} */
export function formatReceiptNo(outletCode: string, registerCode: string, ymd: string, seq: number) {
  return `${outletCode}-${registerCode}-${ymdCompact(ymd)}-${String(seq).padStart(4, '0')}`;
}

/** Generic atomic document counter, e.g. nextDocNo(tx, 'GRN', 2026) → "GRN-2026-00001". */
export async function nextDocNo(tx: Tx, prefix: string, period: string, pad = 5): Promise<string> {
  const key = `${prefix}-${period}`;
  const rows = await tx.$queryRaw<{ last_seq: number }[]>`
    INSERT INTO doc_sequences (key, last_seq) VALUES (${key}, 1)
    ON CONFLICT (key) DO UPDATE SET last_seq = doc_sequences.last_seq + 1
    RETURNING last_seq`;
  return `${key}-${String(rows[0].last_seq).padStart(pad, '0')}`;
}
