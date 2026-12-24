-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "topic" TEXT NOT NULL DEFAULT 'commerce.orders';

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "cart_revision" UUID;

