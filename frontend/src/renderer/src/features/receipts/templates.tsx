import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Ledger, Sale, SessionReport, Settings } from '@renderer/types/api';
import { formatMoney } from '@renderer/lib/money';
import { fmtDateTime, fmtDay, fmtQty, ledgerTypeLabel } from '@renderer/lib/format';
import { Code128 } from './code128';

const PAY_LABEL: Record<string, string> = { cash: 'Cash', card: 'Card', credit: 'Credit (on account)', qr: 'QR payment', bank: 'Bank transfer', cheque: 'Cheque', gift_card: 'Gift card', store_credit: 'Store credit', loyalty: 'Loyalty points' };

function css(widthMm: 58 | 80) {
  const w = widthMm === 58 ? 48 : 72; // printable width
  return `
  @page { size: ${widthMm}mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Segoe UI', Arial, sans-serif; font-size: ${widthMm === 58 ? 10 : 12}px; color: #000; }
  .r { width: ${w}mm; margin: 0 auto; padding: 3mm 0 6mm; }
  .c { text-align: center; } .b { font-weight: 700; } .big { font-size: 1.5em; } .sm { font-size: 0.85em; }
  .row { display: flex; justify-content: space-between; gap: 4px; } .row > span:last-child { text-align: right; white-space: nowrap; }
  hr { border: 0; border-top: 1px dashed #000; margin: 2mm 0; }
  table { width: 100%; border-collapse: collapse; } td { vertical-align: top; padding: 0.5mm 0; } td.n { text-align: right; white-space: nowrap; }
  .sig { margin-top: 10mm; border-top: 1px solid #000; padding-top: 1mm; text-align: center; }
  .cut { page-break-after: always; }
  `;
}

