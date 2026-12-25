# Flash Commerce architecture

[Quick start](../README.md#docker-compose) · [Gateway routes](../api-gateway/routes.js) · [Checkout contract](../checkout-service/README.md) · [Product photos](#product-images)

The system separates the current catalog, an editable cart, inventory commitments and financial records. All four can change at different times. The design makes those differences visible and gives each decision a single owner.

## Boundaries and data ownership

| Boundary | Source of truth | What another service can rely on |
| --- | --- | --- |
| [Auth](../auth-service/prisma/schema.prisma) | Users and revocable sessions | Current identity and role via `/api/user/me` |
| [Product](../product-service/prisma/schema.prisma) | Title, description, INR price, image URL and archive flag | Current sellable catalog. The database can be read directly through the fresh detail API |
| [Cart](../cart-service/prisma/schema.prisma) | One line per user and product, line revision, event receipts | The latest quantities and the revision that identifies each edit |
| [Inventory](../inventory-service/prisma/schema.prisma) | Available and reserved units, reservations, order holds and hold items | Whether an order can still consume its reserved units |
| [Checkout](../checkout-service/prisma/schema.prisma) | Orders, line snapshots, payment state and outbox | Order history and the outcome of each purchase attempt |

One PostgreSQL cluster hosts five logical databases. Compose creates a role per database. Cross-service IDs are references resolved through HTTP or events. Foreign keys enforce relationships within each database. There is no transaction that can commit a payment provider request, a hold and an order together.

[Gateway](../api-gateway/app.js) serves the React assets and forwards only allowed method and path combinations. It assigns request IDs and limits requests. Cookies reach the upstream service for identity checks. Checkout receives the original webhook body so signature verification uses the exact bytes sent by the provider. Inventory's internal order-hold endpoints are private.

## Order lifecycle

```mermaid
sequenceDiagram
  actor Shopper
  participant Gateway
  participant Checkout
  participant Cart
  participant Product
  participant Inventory
  participant Razorpay
  participant Kafka
  Shopper->>Gateway: Preview cart
  Gateway->>Checkout: Session and preview request
  Checkout->>Cart: Read customer lines and revisions
  Checkout->>Product: Read fresh prices
  Checkout-->>Shopper: Current subtotal
  Shopper->>Gateway: Create with Idempotency-Key
  Gateway->>Checkout: Create or replay
  Checkout->>Checkout: Save snapshot and draft event
  Shopper->>Gateway: Reserve saved order
  Gateway->>Checkout: Reserve
  Checkout->>Product: Recheck prices
  Checkout->>Inventory: Hold all lines by order ID
  Inventory-->>Checkout: Hold and deadline
  Shopper->>Gateway: Start payment
  Gateway->>Checkout: Validate remaining window
  Checkout->>Razorpay: Create or recover intent
  Razorpay-->>Gateway: Signed event
  Gateway->>Checkout: Original webhook bytes
  Checkout->>Razorpay: Check capture and amount
  Checkout->>Inventory: Consume hold
  alt Stock consumed
    Checkout->>Checkout: Save confirmation and outbox event
    Checkout-->>Kafka: Publisher sends confirmation
    Kafka-->>Cart: Consumer removes matching revisions
  else Stock already released or expired
    Checkout->>Checkout: Record payment for refund review
  end
```

### Prices and retries

The [snapshot builder](../checkout-service/services/snapshot.js) reads the cart and catalog again when a draft is created. A preview is a quote at a point in time. It cannot promise a price or hold stock. Checkout uses decimal arithmetic and saves the unit price, quantity and line total together. Four units at ₹149.50 become a ₹598.00 order and a 59,800 paise payment request.

A unique pair of customer ID and idempotency key protects [draft creation](../checkout-service/controllers/checkoutController.js). A retry returns the original order even if the cart has since changed. Use a new key for a new purchase. The server controls the order owner, line prices and payable amount.

### Inventory and settlement

[Inventory](../inventory-service/services/orderHolds.js) checks every line in a serializable transaction. A successful hold transfers units from available to reserved. A rejected hold is recorded by order ID, so a delayed duplicate cannot take newly replenished stock. Consumption decrements reserved units. Release or expiry also returns those units to availability. Only one transition out of an active hold wins.

[Checkout](../checkout-service/services/orderStock.js) records an intermediate state before remote work. Lost replies are reconciled by order ID. Holds default to 900 seconds. [Payment initiation](../checkout-service/services/payments.js) requires more than 120 seconds remaining. A signed callback, a webhook or a later sync can lead to reconciliation. A receipt allows a lost provider creation reply to be looked up.

If funds arrive after stock has closed, the payment enters `REVIEW`. The [refund service](../checkout-service/services/refunds.js) accepts a single full or partial refund intent for an eligible payment. A pending refund can be synchronized without sending another refund. The difference between the capture and the refund is the retained gross amount. Provider fees are separate.

### Events and cache

[Checkout outbox](../checkout-service/services/outbox.js) rows are written with the order change. The [publisher](../checkout-service/workers/publishOrders.js) marks delivery after broker acknowledgement. A crash after publishing can cause a duplicate. The [cart handler](../cart-service/workers/orderEvents.js) stores a receipt and deletes matching purchased revisions in one transaction. If a customer changes a line while the event is delayed, the new revision survives.

[Redis](../product-service/cache/catalog.js) caches public catalog reads. Writes invalidate product details and rotate the list version. The fresh-price path bypasses the public cache. Gateway rate limits fall back to per-process memory when Redis is unavailable. Monitoring should distinguish a healthy catalog database from a degraded cache or delayed consumer.

## Product images

1. In **Manage store → Catalog** the [editor](../frontend/src/ProductEditor.jsx) previews a local file and checks the type and 5 MB browser limit.
2. On save, `POST /api/product/images/sign` goes through the gateway and [admin check](../product-service/middleware/requireAdmin.js). Product signs fixed format restrictions, a unique public ID, the timestamp and `overwrite=false`. The secret stays in Product.
3. The [browser](../frontend/src/api.js) posts the signed fields and file directly to Cloudinary's default image upload endpoint. The image bypasses the JSON request limits on the gateway and Product.
4. The returned public ID and resource type are checked before the HTTPS URL is sent to the catalog. Product also accepts a hosted HTTPS URL without a file upload. The [renderer](../frontend/src/art.jsx) uses an illustration if retrieval fails.

See [Cloudinary settings](../README.md#product-photos), [signed upload parameters](https://cloudinary.com/documentation/authentication_signatures) and the [Upload API](https://cloudinary.com/documentation/image_upload_api_reference). Only the public image URL is stored. An abandoned edit or a replaced photo can leave an unused asset. Automated asset cleanup would require a durable asset reference and a check that no other product uses it. Use account-side limits for hard byte quotas.

## Local administrator

Register a dedicated local account. For native development, open Auth Prisma Studio with `npm --prefix auth-service run db:studio` and change the intended user's role to `ADMIN`. For Docker, replace the example address with that account's exact email and run this from the repository root.

```sh
docker compose exec -T auth node --input-type=module -e '
  import { PrismaClient } from "@prisma/client"
  const db = new PrismaClient()
  try {
    console.log(await db.user.update({
      where: { email: process.argv[1] },
      data: { role: "ADMIN" },
      select: { email: true, role: true }
    }))
  } finally { await db.$disconnect() }
' manager@example.test
```

Sign out and back in. **My Orders** always shows your own purchases. **Manage store → Orders** lists all customers' orders with optional status and ID filters. **Refunds** is a separate exception queue.

## Before public deployment

- Configure HTTPS, trusted proxy routing, cookie settings and an explicit storefront origin. Keep internal APIs off the public network.
- Protect credentials, use separate provider environments and validate webhook delivery and refund reconciliation.
- Plan PostgreSQL backups and restore drills. Monitor connection use, reservation expiry, pending payments and outbox age.
- Review dependency advisories, Kafka replication and consumer lag, Redis eviction, upload quotas and logs that could contain sensitive data.
- Keep this single-host Compose configuration for local work. Capacity, failover and external provider settlement require separate validation.
