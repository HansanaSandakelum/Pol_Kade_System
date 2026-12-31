-- One-time repair (1.0.8): recompute every credit statement row's running balance in date order.
-- Balance adjustments made with 1.0.6 / 1.0.7 were stamped at midnight, so on the statement they sort
-- before that day's sales and their running balance looked out of order (/credit/verify:
-- running_balance_chain). Totals were always right; only balance_after is rewritten, in the same order
-- the app uses (at, id), exactly as rebuildCreditLedger does. Rows that are already right are not touched.
WITH r AS (
  SELECT id, sum(debit - credit) OVER (PARTITION BY customer_id ORDER BY at, id) AS running
  FROM "credit_ledger"
)
UPDATE "credit_ledger" l
SET "balance_after" = r.running
FROM r
WHERE r.id = l.id AND l."balance_after" <> r.running;
