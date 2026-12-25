# Product Service · Redis catalog cache

Product data belongs to PostgreSQL. Redis stores disposable JSON copies of public GET responses. Admin creation, cart and inventory product validation, checkout preview, draft and reserve all use the database. Inventory availability and payment state never come from this cache.

## Run from my-flash-commerce

The local practice setup already has dependencies and an existing product database. For a new installation, install the dependencies with `npm --prefix product-service ci` and run the existing database setup, migration and client generation scripts first. Copy the cache settings from [.env.example](.env.example#L7) to `product-service/.env`.

| Setting | Meaning |
| --- | --- |
| `REDIS_URL=redis://127.0.0.1:6379` | Address configured by [redis-local.sh](redis-local.sh). Omit it or leave it empty to disable caching. |
| `PRODUCT_CACHE_TTL_SECONDS=60` | Lifetime of each successful response. Integer from 1 through 3600. Hits preserve the existing expiry. |

```bash
npm --prefix product-service run redis:start
```

The script downloads and checksum-verifies Redis 8.12.2 on first use and builds redis-server and redis-cli under the ignored `.local/redis-dev`. Requires Bash, curl, shasum, tar, make and a C compiler. The server uses loopback only, no password, no snapshots or AOF, and a 64 MB maxmemory target with allkeys-lru eviction. Run only on a trusted development machine. Stop the foreground server with Ctrl+C. No global install is needed.

Use another terminal to run `npm --prefix product-service run dev` on 5001, or use the existing practice stack on 5201. The server loads env at startup. The Redis client reconnects without an API restart. Avoid starting duplicate launchers.

```bash
npm --prefix product-service run redis:cli -- PING
npm --prefix product-service run redis:cli -- --scan --pattern 'fc:catalog:v1:*'
npm --prefix product-service run test:redis
```

The integration test starts and stops its own temporary Redis on a separate port. It needs the built binaries, local auth and product databases and checkout dependencies. It cleans up its own PostgreSQL fixtures.

## Read contract

| Request in the practice stack | Behaviour |
| --- | --- |
| `GET http://127.0.0.1:5201/ready` | Reports cache connected, unavailable or disabled. Database availability determines readiness. |
| `GET http://127.0.0.1:5201/api/product?page=1&limit=5` | Page and limit select a unique list key. Repeat immediately to check for a hit. |
| `GET http://127.0.0.1:5201/api/product/{{fcProduct}}` | Public price and product metadata by UUID. |
| `GET http://127.0.0.1:5201/api/product/{{fcProduct}}?fresh=1` | Bypass Redis. Use the current DB value without overwriting the public cache. |

Inspect the `X-Cache` response header. HIT means a cached response, MISS means a database load after a cold or malformed entry, and BYPASS means a fresh read, unavailable cache or failed cache command. Errors and missing products are not cached. Postman practice requests 23, 23a and 23b use the ID saved by step 18.

## Correctness and limits

- [Catalog reads](cache/catalog.js#L58) share one in-flight fill per key within one Node process. A cold key across replicas can still cause multiple queries.
- [Creation](controllers/productController.js#L38) changes the list version after Prisma commits. Page keys use that version, page and limit. Old versions expire. No key scan is required. UUID detail keys are separate because inserts create new IDs.
- The application retries a missed list invalidation on a later list read in this process. PostgreSQL and Redis writes are separate. A crash between them or a direct database edit can leave stale browsing data until expiry. Add detail and list invalidation when adding update or delete routes.
- [Client settings](cache/redis.js) bound individual commands to 100 ms and connection attempts to 500 ms. Redis is optional. A Redis outage increases database load. Before public deployment, limit explicit cache bypass, monitor hit ratio and DB load, and provision an authenticated, encrypted Redis connection.
- The default test suite runs without Redis. [Redis integration tests](tests/redis-flow.js) cover pagination, TTL, invalidation, malformed entries, current checkout prices, timeouts and restart.

[Redis cache-aside guide](https://redis.io/docs/latest/develop/use-cases/cache-aside/) · [Node Redis production usage](https://redis.io/docs/latest/develop/clients/nodejs/produsage/)
