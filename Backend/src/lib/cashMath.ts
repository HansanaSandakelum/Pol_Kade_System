/** Expected drawer cash for a register session. */
export interface CashComponents {
  openingFloat: bigint;
  cashSalePayments: bigint; // cash tendered on sales
  changeGiven: bigint;
  cashCreditCollections: bigint;
  cashIn: bigint;
  cashOut: bigint;
  cashRefunds: bigint;
  cashExpenses: bigint;
}

/**
 * expected = opening float + cash sale payments − change given + cash credit collections
 *          + cash in − cash out − cash refunds − cash expenses paid from the drawer
 */
export function expectedCash(c: CashComponents): bigint {
  return (
    c.openingFloat +
    c.cashSalePayments -
    c.changeGiven +
    c.cashCreditCollections +
    c.cashIn -
    c.cashOut -
    c.cashRefunds -
    c.cashExpenses
  );
}

/** Sum of a denomination map { "5000": 2, "1000": 3 } (keys in rupees) → cents. */
export function denomsTotal(denoms: Record<string, number> | null | undefined): bigint {
  if (!denoms) return 0n;
  let total = 0n;
  for (const [k, n] of Object.entries(denoms)) {
    const cents = BigInt(Math.round(Number(k) * 100));
    total += cents * BigInt(Math.max(0, Math.trunc(n)));
  }
  return total;
}
