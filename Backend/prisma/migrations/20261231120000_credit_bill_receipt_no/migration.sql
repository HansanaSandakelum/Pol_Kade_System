-- Credit bills keep the receipt number of their sale, so they still show it if the sales
-- history is deleted (Setup → Reset data → Sales history only).
ALTER TABLE "credit_bills" ADD COLUMN "receipt_no" TEXT;

UPDATE "credit_bills" b SET "receipt_no" = s."receipt_no" FROM "sales" s WHERE s."id" = b."sale_id";
