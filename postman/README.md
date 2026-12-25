## Current 5200–5204 practice flow

[Postman import](Health-to-Payment.postman_collection.json) · [All 53 requests with bodies and curl commands](ALL-REQUESTS.md)

[Redis catalog lab](../product-service/README.md) · In a fresh run, send 23, 23a and 23b in quick succession. Inspect the response header `X-Cache` for MISS, HIT and BYPASS. The first two may differ if the key is warm, expired, evicted or Redis is offline. Step 23b explicitly requests the current database price. All three are public GET requests with no body.

For [order events](../docs/revision/OUTBOX-HINGLISH.md), use a fresh order. Step 37 saves `fcOrder`. Steps 38a and 45a call `GET http://127.0.0.1:5204/api/checkout/orders/{{fcOrder}}/events` with the same customer cookie and no body. Expect one draft event after replay and one additional confirmation event after successful checkout. PENDING means the event awaits publication. PUBLISHED means Kafka acknowledged the event. Step 45b checks the fresh cart using GET after confirmation. Repeat only the read if needed. Start [Kafka and both workers](../infra/kafka/README.md) for cleanup.

Use `node postman/check.mjs --health` first. If the servers are stopped, run `RESERVATION_TTL_SECONDS=300 node postman/start-practice.mjs` in a separate terminal. Use `node postman/check.mjs` for a guided run or send the numbered Postman requests manually. Both create fresh local data. Use one client throughout. Stop at step 43 for Test Mode checkout and continue only after browser success. Steps 14 and 48 are expected denials. The older collections below are separate exercises.

For a closed order with a captured payment, follow the separate [refund and sync exercise](../docs/revision/REFUNDS-HINGLISH.md). For custom refunds send `{"amount":"586.04"}` as a JSON body in INR. An empty object requests a full refund. The collection never submits a refund.

The shared request definitions live in `practice-flow.mjs`. Regenerate the import and guide with `node postman/build-practice.mjs`.

# Postman learning guide

## Start the services

Use five terminals (or node scripts/run-all.mjs from project root). In each service directory run `npm run dev`.
- auth-service: http://127.0.0.1:5000
- product-service: http://127.0.0.1:5001
- cart-service: http://127.0.0.1:5002
- checkout-service: http://127.0.0.1:5004
- inventory-service: http://127.0.0.1:5003

If PostgreSQL is stopped, first run `npm run db:start` inside auth-service.
Inventory initial setup: `npm install`, `npm run db:setup`, `npm run db:generate`, `npm run db:migrate`.

## Import and execute

Import `Flash-Commerce.postman_collection.json` in Postman. Open collection Variables. Defaults are local demo credentials, not existing accounts. Change email/password if desired. Keep the host consistently `127.0.0.1`.

Use No Auth; keep the cookie jar enabled. Login stores the HttpOnly `token` cookie automatically. The cookie belongs to the host, so Postman sends it to the other local service ports too. Do not paste DATABASE_URL or JWT_SECRET into Postman. Browser and Postman cookie jars are separate.

Send requests individually in folder order:
1. All health/ready checks should return 200.
2. Register (201), login (200), current user (200). Register only once; the same email again returns 409. Registration does not log you in.
3. Before admin requests: in auth-service run `npm run db:studio`; open http://localhost:5555, select User, find your own learning account, change role CUSTOMER to ADMIN, save. This is a local learning/bootstrap action, never a public signup capability. `/me` should now show ADMIN without another login because auth reads the role on every request.
4. Admin check returns 200. Create product returns 201; its script saves productId in collection variables. List/get return 200. Remove a same-named environment variable if it overrides collection productId.
5. Set stock returns 200; read stock returns 200. Send PUT twice: quantity remains 10. Negative quantity returns 400 and does not change stock.
6. Cart: GET /api/cart, PUT /api/cart/items/{{productId}} with {"quantity":2}, then DELETE that item (204). Any logged-in user can use their own cart. No userId or price body needed.
7. Reservations folder: create with stored Idempotency-Key, replay, inspect, release, repeat release. Needs at least one available unit. Clear reservationKey only for a new attempt.
8. Checkout folder: restore an item to cart, preview, create/replay draft, list/detail, reserve, check stock and cancel. No payment occurs.
9. Logout returns 200; subsequent /me returns 401. Log in again before more admin requests.