const html = (widthMm: 58 | 80, body: ReactNode, title = 'Receipt') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${css(widthMm)}</style></head><body>${renderToStaticMarkup(<>{body}</>)}</body></html>`;

function Header({ s }: { s: Settings }) {
  return (
    <div className="c">
      <div className="b big">{s.shop.name}</div>
      {s.shop.address && <div>{s.shop.address}</div>}
      {s.shop.phone && <div>Tel: {s.shop.phone}</div>}
      {s.shop.regNo && <div className="sm">Reg. No: {s.shop.regNo}</div>}
    </div>
  );
}

function Row({ l, r, b }: { l: ReactNode; r: ReactNode; b?: boolean }) {
  return (
    <div className={`row${b ? ' b' : ''}`}>
      <span>{l}</span>
      <span>{r}</span>
    </div>
  );
}

function SaleBody({ sale, s, copy }: { sale: Sale; s: Settings; copy?: string }) {
  const discounts = sale.lineDiscountTotal + sale.cartDiscountTotal;
  const savings = discounts + sale.promoDiscountTotal;
  const credit = sale.customer?.credit;
  const creditPaid = sale.payments.filter((p) => p.method === 'credit').reduce((a, p) => a + p.amount, 0);
  return (
    <div className="r">
      <Header s={s} />
      <hr />
      {copy && <div className="c b">{copy}</div>}
      {sale.status === 'voided' && <div className="c b">*** VOIDED ***</div>}
      <Row l="Receipt" r={<b>{sale.receiptNo}</b>} />
      <Row l="Date" r={fmtDateTime(sale.createdAt)} />
      <Row l="Cashier" r={sale.cashier?.name ?? ''} />
      <Row l="Register" r={sale.register?.code ?? ''} />
      {sale.customer && !sale.customer.isWalkInDefault && <Row l="Customer" r={`${sale.customer.name}${sale.customer.phone ? ` (${sale.customer.phone})` : ''}`} />}
      <hr />
      <table>
        <tbody>
          {sale.lines.map((l) => (
            <tr key={l.id}>
              <td>
                {l.nameSnapshot}
                <div className="sm">
                  {fmtQty(l.qty)} × {formatMoney(l.unitPrice, { symbol: false })}
                  {l.promoDiscount > 0 && ` (promo -${formatMoney(l.promoDiscount, { symbol: false })})`}
                  {l.lineDiscount > 0 && ` (disc -${formatMoney(l.lineDiscount, { symbol: false })})`}
                </div>
              </td>
              <td className="n">{formatMoney(l.lineTotal + l.cartDiscountAlloc, { symbol: false })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <hr />
      <Row l="Subtotal" r={formatMoney(sale.subtotal)} />
      {sale.promoDiscountTotal > 0 && <Row l="Promotions" r={`-${formatMoney(sale.promoDiscountTotal)}`} />}
      {discounts > 0 && <Row l="Discounts" r={`-${formatMoney(discounts)}`} />}
      {s.tax.enabled && sale.taxTotal > 0 && <Row l={s.tax.pricesIncludeTax ? 'Tax (incl.)' : 'Tax'} r={formatMoney(sale.taxTotal)} />}
      {sale.rounding !== 0 && <Row l="Rounding" r={formatMoney(sale.rounding)} />}
      <Row l={<span className="big">TOTAL</span>} r={<span className="big">{formatMoney(sale.total)}</span>} b />
      <hr />
      {sale.payments.map((p) => (
        <Row key={p.id} l={`${PAY_LABEL[p.method] ?? p.method}${p.reference ? ` ${p.reference}` : ''}`} r={formatMoney(p.amount)} />
      ))}
      {sale.changeGiven > 0 && <Row l="Change" r={formatMoney(sale.changeGiven)} b />}
      {savings > 0 && (
        <div className="c b" style={{ marginTop: '2mm' }}>
          You saved {formatMoney(savings)}!
        </div>
      )}
      {credit && creditPaid > 0 && (
        <>
          <hr />
          <div className="c b">CREDIT</div>
          <Row l="Previous balance" r={formatMoney(credit.balance - creditPaid)} />
          <Row l="This bill (credit)" r={formatMoney(creditPaid)} />
          <Row l="New balance" r={formatMoney(credit.balance)} b />
          <Row l="Credit limit" r={formatMoney(credit.creditLimit)} />
          {(credit.dueDate || sale.creditBill?.dueDate) && <Row l="Due date" r={fmtDay(sale.creditBill?.dueDate ?? credit.dueDate)} b />}
        </>
      )}
      {sale.loyaltyEarned > 0 && <Row l="Points earned" r={`${sale.loyaltyEarned} (total ${sale.customer?.loyaltyPoints ?? 0})`} />}
      <hr />
      <div className="c">
        <Code128 value={sale.receiptNo} />
      </div>
      <div className="c sm">{s.shop.receiptFooter}</div>
    </div>
  );
}

export function saleReceiptHtml(sale: Sale, s: Settings, widthMm: 58 | 80) {
  return html(widthMm, <SaleBody sale={sale} s={s} />, sale.receiptNo);
}

/** Credit slip: customer copy + shop copy with a signature line. */
export function creditSlipHtml(sale: Sale, s: Settings, widthMm: 58 | 80) {
  const sign = (
    <div className="r">
      <div className="sig">Customer signature</div>
    </div>
  );
  return html(
    widthMm,
    <>
      <div className="cut">
        <SaleBody sale={sale} s={s} copy="CREDIT SLIP — CUSTOMER COPY" />
      </div>
      <SaleBody sale={sale} s={s} copy="CREDIT SLIP — SHOP COPY" />
      {sign}
    </>,
    `Credit slip ${sale.receiptNo}`,
  );
}

export function sessionReportHtml(r: SessionReport, s: Settings, widthMm: 58 | 80, kind: 'X' | 'Z') {
  const m = (v: number | null | undefined) => formatMoney(v ?? 0);
  return html(
    widthMm,
    <div className="r">
      <Header s={s} />
      <hr />
      <div className="c b big">{kind}-REPORT</div>
      <Row l="Register" r={r.session.registerCode} />
      <Row l="Business date" r={fmtDay(r.session.businessDate)} />
      <Row l="Opened" r={fmtDateTime(r.session.openedAt)} />
      {r.session.closedAt && <Row l="Closed" r={fmtDateTime(r.session.closedAt)} />}
      <Row l="Printed" r={fmtDateTime(new Date())} />
      <hr />
      <Row l="Sales" r={`${r.sales.count}`} />
      <Row l="Sales total" r={m(r.sales.total)} b />
      <Row l="Items sold" r={fmtQty(r.sales.itemsSold)} />
      <Row l="Discounts" r={m(r.sales.manualDiscounts)} />
      <Row l="Promotions" r={m(r.sales.promoDiscounts)} />
      {r.sales.tax > 0 && <Row l="Tax" r={m(r.sales.tax)} />}
      <Row l="Receipts" r={`${r.sales.firstReceiptNo ?? '-'} … ${r.sales.lastReceiptNo?.slice(-4) ?? '-'}`} />
      <hr />
      <div className="b">Payments</div>
      {r.payments.map((p) => (
        <Row key={p.method} l={`${PAY_LABEL[p.method] ?? p.method} (${p.count})`} r={m(p.amount)} />
      ))}
      <Row l="Credit sales" r={m(r.creditSales)} />
      <Row l="Voids" r={`${r.voids.count} / ${m(r.voids.amount)}`} />
      <Row l="Returns" r={`${r.returns.count} / ${m(r.returns.amount)}`} />
      <div className="b" style={{ marginTop: '2mm' }}>
        Credit collections
      </div>
      {r.creditCollections.length === 0 && <div className="sm">None</div>}
      {r.creditCollections.map((c) => (
        <Row key={c.method} l={`${PAY_LABEL[c.method] ?? c.method} (${c.count})`} r={m(c.amount)} />
      ))}
      <hr />
      <div className="b">Cash drawer</div>
      <Row l="Opening float" r={m(r.cash.openingFloat)} />
      <Row l="+ Cash sales (tendered)" r={m(r.cash.cashSalePayments)} />
      <Row l="− Change given" r={m(r.cash.changeGiven)} />
      <Row l="+ Credit collections" r={m(r.cash.cashCreditCollections)} />
      <Row l="+ Cash in" r={m(r.cash.cashIn)} />
      <Row l="− Cash out" r={m(r.cash.cashOut)} />
      <Row l="− Refunds" r={m(r.cash.cashRefunds)} />
      <Row l="− Expenses" r={m(r.cash.cashExpenses)} />
      <Row l="Expected cash" r={m(r.cash.expected)} b />
      {r.cash.counted !== null && <Row l="Counted cash" r={m(r.cash.counted)} b />}
      {r.cash.variance !== null && <Row l="Variance" r={m(r.cash.variance)} b />}
      <hr />
      <div className="b">Per cashier</div>
      {r.perCashier.map((c) => (
        <Row key={c.userId} l={`${c.name} (${c.count})`} r={m(c.total)} />
      ))}
      {kind === 'Z' && (
        <div className="r">
          <div className="sig">Manager signature</div>
        </div>
      )}
    </div>,
    `${kind}-report`,
  );
}

export function paymentReceiptHtml(
  p: { customerName: string; phone: string | null; amount: number; tenders: { label: string; amount: number }[]; newBalance: number; allocations: { label: string; amount: number }[]; cashier: string },
  s: Settings,
  widthMm: 58 | 80,
) {
  return html(
    widthMm,
    <div className="r">
      <Header s={s} />
      <hr />
      <div className="c b">CREDIT PAYMENT RECEIPT</div>
      <Row l="Date" r={fmtDateTime(new Date())} />
      <Row l="Customer" r={p.customerName} />
      {p.phone && <Row l="Phone" r={p.phone} />}
      <Row l="Received by" r={p.cashier} />
      <hr />
      {p.tenders.map((t, i) => (
        <Row key={`t${i}`} l={<span className="sm">{t.label}</span>} r={formatMoney(t.amount)} />
      ))}
      <Row l="Total paid" r={formatMoney(p.amount)} b />
      <div className="sm">Applied to:</div>
      {p.allocations.map((a, i) => (
        <Row key={i} l={<span className="sm">→ {a.label}</span>} r={<span className="sm">{formatMoney(a.amount)}</span>} />
      ))}
      <hr />
      <Row l="Balance now" r={formatMoney(p.newBalance)} b />
      <div className="c sm" style={{ marginTop: '2mm' }}>
        {s.shop.receiptFooter}
      </div>
    </div>,
    'Payment receipt',
  );
}

/** A4 statement (for PDF export / printing). */
export function statementHtml(l: Ledger, s: Settings, range: { from?: string; to?: string }) {
  const body = (
    <div style={{ fontFamily: 'Segoe UI, Arial', fontSize: 12, padding: 24 }}>
      <h2 style={{ margin: 0 }}>{s.shop.name}</h2>
      <div>{s.shop.address}</div>
      <h3 style={{ marginTop: 24 }}>Customer statement — {l.customer.name}</h3>
      <div>
        {l.customer.phone} · {range.from ? fmtDay(range.from) : 'Start'} – {range.to ? fmtDay(range.to) : 'today'}
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 16 }}>
        <thead>
          <tr style={{ borderBottom: '1px solid #000', textAlign: 'left' }}>
            <th>Date</th>
            <th>Type</th>
            <th>Reference</th>
            <th style={{ textAlign: 'right' }}>Debit</th>
            <th style={{ textAlign: 'right' }}>Credit</th>
            <th style={{ textAlign: 'right' }}>Balance</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colSpan={5}>Opening balance</td>
            <td style={{ textAlign: 'right' }}>{formatMoney(l.openingBalance)}</td>
          </tr>
          {l.entries.map((e) => (
            <tr key={e.id} style={{ borderBottom: '1px solid #ddd' }}>
              <td>{fmtDateTime(e.at)}</td>
              <td>{ledgerTypeLabel(e)}</td>
              <td>{e.referenceNo ?? ''}</td>
              <td style={{ textAlign: 'right' }}>{e.debit ? formatMoney(e.debit) : ''}</td>
              <td style={{ textAlign: 'right' }}>{e.credit ? formatMoney(e.credit) : ''}</td>
              <td style={{ textAlign: 'right' }}>{formatMoney(e.balanceAfter)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 style={{ textAlign: 'right' }}>Balance due: {formatMoney(l.closingBalance)}</h3>
    </div>
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>Statement</title></head><body>${renderToStaticMarkup(body)}</body></html>`;
}

/** Generic A4 table document (reports → PDF/print). */
export function tableDocHtml(title: string, subtitle: string, columns: string[], rows: (string | number)[][]) {
  const body = (
    <div style={{ fontFamily: 'Segoe UI, Arial', fontSize: 11, padding: 20 }}>
      <h2 style={{ margin: 0 }}>{title}</h2>
      <div style={{ color: '#555', marginBottom: 12 }}>{subtitle}</div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} style={{ borderBottom: '1px solid #000', textAlign: 'left', padding: 4 }}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} style={{ background: i % 2 ? '#f6f6f2' : undefined }}>
              {r.map((v, j) => (
                <td key={j} style={{ padding: 4, textAlign: typeof v === 'number' ? 'right' : 'left' }}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${renderToStaticMarkup(body)}</body></html>`;
}
