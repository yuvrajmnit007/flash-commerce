CREATE TABLE "inventory" (
    "product_id" UUID NOT NULL,
    "available_qty" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "inventory_pkey" PRIMARY KEY ("product_id"),
    CONSTRAINT "inventory_quantity_range" CHECK ("available_qty" BETWEEN 0 AND 1000000)
);