Do not run the whole collection automatically on the first attempt: manual role promotion is required, and repeated registration is expected to return 409. Repeated product POST creates another product.

## Every business API

| Method | URL | Access | Body |
| --- | --- | --- | --- |
| POST | {{authUrl}}/api/user/register | Public | firstName, lastName, email, password |
| POST | {{authUrl}}/api/user/login | Public | email, password |
| GET | {{authUrl}}/api/user/me | Login cookie | None |
| GET | {{authUrl}}/api/user/admin-check | ADMIN | None |
| POST | {{authUrl}}/api/user/logout | Public | None |
| GET | {{productUrl}}/api/product?page=1&limit=20 | Public | None |
| GET | {{productUrl}}/api/product/{{productId}} | Public | None |
| POST | {{productUrl}}/api/product | ADMIN | title, price; optional description, currency, imageUrl |
| GET | {{inventoryUrl}}/api/inventory/{{productId}} | Public | None |
| PUT | {{inventoryUrl}}/api/inventory/{{productId}} | ADMIN | availableQty |

Cart APIs (all require login):

| Method | URL | Body | Success |
| --- | --- | --- | --- |
| GET | {{cartUrl}}/api/cart | None | 200, items array |
| PUT | {{cartUrl}}/api/cart/items/{{productId}} | {"quantity":2} | 200, saved item |
| DELETE | {{cartUrl}}/api/cart/items/{{productId}} | None | 204, empty body |

Quantity must be an integer 1–100. PUT replaces quantity; DELETE removes an item, including safely repeating deletion. Cart stores IDs/quantities only, without totals or stock guarantees. It never accepts a client-selected owner. To prove ownership, log in as a second user: their cart is separate. Cart Studio is http://localhost:5558. Cart setup commands match inventory's, run from cart-service.

Each service additionally has GET /health (process responds) and GET /ready (its own database table is accessible). Inventory readiness does not check auth/product availability.

For bodies select Body → raw → JSON. Examples are already in the collection. Product price is a string, e.g. "1499.90"; quantity is a number, e.g. 10. Currency supports INR. Optional imageUrl must be HTTPS. List page starts at 1; limit is 1–100.

## Inventory implementation explained

- `prisma/schema.prisma`: one inventory row per product. productId is the UUID primary key; availableQty/reservedQty track free/held units; updatedAt records the last write. Reservation rows track owner, key, quantity, status and expiry.
- `prisma/migrations/.../migration.sql`: PostgreSQL table and quantity CHECK constraint. Application operations use Prisma. Migration SQL is schema history, not an alternative application data layer.
- `db/prisma.js`: inventory's own Prisma client/pool, at most 5 connections.
- `middleware/requireAdmin.js`: forwards the login cookie to auth /me. Missing/invalid session → 401; CUSTOMER → 403; auth unavailable → 503. No JWT secret is copied to inventory.
- `routes/inventoryRoutes.js`: public GET and admin PUT.
- `controllers/inventoryController.js`: validates UUID and quantity (0–1,000,000), checks the product through its API, and upserts inventory using Prisma. Upsert creates a missing row or updates the existing one. PUT returns 200 in either case. Product missing → 404; product unavailable → 503 without a stock write.
- `server.js`: port, JSON size limit, routes, health/readiness and sanitized errors.
- `scripts/setup-db.js`: local bootstrap creates flash_commerce_inventory on the existing PostgreSQL instance and writes an ignored .env only if missing. Existing differing DATABASE_URL is not overwritten.
- `tests/inventory.test.js`: temporary users/product/stock verify permissions, repeat PUT, zero quantity, validation, database constraint and upstream outages. Fixtures are removed.

No cross-database foreign key: product owns catalog data; inventory checks product existence through HTTP. Product deletion is not implemented yet; adding it will require lifecycle coordination. Concurrent admin PUTs use last-write-wins when no holds exist; outstanding reserved units block absolute reset. This is stock administration, not a reservation or checkout algorithm. Stock reads are snapshots, not purchase guarantees. Atomic single-product reservation/release is now available; checkout uses a separate order hold for all lines together.

