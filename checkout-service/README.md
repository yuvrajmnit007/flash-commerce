# Checkout · drafts, stock holds and Razorpay Test Mode

Local API port 5004, practice port 5204, Prisma Studio port 5559. Run `npm run dev`. Initial dependencies, local database, client generation and migration have been applied in this workspace.

## What this step does

- Authenticates cookie through auth /me; owner always comes from verified session.
- Reads own cart through HTTP; reads current product titles/prices through catalog HTTP.
- Uses Decimal arithmetic for item totals and subtotal; returns money strings with two decimals.
- Saves immutable order/line snapshots with status DRAFT, atomically through Prisma nested create.
- Deduplicates committed drafts by (userId, Idempotency-Key); repeat returns original snapshot.
- Lists/reads only own orders; repeated cancellation stays CANCELLED.
- Saves ORDER_DRAFTED with the new order and ORDER_CONFIRMED with final payment and order status in their respective checkout transactions. Each event type occurs once per order. The [Kafka publisher](../infra/kafka/README.md) marks pending rows published after broker acknowledgement. Historical transitions are not backfilled. See the [outbox lesson](../docs/revision/OUTBOX-HINGLISH.md).

A draft can include an out-of-stock product. Reserve explicitly to validate each saved unit price and hold all lines together. Subtotal covers items only. Shipping, tax and multiple refunds remain pending. Confirmed orders trigger asynchronous cleanup of unchanged purchased cart lines.

For a new local installation first set up both service databases, generate their clients and apply migrations. Run `npm run holds:setup` from checkout-service after both .env files exist. Restart checkout and inventory to load their shared key. Practice launcher overrides the inventory address to port 5203.

## API contract

Customer order routes require a login cookie. Body is empty or `{}`; client-selected owner/items/price/total rejected.

| Method | Path | Success |
| --- | --- | --- |
| POST | /api/checkout/preview | 200 live items subtotal; empty cart 409 |
| POST | /api/checkout/orders | 201 DRAFT; Idempotency-Key UUID required; replay 200 |
| GET | /api/checkout/orders?page=1&limit=20 | 200 own orders; limit max 100 |
| GET | /api/checkout/orders/:id | 200; other owner/missing 404 |
| GET | /api/checkout/orders/:id/events | 200 own event metadata only, other owner/missing 404 |
| POST | /api/checkout/orders/:id/reserve | 200 RESERVED and holdExpiresAt. Repeat by order ID. Price mismatch or stock failure gives 409 |
| POST | /api/checkout/orders/:id/cancel | 200 with current state. Releases an active order hold once. Expired or previously failed orders keep their terminal state |
| POST | /api/checkout/orders/:id/payment | 200 private local paymentUrl for an active hold. No body |
| POST | /api/checkout/orders/:id/payment/sync | 200 orderStatus and paymentStatus. No body |
| GET | /pay/:session | Local Test Mode page for an active payment link. No session cookie needed |
| POST | /pay/:session/verify | Browser submits Razorpay order ID, payment ID and signature |
| POST | /api/checkout/webhooks/razorpay | Signed raw JSON event. Returns 204 on accepted or ignored event |
| GET | /health | 200 process response |
| GET | /ready | 200 own DB orders, order_items and payments tables accessible; otherwise 503 |

One draft at most 50 distinct items, each quantity 1–100. Missing catalog product 409; dependency unavailable 503. Same key returns saved order even after cart/catalog changes or cancellation. New intent requires new key. Failed attempts don't persist a key. Concurrent successful create requests with same key return one database order.

## File map / decisions

