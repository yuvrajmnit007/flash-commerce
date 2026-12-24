# Cart service — Hinglish learning notes

## Kafka worker

Run the [Kafka lab](../infra/kafka/README.md) for automatic purchased-item cleanup. Each PUT assigns a fresh revision. The worker handles confirmed purchases with a receipt and revision-checked delete in one Prisma transaction. Changed items keep their full current quantity.

## Run

Dependencies, generated Prisma client and local migration are set up in this workspace.

```bash
npm run dev
```

Auth (5000) running hona chahiye for all cart APIs. Product (5001) PUT ke liye required hai. API 5002, Studio `npm run db:studio` → localhost:5558.

Fresh setup: `npm install`, `npm run db:setup`, `npm run db:generate`, `npm run db:migrate`. Existing local PostgreSQL first start from auth-service with `npm run db:start`.

## APIs

- GET `/api/cart`: own items array; empty cart `{ "items": [] }`, 200.
- PUT `/api/cart/items/:productId`: `{ "quantity": 2 }`, 200. Integer 1–100. Replaces quantity, not increment.
- DELETE `/api/cart/items/:productId`: no body, 204. Already absent bhi 204.
- GET `/health` and `/ready`: process and own-database checks, public.

Business APIs login cookie require karti hain; CUSTOMER and ADMIN both apna cart use kar sakte hain. Body mein userId, price ya stock bhejne ki need nahi; owner session se aata hai. Product details/totals aren't included in GET. Cart doesn't reserve inventory.

## File-by-file decisions

| File | Responsibility and reason |
| --- | --- |
| `server.js` | Express startup, JSON limit, routes, health/readiness and sanitized errors |
| `routes/cartRoutes.js` | All cart business routes behind shared requireAuth middleware |
| `middleware/requireAuth.js` | Calls auth /me with cookie; current identity, no JWT secret duplication |
| `controllers/cartController.js` | Scoped reads/writes/deletes, input validation, product HTTP check, Prisma upsert |
| `db/prisma.js` | Own DB client, pool capped at 5 with bounded connection waits |
| `prisma/schema.prisma` | Composite primary key means one row per user/product combination |
| `prisma/migrations/20261219010000_create_cart/migration.sql` | Persistent schema history, DB quantity CHECK 1–100 |
| `scripts/setup-db.js` | Local database creation and ignored .env generation; no credentials printed |
| `.env.example` | Placeholder documentation, not actual credentials |
| `package.json` / `package-lock.json` | Commands and reproducible dependency versions |
| `tests/cart.test.js` | Real HTTP/database integration: ownership, repeat requests, validation, outages, fixture cleanup |

No parent Cart row yet: cart has no separate status/coupon/shipping fields, so items grouped by userId sufficient. Add a Cart entity when aggregate metadata/lifecycle requires it. Database-native upsert supported by this simple unique-key operation avoids separate read-then-create application logic.

## Every environment value

- `PORT=5002`: local cart API port convention; configurable.
- `DATABASE_URL`: setup copies local PostgreSQL connection credentials from auth .env and changes database to `flash_commerce_cart`; host 127.0.0.1, port 55432. Runtime never reads auth .env.
- `AUTH_SERVICE_URL`: setup uses auth PORT, default http://127.0.0.1:5000. Used for identity verification.
- `PRODUCT_SERVICE_URL=http://127.0.0.1:5001`: default catalog HTTP address; edit if product port changes.

No new third-party API key, JWT secret or inventory URL required. Bootstrap shares local DB role; production isolation/least privilege still pending.

## Failure and concurrency behavior

Missing/invalid login 401; invalid quantity/UUID 400; missing product 404; auth/product unavailable 503. Auth required for GET/DELETE too. Product outage doesn't prevent reading/removing existing cart items. Same-item concurrent PUTs are last-write-wins. DELETE remains repeatable. API ownership checks are still necessary even though UUIDs are hard to guess.

No reservation, payment, total, item-count limit or rate limiting yet. Product existence at write time isn't a distributed foreign-key guarantee. Future checkout must revalidate price/availability; client cart data is never authoritative payable data.

## Test

```bash
npm run test:integration
```

Starts isolated test ports 5086–5088 against local auth/product/cart databases, creates random fixtures, cleans them up, stops test servers. Auth and product dependencies must already be installed/generated.

[Revision pack](../docs/revision/README.md) | [Postman guide](../postman/README.md)
