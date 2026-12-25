# Cart service

The cart stores the latest quantity for each user and product. Customers and administrators have separate personal carts. Checkout calculates the payable amount from fresh prices and handles stock reservations.

[Local setup](../README.md#run-locally) · [Event delivery](../handbook/ARCHITECTURE.md#events-and-cache) · [API routes](routes/cartRoutes.js)

## HTTP contract

All cart operations require a session cookie. The [authentication middleware](middleware/requireAuth.js) asks Auth for the current identity. Clients cannot select another user by changing the request body.

| Operation | Result |
| --- | --- |
| `GET /api/cart` | Current user's lines. An empty cart returns `{"items":[]}` |
| `PUT /api/cart/items/:productId` | Send `{"quantity":2}` to set the absolute quantity. Accepts integers from 1 to 100 |
| `DELETE /api/cart/items/:productId` | Returns 204, including when the line is already absent |
| `GET /health` and `GET /ready` | Process liveness and local database readiness |

The [controller](controllers/cartController.js) validates the product before an upsert. Cart reads and deletes can continue during a catalog outage if Auth is reachable. Invalid input returns 400, missing authentication returns 401, a missing product returns 404 and an unavailable dependency returns 503.

## Concurrent edits and checkout

The [schema](prisma/schema.prisma) uses a composite key for one row per user and product. Concurrent quantity updates use last-write-wins. Each write generates a revision. A confirmed purchase can remove a line only if its revision still matches the snapshot saved during checkout.

The [Kafka consumer](workers/consumeOrders.js) delegates to the [order event handler](workers/orderEvents.js). It records the event receipt and applies revision-checked deletes in one local transaction. A delayed confirmation leaves a newly edited line intact, even if the quantity happens to match the purchased quantity.

## Configuration

The standalone API defaults to port 5002. The native launcher assigns 5202. Use [the example environment](.env.example) for local settings, with `DATABASE_URL` pointing to the cart database. `AUTH_SERVICE_URL` and `PRODUCT_SERVICE_URL` select HTTP dependencies. The worker uses `KAFKA_BROKERS`. [Compose](../compose.yaml) supplies internal service DNS names and a dedicated database role.
