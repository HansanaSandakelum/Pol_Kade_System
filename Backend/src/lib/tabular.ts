/** CSV / XLSX helpers for imports, exports and report downloads. */
import type { Response } from 'express';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

export interface Column {
  key: string;
  header: string;
  /** 'money' columns hold cents and are written as rupees */
  type?: 'text' | 'number' | 'money' | 'date';
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip UTF-8 BOM
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((v) => v.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const headers = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** A worksheet's link to its cell notes (comments, their VML shapes, threaded comments). */
const NOTE_RELATIONSHIP = /<Relationship\b[^>]*\bType="[^"]*\/(?:comments|vmlDrawing|threadedComment)"[^>]*(?:\/>|>\s*<\/Relationship>)/g;

/**
 * Remove the links from worksheets to their cell notes. Imports read cell values only, and ExcelJS crashes
 * ("Cannot read properties of undefined (reading 'comments')") on notes it doesn't expect: valid files that keep them
 * anywhere other than xl/commentsN.xml, e.g. xl/comments/comment1.xml as some tools write. The note files themselves
 * stay in the zip, unlinked, so ExcelJS never looks them up.
 */
export async function withoutCellNotes(buf: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  let changed = false;
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/_rels\/[^/]+\.rels$/i.test(n))) {
    const xml = await zip.file(name)!.async('string');
    const cleaned = xml.replace(NOTE_RELATIONSHIP, '');
    if (cleaned !== xml) {
      zip.file(name, cleaned);
      changed = true;
    }
  }
  return changed ? zip.generateAsync({ type: 'nodebuffer' }) : buf;
}

export async function parseXlsx(buf: Buffer): Promise<Record<string, string>[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await withoutCellNotes(buf)) as any);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const headers: string[] = [];
  ws.getRow(1).eachCell((cell, col) => (headers[col - 1] = String(cell.text ?? '').trim()));
  const out: Record<string, string>[] = [];
  ws.eachRow((row, idx) => {
    if (idx === 1) return;
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => (rec[h] = String(row.getCell(i + 1).text ?? '').trim()));
    if (Object.values(rec).some((v) => v !== '')) out.push(rec);
  });
  return out;
}

export async function parseUpload(file: { buffer: Buffer; originalname: string }): Promise<Record<string, string>[]> {
  return /\.xlsx$/i.test(file.originalname) ? parseXlsx(file.buffer) : parseCsv(file.buffer.toString('utf8'));
}

function cellValue(v: unknown, type?: Column['type']) {
  if (v === null || v === undefined) return '';
  if (type === 'money') return Number(v) / 100;
  if (type === 'date' && v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'object' && 'toNumber' in (v as any)) return (v as any).toNumber();
  return v as any;
}

export function toCsv(columns: Column[], rows: Record<string, unknown>[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.header)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => esc(cellValue(r[c.key], c.type))).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

export async function toXlsx(columns: Column[], rows: Record<string, unknown>[], sheetName = 'Data'): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName.slice(0, 31));
  ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: Math.max(12, c.header.length + 2) }));
  for (const r of rows) ws.addRow(Object.fromEntries(columns.map((c) => [c.key, cellValue(r[c.key], c.type)])));
  ws.getRow(1).font = { bold: true };
  columns.forEach((c, i) => {
    if (c.type === 'money') ws.getColumn(i + 1).numFmt = '#,##0.00';
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface Sheet {
  name: string;
  rows: Record<string, unknown>[];
  columns?: Column[];
}

const MONEY_KEY = /(amount|total|revenue|cogs|grossprofit|profit|tax|taxable|value|price|cost|variance|cash|float|balance|limit|outstanding|refund|sales|returns|discount|available|liability|current|d1_30|d31_60|d61_90|d90plus)/i;
const NOT_MONEY = /(count|qty|pct|bp|days|transactions|products|movements|items|openCards)$/i;

/** Derive columns from row keys; money-looking numeric fields are exported in rupees. */
export function autoColumns(rows: Record<string, unknown>[]): Column[] {
  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).filter((k) => {
    const v = rows.find((r) => r[k] !== null && r[k] !== undefined)?.[k];
    return v === undefined || typeof v !== 'object' || v instanceof Date || typeof v === 'bigint';
  });
  return keys.map((k) => {
    const v = rows.find((r) => r[k] !== null && r[k] !== undefined)?.[k];
    const numeric = typeof v === 'number' || typeof v === 'bigint';
    return { key: k, header: k, type: numeric && MONEY_KEY.test(k) && !NOT_MONEY.test(k) ? 'money' : v instanceof Date ? 'date' : undefined };
  });
}

/** Send one or more sheets. XLSX → all sheets; CSV → the sheet named by `section` (or the first). */
export async function sendSheets(res: Response, format: 'csv' | 'xlsx', filename: string, sheets: Sheet[], section?: string) {
  if (format === 'csv') {
    const s = sheets.find((x) => x.name === section) ?? sheets[0];
    const cols = s.columns ?? autoColumns(s.rows);
    return sendTable(res, 'csv', `${filename}${sheets.length > 1 ? `-${s.name}` : ''}`, cols, s.rows);
  }
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const cols = s.columns ?? autoColumns(s.rows);
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: Math.max(12, c.header.length + 2) }));
    for (const r of s.rows) ws.addRow(Object.fromEntries(cols.map((c) => [c.key, cellValue(r[c.key], c.type)])));
    ws.getRow(1).font = { bold: true };
    cols.forEach((c, i) => c.type === 'money' && (ws.getColumn(i + 1).numFmt = '#,##0.00'));
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}

export async function sendTable(res: Response, format: 'csv' | 'xlsx', filename: string, columns: Column[], rows: Record<string, unknown>[]) {
  if (format === 'xlsx') {
    const buf = await toXlsx(columns, rows, filename);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
    res.send(buf);
  } else {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
    res.send(toCsv(columns, rows));
  }
}

/** "1,250.50" (rupees) → 125050 cents; '' → null. */
export function rupeesToCents(v: string | undefined): bigint | null {
  if (v === undefined || v.trim() === '') return null;
  const num = Number(v.replace(/,/g, ''));
  if (!Number.isFinite(num) || num < 0) throw new Error(`Invalid amount "${v}"`);
  return BigInt(Math.round(num * 100));
}
