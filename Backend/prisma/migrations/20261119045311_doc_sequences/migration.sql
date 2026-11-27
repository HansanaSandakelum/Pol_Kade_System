-- DropIndex
DROP INDEX "sale_lines_sale";

-- DropIndex
DROP INDEX "sale_payments_method";

-- DropIndex
DROP INDEX "sales_reporting";

-- CreateTable
CREATE TABLE "doc_sequences" (
    "key" TEXT NOT NULL,
    "last_seq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "doc_sequences_pkey" PRIMARY KEY ("key")
);
