CREATE TYPE "OrderStatus" AS ENUM ('DRAFT', 'CANCELLED');
CREATE TABLE "orders" (
 "id" UUID NOT NULL DEFAULT gen_random_uuid(), "user_id" UUID NOT NULL,
 "idempotency_key" UUID NOT NULL, "status" "OrderStatus" NOT NULL DEFAULT 'DRAFT',
 "currency" VARCHAR(3) NOT NULL DEFAULT 'INR', "subtotal" DECIMAL(18,2) NOT NULL,
 "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(6) NOT NULL,
 CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "order_currency" CHECK ("currency" = 'INR'),
 CONSTRAINT "order_positive_subtotal" CHECK ("subtotal" > 0)
);
CREATE UNIQUE INDEX "orders_user_id_idempotency_key_key" ON "orders"("user_id", "idempotency_key");
CREATE INDEX "orders_user_id_created_at_id_idx" ON "orders"("user_id", "created_at", "id");
CREATE TABLE "order_items" (
 "order_id" UUID NOT NULL, "product_id" UUID NOT NULL, "title" VARCHAR(200) NOT NULL,
 "unit_price" DECIMAL(12,2) NOT NULL, "quantity" INTEGER NOT NULL, "line_total" DECIMAL(18,2) NOT NULL,
 CONSTRAINT "order_items_pkey" PRIMARY KEY ("order_id", "product_id"),
 CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 CONSTRAINT "order_item_quantity" CHECK ("quantity" BETWEEN 1 AND 100),
 CONSTRAINT "order_item_price" CHECK ("unit_price" > 0 AND "line_total" = "unit_price" * "quantity"),
 CONSTRAINT "order_item_title" CHECK (length(trim("title")) > 0)
);
