CREATE TABLE "cart_items" (
    "user_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("user_id", "product_id"),
    CONSTRAINT "cart_quantity_range" CHECK ("quantity" BETWEEN 1 AND 100)
);
