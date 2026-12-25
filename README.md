# Flash Commerce

An e-commerce application built with **Node.js, Express, Prisma, PostgreSQL, Redis, Kafka and React**. Customers can reserve limited stock and pay through Razorpay Test Mode. Store managers can publish product photos through Cloudinary, track orders and review payments captured after a hold expires.

[Quick start](#docker-compose) · [Architecture and failure recovery](handbook/ARCHITECTURE.md) · [Mobile preview](handbook/phone.png) · [Public routes](api-gateway/routes.js) · [Photo uploads](#product-photos)

![Flash Commerce storefront with search, featured product and catalog](handbook/store.png)

## What you can try

- **Customer** — Browse, search, filter, sort, save favorites on this device, sign in, edit a bag, review prices, reserve stock, cancel, start a test payment and inspect order history.
- **Store administrator** — Open [Manage store → Orders](http://127.0.0.1:8080/#admin) for all customer orders, newest first. Filter by order status or find an order by full ID or its first eight characters. Use Catalog for products and stock, and Refunds for late captures and refund approvals.
- **Failure recovery** — Retry a draft safely, race for the last unit, recover a lost reservation reply, reconcile a capture, replay a Kafka event and keep newer cart edits intact.

## Architecture

```mermaid
flowchart LR
  Client["React storefront"] --> G["Node API Gateway · 8080"]
  Client -->|Signed photo upload| Media[Cloudinary]
  G --> A[Auth]
  G --> P[Product]
  G --> C[Cart]
  G --> I[Inventory]
  G --> O[Checkout]
  G --> R[(Redis)]
  P --> R
  O --> C
  O --> P
  O -->|private hold API| I
  O <-->|Test Mode| Pay[Razorpay]
  A --> AD[(Users and sessions)]
  P --> PD[(Catalog)]
  I --> ID[(Stock and holds)]
  O --> OD[(Orders, payments and outbox)]
  C --> CD[(Cart and receipts)]
  OD --> Pub[Publisher]
  Pub --> K[Kafka]
  K --> Worker[Cart consumer]
  Worker --> CD
```

Five services own five logical databases in one local PostgreSQL cluster. Private requests consult Auth for current identity and roles. The diagram omits those calls for clarity. The gateway serves the built React application and proxies an explicit list of HTTP methods and paths. Internal stock operations are excluded.

| Component | Native port | Main responsibility |
| --- | ---: | --- |
| [API gateway](api-gateway/app.js) | 8080 | Same-origin UI, routing, cookie forwarding, timeouts, request IDs, rate limits |
| [Auth](auth-service/controllers/userController.js) | 5200 | Registration, password hashes, revocable sessions, roles |
| [Product](product-service/controllers/productController.js) | 5201 | INR catalog, upload signatures, pagination, archival, cache invalidation |
| [Cart](cart-service/controllers/cartController.js) | 5202 | Per-user quantities and line revisions |
| [Inventory](inventory-service/services/orderHolds.js) | 5203 | Atomic holds, expiry, release and consumption |
| [Checkout](checkout-service/services/orderStock.js) | 5204 | Order snapshots, state transitions, payment reconciliation and refunds |

## Run locally

The native store uses [127.0.0.1:8080](http://127.0.0.1:8080). The [Docker store](http://localhost:8081) uses port 8081 and its own data. Use these distinct hostnames to keep session cookies separate. Both setups support browsing, cart and reservation without external keys.

### Native setup

Run commands from the repository root. Use Node 24 or 26 with npm, Bash, PostgreSQL 16+ tools (`initdb`, `pg_ctl`), a C compiler and make, curl, tar, shasum and Java 21. On Apple Silicon the Kafka helper downloads a local JRE if `JAVA_HOME` is unset. The first run needs internet access. Run as a normal user.

```sh
npm run setup
npm run seed
```

[Setup](ops/setup.sh) installs the locked dependencies, initializes a loopback PostgreSQL cluster on 55432, generates private service settings, runs Prisma migrations and builds the storefront. [Seed](ops/seed.mjs) is optional. It adds 12 products and 25 available units per new product using stable IDs. It skips existing rows. Use it before first startup to avoid stale catalog pages.

Start these in **three separate terminals**. Keep them open.

```sh
# 1. Redis on 6379
npm --prefix product-service run redis:start
```
```sh
# 2. Kafka on 9092
bash ops/kafka/broker.sh
```
```sh
# 3. Five APIs, gateway, outbox publisher and cart consumer
npm start
```

Open [the store](http://127.0.0.1:8080), [liveness](http://127.0.0.1:8080/health) and [readiness](http://127.0.0.1:8080/ready). Register a customer. Search for **Premium Notebook**, add four to the bag, review ₹598.00, create the order and reserve stock. Cancel before expiry for a demo without payment credentials.

Open [My Orders](http://127.0.0.1:8080/#orders) from the header to see every saved draft and order for the signed-in account. Select **View order** for the full ID, items, total, hold timer, payment status and any refund status. After payment, **View this order** returns to the same purchase. The order link requires the owning account.

New holds default to **15 minutes**. For native setup check `RESERVATION_TTL_SECONDS=900` in `inventory-service/.env` and restart the launcher after edits. The last two minutes are reserved for payment completion. Existing orders retain their original deadlines. A closed order with a captured payment already appears in **Manage store → Refunds**. Do not pay again.

- On subsequent boots start PostgreSQL with `npm --prefix auth-service run db:start` before starting the three terminals. Stop the launcher with Ctrl+C before stopping dependencies. Use `npm --prefix auth-service run db:stop` for PostgreSQL.
- Run `npm run build` after frontend edits. Refresh the store on port 8080. Restart `npm start` for server or configuration changes. Avoid running a second launcher.
- For local admin practice, register a separate account, run `npm --prefix auth-service run db:studio`, change **only your demo account's** User.role to `ADMIN`, save, close Studio and sign back in. Open **Your account → Manage store**. Public registration defaults to CUSTOMER.
- To inspect data in another service, replace `auth-service` in the Studio command with the relevant directory. Existing sessions issued before the session table migration require a fresh login.

### Docker Compose

Use Docker Engine with the Compose plugin and Node 22.13+ for the one-time secrets generator. Run from the repository root. Skip the first command if the root `.env` already exists. Keep that file with the database volume.

```sh
npm run compose:env
docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 180
docker compose ps
# Optional, once both services are healthy
docker compose exec product node seed.mjs product
docker compose exec inventory node seed.mjs inventory
```

[Compose](compose.yaml) defines 11 services, including PostgreSQL with [separate roles](ops/init-db.sh), disposable Redis, one KRaft broker and two workers. Only the gateway publishes a host port, loopback 8081 by default (`STORE_PORT`). Database and Kafka data use named volumes. Use `docker compose logs -f gateway publisher consumer` to inspect and `docker compose down` to stop. Check [readiness](http://localhost:8081/ready) after starting.

Open the [Docker storefront](http://localhost:8081) and register an account. To manage your local store, follow the [administrator setup](handbook/ARCHITECTURE.md#local-administrator). The two stores have independent customers, passwords and orders.

## Product photos

In [Cloudinary Console → Settings → API Keys](https://console.cloudinary.com/app/settings/api-keys), select one product environment. Copy its cloud name and matching key pair into the **root `.env` for Compose** or **`product-service/.env` for native startup**.

```dotenv
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
```

For a running Compose stack, apply the code and configuration with `docker compose up -d --build --no-deps product gateway`. For native development, rebuild the frontend with `npm run build` and restart the launcher. Keep the secret on the server.

Open **Manage store → Catalog → Add product → Choose photo**. The form previews JPG, PNG and WebP files up to 5 MB. Saving requests an [admin-only signature](product-service/controllers/imageUpload.js), uploads the image directly to Cloudinary and saves the returned HTTPS URL. The [upload flow](handbook/ARCHITECTURE.md#product-images) explains limits and cleanup. Existing hosted image URLs work without Cloudinary credentials.

## Payments and settings

Native settings are in each service's ignored `.env`. Compose uses the ignored **root** `.env`. Keep secrets out of Git, client code and screenshots.

1. Obtain a **Test Mode** API key pair in your Razorpay account. Set `RAZORPAY_KEY_ID` (starts with `rzp_test_`) and `RAZORPAY_KEY_SECRET` in `checkout-service/.env` for native use or root `.env` for Compose. Restart the stack after editing. Empty keys leave browsing and reservation available.
2. For external callbacks use a reachable HTTPS endpoint at `/api/checkout/webhooks/razorpay` and the separately generated `RAZORPAY_WEBHOOK_SECRET`. Loopback alone cannot receive events from the provider. The handler accepts payment.captured and refund.created, refund.processed and refund.failed.
3. Pay only while the hold is active. For an uncertain result use order history and payment sync before retrying. A captured payment on a closed order goes to **REVIEW**. Only an admin can initiate a refund. See the [Checkout API](checkout-service/README.md).

## Diagnostics

```sh
# Docker
docker compose ps
docker compose logs --tail=40 gateway checkout publisher consumer
# Native
bash ops/kafka/broker.sh status
```

The readiness endpoint covers the five APIs and indicates rate limiter mode. Check publisher logs and consumer lag separately.

## Scope and trade-offs

This is a **local MVP**. Orders cover item subtotals in INR. Shipping, tax, fulfillment, live payments, repeated partial payouts, production ingress, replicated storage, automated failover and load testing are outside this build. Catalog search loads pages into browser memory. Redis fallback limits apply per process. Kafka delivery is at least once. The native bootstrap shares a development database role. npm audit reported four high-severity entries in the Prisma tooling dependency chain in the Auth and Product checks. Resolve and validate the dependency upgrade before public deployment.

See the [architecture guide](handbook/ARCHITECTURE.md) for data ownership, failure recovery and design trade-offs.
