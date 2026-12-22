-- CreateEnum
CREATE TYPE "HoldStatus" AS ENUM ('ACTIVE', 'RELEASED', 'EXPIRED', 'REJECTED');

-- CreateTable
CREATE TABLE "order_holds" (
    "order_id" UUID NOT NULL,
    "status" "HoldStatus" NOT NULL,
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "active_hold_deadline" CHECK ("status" <> 'ACTIVE' OR "expires_at" IS NOT NULL),
    CONSTRAINT "order_holds_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "order_hold_items" (
    "order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "order_hold_quantity" CHECK ("quantity" BETWEEN 1 AND 100),
    CONSTRAINT "order_hold_items_pkey" PRIMARY KEY ("order_id","product_id")
);

-- CreateIndex
CREATE INDEX "order_holds_status_expires_at_idx" ON "order_holds"("status", "expires_at");

-- CreateIndex
CREATE INDEX "order_hold_items_product_id_idx" ON "order_hold_items"("product_id");

-- AddForeignKey
ALTER TABLE "order_hold_items" ADD CONSTRAINT "order_hold_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order_holds"("order_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_hold_items" ADD CONSTRAINT "order_hold_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inventory"("product_id") ON DELETE RESTRICT ON UPDATE CASCADE;
