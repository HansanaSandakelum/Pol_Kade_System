-- Permit explicit hard deletion of credit statement records.
DROP TRIGGER IF EXISTS credit_ledger_append_only ON "credit_ledger";
DROP TRIGGER IF EXISTS credit_payments_append_only ON "credit_payments";
DROP TRIGGER IF EXISTS credit_payment_allocations_append_only ON "credit_payment_allocations";
DROP TRIGGER IF EXISTS credit_payment_tenders_append_only ON "credit_payment_tenders";
DROP TRIGGER IF EXISTS cash_movements_append_only ON "cash_movements";

DROP TRIGGER IF EXISTS credit_bills_no_delete ON "credit_bills";