## Where inventory .env values come from

| Key | Source | Meaning |
| --- | --- | --- |
| PORT=5003 | Local convention in setup script | Inventory HTTP port; 5002 reserved for cart |
| DATABASE_URL | Existing auth local PostgreSQL credentials, database name replaced | Own database flash_commerce_inventory on 127.0.0.1:55432 |
| AUTH_SERVICE_URL=http://127.0.0.1:5000 | Auth .env PORT during setup, default 5000 | Current user/role verification |
| PRODUCT_SERVICE_URL=http://127.0.0.1:5001 | Local product port convention | Product existence validation |

No new external keys are needed. If ports change, update these URLs and Postman variables. Credentials are generated by the existing auth bootstrap; CHANGE_ME in .env.example is only a placeholder. Bootstrap shares a local PostgreSQL role for learning; separate database roles/least privilege are future production hardening.

To view inventory rows: run `npm run db:studio` inside inventory-service and open http://localhost:5557. Product Studio uses 5556; auth uses 5555. Studio ports are different from API ports.

Current features: registration, cookie login/logout, current user/admin authorization, catalog create/list/detail, stock set/read, own-cart read/set/remove. Multi-item checkout holds are available. Use the separate [Razorpay collection](Razorpay-Test.postman_collection.json) and [Hinglish payment guide](../docs/revision/PAYMENTS-HINGLISH.md) for payment and confirmation. Run practice servers with RESERVATION_TTL_SECONDS=300 for that lesson.


## Reservation APIs (added 2026-12-20)

All require login cookie; only the owner can read/release a hold (other users get 404).

| Method | Path on inventoryUrl | Body / headers | Success |
| --- | --- | --- | --- |
| POST | /api/inventory/reservations | {"productId":"{{productId}}","quantity":1}; Idempotency-Key: {{reservationKey}} | 201 new; 200 replay |
| GET | /api/inventory/reservations/{{reservationId}} | None | 200 |
| POST | /api/inventory/reservations/{{reservationId}}/release | None | 200 |

Collection creates a UUID reservationKey only when empty; it saves reservationId after success. Keep the key unchanged for retries. Same user/key with different quantity/product → 409. Same key after release/expiry returns the old reservation, never a new hold. Clear reservationKey for a genuinely new attempt. Remove same-named environment variables if they shadow collection variables.

Quantity 1–100; missing/invalid key 400; insufficient stock 409; missing inventory 404. Successful hold moves quantity from availableQty to reservedQty. GET stock now includes reservedQty. Admin absolute PUT during outstanding holds returns 409. Do not change inventory counters directly in Studio.

Default expiry 300 seconds, worker interval 5000 milliseconds, 100-row batches. For manual expiry practice optionally set RESERVATION_TTL_SECONDS=15 in inventory .env, restart inventory, clear reservationKey, create a fresh hold and wait about 20 seconds under light local load. Existing holds keep their saved expiry. Restore 300 afterwards. An owner GET also expires an overdue hold. A request on terminal hold returns terminal status; no repeated stock restoration.

See [Hinglish lesson](../docs/revision/RESERVATIONS-HINGLISH.md). Reservation is a temporary hold, not payment/order confirmation. Cart still does not reserve stock automatically.


## Checkout drafts (2026-12-21)

See [all curl commands](../scripts/API-COMMANDS.md) and [checkout contract](../checkout-service/README.md). Collection has checkoutUrl, orderKey and orderId. First draft request creates a key once, then saves orderId. Clear orderKey only for a new draft attempt. Same key preserves original snapshot, including CANCELLED status. All checkout APIs require login; bodies empty/{}; client total rejected. Demo credentials are in the curl guide; collection login variables can be changed to those accounts without registering again.


## Order stock

After creating a fresh draft, send `POST {{checkoutUrl}}/api/checkout/orders/{{orderId}}/reserve` with no body. Only the login cookie is needed. Use the same order ID if retrying. The response returns RESERVED and holdExpiresAt. Check stock, cancel before expiry, then check stock again. Price mismatch or insufficient stock returns 409. A new order needs a new orderKey. If inventory times out check the same order for recovery. Checkout uses its own internal secret, which must stay out of Postman.