- `services/snapshot.js`: bounded catalog fan-out (5 requests at a time), 3s per dependency fetch, strict upstream shapes, Decimal totals. No cookies sent to public catalog. HTTP calls happen before DB create, so DB locks aren't held across network waits.
- `controllers/checkoutController.js`: empty-body rule, owner scoping, idempotency collision handling, pagination, cancellation, monetary serialization.
- `routes/checkoutRoutes.js`: all business paths behind requireAuth.
- `middleware/requireAuth.js`: auth service verifies cookie/current user; no copied JWT_SECRET.
- `prisma/schema.prisma`: Order + OrderItem, order lifecycle enum, user/key unique index, owner/time index. Same-DB line FK uses cascade; cross-service user/product IDs are logical references.
- `prisma/migrations/.../migration.sql`: actual DB structure and checks (positive amounts, INR, quantity bounds, lineTotal = unitPrice × quantity). Order subtotal equal to sum of lines maintained by application/nested write, not a cross-row CHECK.
- `db/prisma.js`: own pool bounded to 5 connections with connection/pool timeouts.
- `scripts/setup-db.js`: local-only bootstrap, preserves existing .env, own database name.
- `server.js`: JSON limit, health/readiness, sanitized errors.
- `tests/checkout.test.js`: real auth/catalog/cart/checkout HTTP+DB, random fixtures cleaned afterwards.

No global point-in-time snapshot across cart/catalog: quantities and product prices are sampled across separate calls. Saved draft is immutable after persistence; cart may change while being sampled. A preview and a later draft may have different prices. Payment uses the stored subtotal after price validation at reserve.

## Every environment value

