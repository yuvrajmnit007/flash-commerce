ALTER TABLE "inventory" ADD COLUMN "reserved_qty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_reserved_range" CHECK (
    "reserved_qty" >= 0 AND "available_qty" + "reserved_qty" <= 1000000
);
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'RELEASED', 'EXPIRED');
CREATE TABLE "reservations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "idempotency_key" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reservation_quantity_range" CHECK ("quantity" BETWEEN 1 AND 100),
    CONSTRAINT "reservations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inventory"("product_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "reservations_user_id_idempotency_key_key" ON "reservations"("user_id", "idempotency_key");
CREATE INDEX "reservations_status_expires_at_idx" ON "reservations"("status", "expires_at");
CREATE INDEX "reservations_product_id_idx" ON "reservations"("product_id");
