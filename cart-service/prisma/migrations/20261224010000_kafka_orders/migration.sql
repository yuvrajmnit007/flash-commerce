-- AlterTable
ALTER TABLE "cart_items" ADD COLUMN     "revision" UUID NOT NULL DEFAULT gen_random_uuid();

-- CreateTable
CREATE TABLE "processed_orders" (
    "event_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_orders_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "processed_orders_order_id_key" ON "processed_orders"("order_id");

