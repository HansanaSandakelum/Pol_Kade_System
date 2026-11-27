-- Constraints, partial indexes and immutability guards that Prisma cannot model.

-- ── One OPEN session per register ─────────────────────────────
CREATE UNIQUE INDEX "register_sessions_one_open_per_register"
  ON "register_sessions" ("register_id") WHERE "status" = 'open';

-- ── Only one walk-in default customer ─────────────────────────
CREATE UNIQUE INDEX "customers_single_walk_in"
  ON "customers" ("is_walk_in_default") WHERE "is_walk_in_default" = true;

-- ── FEFO lookup on batches with stock remaining ───────────────
CREATE INDEX "stock_batches_fefo"
  ON "stock_batches" ("product_id", "outlet_id", "expiry_date" NULLS LAST, "created_at")
  WHERE "qty_remaining" > 0;

-- ── Report helpers ────────────────────────────────────────────
CREATE INDEX "sales_reporting" ON "sales" ("business_date", "status") INCLUDE ("total", "cost_total", "tax_total");
CREATE INDEX "sale_lines_sale" ON "sale_lines" ("sale_id") INCLUDE ("product_id", "qty", "line_total", "cost_total");
CREATE INDEX "sale_payments_method" ON "sale_payments" ("method", "sale_id");
CREATE INDEX "credit_bills_open" ON "credit_bills" ("customer_id", "due_date", "created_at") WHERE "status" IN ('open', 'partial');

-- ── Check constraints ─────────────────────────────────────────
ALTER TABLE "products"
  ADD CONSTRAINT "products_prices_nonneg" CHECK ("selling_price" >= 0 AND "cost_price" >= 0
    AND ("mrp" IS NULL OR "mrp" >= 0) AND ("wholesale_price" IS NULL OR "wholesale_price" >= 0));
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_pack_pos" CHECK ("pack_qty" > 0);
ALTER TABLE "tax_classes" ADD CONSTRAINT "tax_classes_rate" CHECK ("rate_bp" >= 0 AND "rate_bp" <= 10000);
ALTER TABLE "customer_groups" ADD CONSTRAINT "customer_groups_discount" CHECK ("discount_bp" >= 0 AND "discount_bp" <= 10000);
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_limit" CHECK ("credit_limit" >= 0 AND "term_days" >= 0);
ALTER TABLE "credit_bills"
  ADD CONSTRAINT "credit_bills_amounts" CHECK ("amount" > 0 AND "paid_amount" >= 0 AND "returned_amount" >= 0
    AND "written_off" >= 0 AND "paid_amount" + "returned_amount" + "written_off" <= "amount");
ALTER TABLE "credit_payments" ADD CONSTRAINT "credit_payments_amount" CHECK ("amount" > 0);
ALTER TABLE "credit_payment_allocations" ADD CONSTRAINT "credit_alloc_amount" CHECK ("amount" > 0);
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_amounts" CHECK ("debit" >= 0 AND "credit" >= 0);
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_balance" CHECK ("balance" >= 0 AND "initial_value" >= 0);
ALTER TABLE "register_sessions" ADD CONSTRAINT "register_sessions_float" CHECK ("opening_float" >= 0);
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_amount" CHECK ("amount" > 0);
ALTER TABLE "sales"
  ADD CONSTRAINT "sales_amounts" CHECK ("subtotal" >= 0 AND "total" >= 0 AND "paid_total" >= 0 AND "change_given" >= 0
    AND "line_discount_total" >= 0 AND "cart_discount_total" >= 0 AND "promo_discount_total" >= 0 AND "tax_total" >= 0);
ALTER TABLE "sale_lines"
  ADD CONSTRAINT "sale_lines_qty" CHECK ("qty" > 0 AND "returned_qty" >= 0 AND "returned_qty" <= "qty"),
  ADD CONSTRAINT "sale_lines_amounts" CHECK ("unit_price" >= 0 AND "line_total" >= 0 AND "line_discount" >= 0
    AND "cart_discount_alloc" >= 0 AND "promo_discount" >= 0 AND "tax_amount" >= 0);
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_amount" CHECK ("amount" > 0 AND "change" >= 0);
ALTER TABLE "returns" ADD CONSTRAINT "returns_amount" CHECK ("refund_total" >= 0);
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_qty" CHECK ("qty" > 0 AND "refund_amount" >= 0);
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_qty" CHECK ("qty_received" >= 0 AND "qty_remaining" >= 0 AND "unit_cost" >= 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_qty" CHECK ("qty" <> 0);
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "po_lines_qty" CHECK ("qty_ordered" > 0 AND "qty_received" >= 0 AND "unit_cost" >= 0);
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_qty" CHECK ("qty" >= 0 AND "free_qty" >= 0 AND "qty" + "free_qty" > 0 AND "unit_cost" >= 0);
ALTER TABLE "grns" ADD CONSTRAINT "grns_amounts" CHECK ("total" >= 0 AND "paid_amount" >= 0 AND "discount" >= 0);
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_amount" CHECK ("amount" > 0);
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_alloc_amount" CHECK ("amount" > 0);
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_qty" CHECK ("qty" > 0);
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_amount" CHECK ("amount" > 0);
ALTER TABLE "stock_take_lines" ADD CONSTRAINT "stock_take_lines_qty" CHECK ("counted_qty" IS NULL OR "counted_qty" >= 0);
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_qty" CHECK ("qty" > 0);

-- ── Append-only tables: corrections are new reversing rows ───
CREATE OR REPLACE FUNCTION grocerease_forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_ledger','stock_movements','sale_payments','credit_payments',
    'credit_payment_allocations','cash_movements','supplier_ledger','gift_card_transactions',
    'loyalty_transactions','supplier_payment_allocations','supplier_payments','audit_logs']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION grocerease_forbid_mutation()',
      t || '_append_only', t);
  END LOOP;
END $$;

-- Sales and sale lines may never be deleted (status changes only).
CREATE OR REPLACE FUNCTION grocerease_forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Rows in % can never be deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER sales_no_delete BEFORE DELETE ON "sales" FOR EACH ROW EXECUTE FUNCTION grocerease_forbid_delete();
CREATE TRIGGER sale_lines_no_delete BEFORE DELETE ON "sale_lines" FOR EACH ROW EXECUTE FUNCTION grocerease_forbid_delete();
CREATE TRIGGER returns_no_delete BEFORE DELETE ON "returns" FOR EACH ROW EXECUTE FUNCTION grocerease_forbid_delete();
CREATE TRIGGER credit_bills_no_delete BEFORE DELETE ON "credit_bills" FOR EACH ROW EXECUTE FUNCTION grocerease_forbid_delete();

-- Credit is never allowed on the walk-in customer.
CREATE OR REPLACE FUNCTION grocerease_no_walkin_credit() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "customers" WHERE "id" = NEW."customer_id" AND "is_walk_in_default") THEN
    RAISE EXCEPTION 'Credit is not allowed for the walk-in customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER credit_accounts_no_walkin BEFORE INSERT OR UPDATE ON "credit_accounts"
  FOR EACH ROW EXECUTE FUNCTION grocerease_no_walkin_credit();
CREATE TRIGGER credit_bills_no_walkin BEFORE INSERT ON "credit_bills"
  FOR EACH ROW EXECUTE FUNCTION grocerease_no_walkin_credit();