| Key | Source | Purpose |
| --- | --- | --- |
| PORT=5004 | Local port convention | Checkout HTTP listener |
| DATABASE_URL | Existing local PostgreSQL credentials; database replaced with flash_commerce_checkout | Own orders/lines storage on 127.0.0.1:55432 |
| AUTH_SERVICE_URL | Auth .env PORT during setup, default 5000 | Current session verification |
| PRODUCT_SERVICE_URL=http://127.0.0.1:5001 | Existing catalog address convention | Trusted price/title lookup |
| INVENTORY_SERVICE_URL | Inventory PORT in its local .env, default 5003 | Internal hold and release calls |
| ORDER_HOLD_SECRET | [Local setup](setup-holds.js) generates 32 random bytes once for checkout and inventory | Authenticates internal calls. Never send in customer requests |
| CART_SERVICE_URL=http://127.0.0.1:5002 | Existing cart address convention | Own cart lookup |
| RAZORPAY_KEY_ID | [Test Mode dashboard](https://razorpay.com/docs/payments/dashboard/account-settings/api-keys/) | Public test identifier |
| RAZORPAY_KEY_SECRET | Same test key pair | Backend API authentication and Checkout signature verification |
| RAZORPAY_WEBHOOK_SECRET | Generated by [setup-payments.js](setup-payments.js) | Separate secret configured on the Test Mode webhook |

Payment setup is optional for preview, draft and reserve. Optional service port changes require matching URLs. Runtime reads its own .env; bootstrap reads auth .env only for local connection reuse. Local database role is shared; production privileges remain pending.

## Commands

`npm run db:setup`, `npm run db:generate`, `npm run db:migrate`, `npm run test:integration`, `npm run db:studio`.

[All API curl commands](../scripts/API-COMMANDS.md) | [Revision](../docs/revision/CHECKOUT-HINGLISH.md)


## How stock coordination works

[Order stock service](services/orderStock.js) verifies ownership, checks current catalog prices against each stored line and persists RESERVING before contacting inventory. A mismatch leaves DRAFT intact. Cart edits after draft creation have no effect on that order. A new order key creates a fresh snapshot.

Inventory receives authenticated PUT /internal/order-holds/:id and POST /internal/order-holds/:id/release calls. Its [hold service](../inventory-service/services/orderHolds.js) uses one serializable transaction per order. The order ID identifies an immutable set of lines. Rejection is sticky for that ID. STOCK_FAILED requires a fresh order. An early release creates a terminal record so delayed reservations cannot reopen it. Single-product demo reservations remain independent and use the same counters.

[Checkout recovery](workers/recoverOrders.js) runs at startup and every 5 seconds. It processes up to 50 pending or overdue orders per pass. A failed call may have committed at inventory. After a 503, read the same order and retry the same action if needed. Retries reuse the stored start time. Background expiry and status updates can lag, especially during outages. The list and create replay return stored state. Order detail reconciles overdue RESERVED orders against inventory. A timeout can leave RESERVING or CANCELLING visible until recovery.

Checkout and inventory commit independently. There is no cross-service database transaction. The local shared secret is a bootstrap mechanism. Deployment would require secure transport and secret rotation. The five-second worker can fall behind during sustained outages. Price checking and inventory commit have a time gap. The worker retries pending CONFIRMING orders. OPEN payments require callback, webhook or manual sync.

## Razorpay Test Mode

1. After applying both service migrations and regenerating both Prisma clients, run `node setup-payments.js` in checkout-service. This local helper preserves configured keys.
2. Fill in the two API fields from [Test Mode](https://dashboard.razorpay.com/). Keep both secrets private. Use [automatic capture](https://razorpay.com/docs/payments/payments/capture-settings/). Restart both services. Live keys are blocked.
3. For the local [Postman exercise](../postman/Razorpay-Test.postman_collection.json), run `RESERVATION_TTL_SECONDS=300 node postman/start-practice.mjs` from the project root. Use the payment branch before cancellation. Open paymentUrl on the same machine, pay with test details only and sync the same order. Keep the random session link private.
4. For optional [webhook delivery](https://razorpay.com/docs/webhooks/setup-edit-payments/), configure a public HTTPS endpoint for the webhook route only, the generated webhook secret and the payment.captured event. The basic local exercise works without a public endpoint.

[Gateway client](services/razorpay.js) uses Node fetch and HMAC verification. [Payment orchestration](services/payments.js) creates one intent per local order, reuses an existing receipt on uncertain response, and checks captured amount, currency, payment and gateway order IDs. [Controller](controllers/paymentController.js) handles local checkout, signed responses, webhook and owner-only sync. No raw card data or client-supplied prices are needed.

Payment coverage uses a [test-only gateway stub](tests/razorpay-stub.js) and real local service databases. On capture, checkout persists CAPTURED and CONFIRMING. A retryable internal POST /internal/order-holds/:id/consume converts an active hold to CONSUMED, then checkout saves COMPLETED and CONFIRMED. A late capture after cancellation or expiry goes to REVIEW. Never retry payment blindly. Refund creation needs admin approval. Reconciliation of unresolved gateway creates is pending. See the [Hinglish walkthrough](../docs/revision/PAYMENTS-HINGLISH.md).

## Full and partial Test Mode refunds for closed orders

| Method | Path | Contract |
| --- | --- | --- |
| GET | /api/checkout/refunds | Admin queue for REVIEW, REFUND_PENDING and REFUND_FAILED. Optional after cursor |
| POST | /api/checkout/orders/:id/refund | Admin only. Send `{"amount":"586.04"}` for a custom INR refund or `{}` for the full capture. Rechecks captured INR payment first. Returns 202 while pending |
| POST | /api/checkout/orders/:id/refund/sync | Owner or admin. Empty body. Checks provider without submitting a refund |

[Refund logic](services/refunds.js) supports one final full or partial refund per eligible expired or cancelled order. The optional amount is a positive INR decimal string with at most two fractional digits. It cannot exceed the original capture. A different amount for a pending or processed request returns 409. The original amount, requested amount and confirmed refund appear as amountPaise, refundAmountPaise and refundedPaise. After processing, retainedPaise is the gross difference. It does not represent gateway fees or merchant net earnings. A smaller refund sets PARTIALLY_REFUNDED. A definite rejection leaves REVIEW. A lost response stays pending for reconciliation. No automatic resubmission. [Worker](workers/recoverRefunds.js) checks pending records at startup and every 30 seconds. Enable refund.created, refund.processed and refund.failed on the same signed Razorpay webhook. [Postman steps and failure cases](../docs/revision/REFUNDS-HINGLISH.md).
