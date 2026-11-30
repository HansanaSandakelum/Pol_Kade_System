-- A credit payment can now be split across several tenders (cash + cheque + card + bank transfer),
-- each with its own details. credit_payments.method is null when more than one method was used.

-- AlterTable
ALTER TABLE "credit_payments" ALTER COLUMN "method" DROP NOT NULL;

-- CreateTable
CREATE TABLE "credit_payment_tenders" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "amount" BIGINT NOT NULL,
    "reference" TEXT,
    "details" JSONB,

    CONSTRAINT "credit_payment_tenders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "credit_payment_tenders_payment_id_idx" ON "credit_payment_tenders"("payment_id");

-- CreateIndex
CREATE INDEX "credit_payment_tenders_method_reference_idx" ON "credit_payment_tenders"("method", "reference");

-- AddForeignKey
ALTER TABLE "credit_payment_tenders" ADD CONSTRAINT "credit_payment_tenders_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "credit_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "credit_payment_tenders" ADD CONSTRAINT "credit_payment_tenders_amount" CHECK ("amount" > 0);

-- Existing payments become one tender each, so reports can always read tenders.
INSERT INTO "credit_payment_tenders" ("id", "payment_id", "method", "amount", "reference")
SELECT gen_random_uuid(), p."id", p."method", p."amount", p."reference"
FROM "credit_payments" p;

-- Append-only like the other money tables.
CREATE TRIGGER "credit_payment_tenders_append_only" BEFORE UPDATE OR DELETE ON "credit_payment_tenders"
  FOR EACH ROW EXECUTE FUNCTION grocerease_forbid_mutation();
