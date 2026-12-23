-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PaymentStatus" ADD VALUE 'REFUND_PENDING';
ALTER TYPE "PaymentStatus" ADD VALUE 'REFUNDED';
ALTER TYPE "PaymentStatus" ADD VALUE 'REFUND_FAILED';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "gateway_refund_id" VARCHAR(80),
ADD COLUMN     "refund_requested_by" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "payments_gateway_refund_id_key" ON "payments"("gateway_refund_id");
