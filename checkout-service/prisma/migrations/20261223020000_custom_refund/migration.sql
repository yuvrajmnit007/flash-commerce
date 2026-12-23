-- AlterEnum
ALTER TYPE "PaymentStatus" ADD VALUE 'PARTIALLY_REFUNDED';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "refund_amount_paise" BIGINT,
ADD COLUMN     "refund_key" UUID;

-- Existing submissions used the entire capture and the local order UUID.
UPDATE "payments"
SET "refund_amount_paise" = "amount_paise", "refund_key" = "order_id"
WHERE "status" IN ('REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED');

ALTER TABLE "payments" ADD CONSTRAINT "refund_within_capture"
CHECK ("refund_amount_paise" IS NULL OR
  ("refund_amount_paise" > 0 AND "refund_amount_paise" <= "amount_paise"));

-- CreateIndex
CREATE UNIQUE INDEX "payments_refund_key_key" ON "payments"("refund_key");
