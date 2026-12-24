import test from 'node:test';
import { paymentFlow } from './payment-flow.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PrismaClient as AuthClient } from '../../auth-service/node_modules/@prisma/client/default.js';
import { PrismaClient as ProductClient } from '../../product-service/node_modules/@prisma/client/default.js';
import { PrismaClient as CartClient } from '../../cart-service/node_modules/@prisma/client/default.js';
import { PrismaClient as InventoryClient } from '../../inventory-service/node_modules/@prisma/client/default.js';
import bcrypt from '../../auth-service/node_modules/bcryptjs/index.js';
import { prisma } from '../db/prisma.js';

async function start(cwd, env, args = []) {
  const child = spawn(process.execPath, [...args, 'server.js'], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Startup timed out')), 7000);
      child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}`)); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
    });
    return child;
  } catch (error) { await stop(child); throw error; }
}
async function stop(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'exit'); child.kill('SIGTERM'); await done;
  }
}

test('trusted totals, immutable drafts, duplicate requests, ownership, cancel and outages', async t => {
  const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
  const productEnv = parseEnv(readFileSync(new URL('../../product-service/.env', import.meta.url), 'utf8'));
  const cartEnv = parseEnv(readFileSync(new URL('../../cart-service/.env', import.meta.url), 'utf8'));
  const inventoryEnv = parseEnv(readFileSync(new URL('../../inventory-service/.env', import.meta.url), 'utf8'));
  const stockDb = new InventoryClient({ datasources: { db: { url: inventoryEnv.DATABASE_URL } } });
  const shared = { ORDER_HOLD_SECRET: randomBytes(32).toString('hex'), INVENTORY_SERVICE_URL: 'http://127.0.0.1:5103' };
  const startInventory = () => start(new URL('../../inventory-service/', import.meta.url), {
    ...shared, DATABASE_URL: inventoryEnv.DATABASE_URL, PORT: '5103', AUTH_SERVICE_URL: 'http://127.0.0.1:5100',
    PRODUCT_SERVICE_URL: 'http://127.0.0.1:5101', RESERVATION_TTL_SECONDS: '60', RESERVATION_SWEEP_INTERVAL_MS: '100',
  });
  const authDb = new AuthClient({ datasources: { db: { url: authEnv.DATABASE_URL } } });
  const productDb = new ProductClient({ datasources: { db: { url: productEnv.DATABASE_URL } } });
  const cartDb = new CartClient({ datasources: { db: { url: cartEnv.DATABASE_URL } } });
  const emails = [0, 1].map(i => `checkout-${i}-${randomUUID()}@example.test`);
  const ids = [randomUUID(), randomUUID()];
  const users = [], cookies = [];
  let authServer, productServer, cartServer, checkoutServer, inventoryServer;
  const base = 'http://127.0.0.1:5104/api/checkout';
  const request = (method, path, cookie, body, key) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    authServer = await start(fileURLToPath(new URL('../../auth-service/', import.meta.url)), { DATABASE_URL: authEnv.DATABASE_URL, JWT_SECRET: randomBytes(48).toString('hex'), PORT: '5100', NODE_ENV: 'development' });
    productServer = await start(fileURLToPath(new URL('../../product-service/', import.meta.url)), { DATABASE_URL: productEnv.DATABASE_URL, AUTH_SERVICE_URL: 'http://127.0.0.1:5100', PORT: '5101' });
    cartServer = await start(fileURLToPath(new URL('../../cart-service/', import.meta.url)), { DATABASE_URL: cartEnv.DATABASE_URL, AUTH_SERVICE_URL: 'http://127.0.0.1:5100', PRODUCT_SERVICE_URL: 'http://127.0.0.1:5101', PORT: '5102' });
    const credentials = { RAZORPAY_KEY_ID: 'rzp_test_localfixture', RAZORPAY_KEY_SECRET: randomBytes(32).toString('hex'),
      RAZORPAY_WEBHOOK_SECRET: randomBytes(32).toString('hex') };
    const testTopic = 'checkout-test-' + randomUUID();
    const startCheckout = (keys = {}) => start(fileURLToPath(new URL('../', import.meta.url)), { ...shared, AUTH_SERVICE_URL: 'http://127.0.0.1:5100', PRODUCT_SERVICE_URL: 'http://127.0.0.1:5101', CART_SERVICE_URL: 'http://127.0.0.1:5102', PORT: '5104', KAFKA_ORDER_TOPIC: testTopic, RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '', ...keys }, ['--import', './tests/razorpay-stub.js']);
    checkoutServer = await startCheckout();
    for (const email of emails) {
      users.push(await authDb.user.create({ data: { firstName: 'Checkout', lastName: 'Test', email, passwordHash: await bcrypt.hash('Checkout-test-123', 12) } }));
      const login = await fetch('http://127.0.0.1:5100/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Checkout-test-123' }) });
      assert.equal(login.status, 200); cookies.push(login.headers.get('set-cookie').split(';')[0]);
    }
    const [a, b] = cookies;
    assert.equal((await request('POST', '/preview')).status, 401);
    assert.equal((await request('GET', '/orders', 'token=invalid')).status, 401);
    assert.equal((await request('POST', '/preview', a, {})).status, 409);
    assert.equal((await request('POST', '/orders', a, {}, randomUUID())).status, 409);
    assert.equal(await prisma.order.count({ where: { userId: users[0].id } }), 0);
    for (let i = 0; i < ids.length; i++) {
      await productDb.product.create({ data: { id: ids[i], title: `Checkout fixture ${i}`, price: i ? '0.20' : '0.10' } });
      await cartDb.cartItem.create({ data: { userId: users[0].id, productId: ids[i], quantity: i ? 2 : 3 } });
    }
    const preview = await request('POST', '/preview', a, {});
    assert.equal(preview.status, 200); assert.equal((await preview.json()).preview.subtotal, '0.70');
    for (const path of ['/preview', '/orders']) {
      assert.equal((await request('POST', path, a, { subtotal: '0.01' }, randomUUID())).status, 400);
      assert.equal((await request('POST', path, a, { userId: users[1].id }, randomUUID())).status, 400);
    }
    assert.equal((await request('POST', '/orders', a, {})).status, 400);
    const key = randomUUID();
    const first = await request('POST', '/orders', a, {}, key);
    assert.equal(first.status, 201);
    const order = (await first.json()).order;
    assert.equal(order.status, 'DRAFT'); assert.equal(order.subtotal, '0.70'); assert.equal(order.items.length, 2);
    assert.equal(await prisma.orderItem.count({ where: { orderId: order.id } }), 2);
    assert.equal((await request('GET', `/orders/${order.id}`, b)).status, 404);
    assert.equal((await request('POST', `/orders/${order.id}/cancel`, b)).status, 404);
    assert.deepEqual((await (await request('GET', '/orders', b)).json()).orders, []);
    const anotherDraft = await request('POST', '/orders', a, {}, randomUUID());
    assert.equal(anotherDraft.status, 201);
    const raceKey = randomUUID();
    const raced = await Promise.all([request('POST', '/orders', a, {}, raceKey), request('POST', '/orders', a, {}, raceKey)]);
    assert.deepEqual(raced.map(r => r.status).sort(), [200, 201]);
    const racedBodies = await Promise.all(raced.map(r => r.json()));
    assert.equal(racedBodies[0].order.id, racedBodies[1].order.id);
    await t.test('draft outbox event is atomic, owner-only and stable across retries', async () => {
      const path = '/orders/' + order.id + '/events';
      assert.equal((await request('GET', path)).status, 401);
      assert.equal((await request('GET', path, b)).status, 404);
      assert.equal((await request('GET', '/orders/not-id/events', a)).status, 400);
      const view = await (await request('GET', path, a)).json();
      assert.equal(view.orderId, order.id);
      assert.equal(view.events.length, 1);
      const [event] = view.events;
      assert.equal(event.eventType, 'ORDER_DRAFTED');
      assert.equal(event.schemaVersion, 1);
      assert.equal(event.status, 'PENDING');
      assert.equal(event.publishedAt, null);
      assert.equal(event.payload, undefined);
      const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      assert.deepEqual(row.payload, { currency: 'INR', subtotal: '0.70', lineCount: 2 });
      assert.equal(await prisma.outboxEvent.count({ where: { orderId: racedBodies[0].order.id } }), 1);
      assert.equal((await request('POST', '/orders', a, {}, key)).status, 200);
      assert.deepEqual(await (await request('GET', path, a)).json(), view);
    });
    await productDb.product.update({ where: { id: ids[0] }, data: { price: '10.00', title: 'Changed catalog title' } });
    assert.equal((await (await request('POST', '/preview', a, {})).json()).preview.subtotal, '30.40');
    const replay = await request('POST', '/orders', a, {}, key);
    assert.equal(replay.status, 200); assert.deepEqual((await replay.json()).order, order);
    const listed = await (await request('GET', '/orders?page=1&limit=1', a)).json();
    assert.equal(listed.orders.length, 1); assert.equal(listed.pagination.total, 3);
    assert.equal((await request('GET', '/orders?limit=101', a)).status, 400);
    assert.equal((await request('GET', '/orders/not-id', a)).status, 400);
    const cancel = await request('POST', `/orders/${order.id}/cancel`, a, {});
    assert.equal((await cancel.json()).order.status, 'CANCELLED');
    assert.equal((await (await request('POST', `/orders/${order.id}/cancel`, a)).json()).order.status, 'CANCELLED');
    assert.equal((await (await request('POST', '/orders', a, {}, key)).json()).order.status, 'CANCELLED');
    assert.equal(await cartDb.cartItem.count({ where: { userId: users[0].id } }), 2);
    await t.test('all-or-nothing order holds, price change, expiry, retries and recovery', async inner => {
      inventoryServer = await startInventory();
      const action = (id, operation = 'reserve', cookie = a) => request('POST', '/orders/' + id + '/' + operation, cookie, {});
      const read = async id => (await (await request('GET', '/orders/' + id, a)).json()).order;
      const draft = async () => {
        const response = await request('POST', '/orders', a, {}, randomUUID());
        assert.equal(response.status, 201);
        return (await response.json()).order.id;
      };
      assert.equal((await fetch(shared.INVENTORY_SERVICE_URL + '/internal/order-holds/' + order.id, { method: 'PUT' })).status, 401);
      assert.equal((await action(order.id)).status, 409); // cancelled
      const staleId = racedBodies[0].order.id;
      assert.equal((await action(staleId)).status, 409); // old 0.10 price
      assert.equal((await read(staleId)).status, 'DRAFT');

      ids.push(randomUUID());
      await productDb.product.create({ data: { id: ids[2], title: 'Third line', price: '2.00' } });
      await cartDb.cartItem.create({ data: { userId: users[0].id, productId: ids[2], quantity: 1 } });
      const quantities = [3, 2, 1];
      await stockDb.inventory.createMany({ data: ids.map((productId, i) => ({ productId, availableQty: i === 2 ? 0 : quantities[i] })) });
      async function counters(available, reserved) {
        const rows = await stockDb.inventory.findMany({ where: { productId: { in: ids } } });
        assert.equal(rows.length, 3);
        for (const row of rows) {
          const index = ids.indexOf(row.productId);
          assert.equal(row.availableQty, available[index]);
          assert.equal(row.reservedQty, reserved[index]);
        }
      }
      const zero = [0, 0, 0];
      const failed = await draft();
      assert.equal((await action(failed, 'reserve', b)).status, 404);
      assert.equal((await action(failed)).status, 409);
      assert.equal((await read(failed)).status, 'STOCK_FAILED');
      await counters([3, 2, 0], zero);
      await stockDb.inventory.update({ where: { productId: ids[2] }, data: { availableQty: 1 } });
      assert.equal((await action(failed)).status, 409);
      const one = await draft();
      const two = await draft();
      const responses = await Promise.all([action(one), action(two)]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
      const winner = responses[0].ok ? one : two;
      const held = await read(winner);
      assert.equal(held.status, 'RESERVED');
      assert.equal((await action(winner, 'payment')).status, 503); // missing test keys, no fake success
      assert.equal((await (await action(winner)).json()).order.holdExpiresAt, held.holdExpiresAt);
      assert.equal((await action(winner, 'cancel', b)).status, 404);
      await counters(zero, quantities);
      const cancels = await Promise.all([action(winner, 'cancel'), action(winner, 'cancel')]);
      for (const response of cancels) assert.equal((await response.json()).order.status, 'CANCELLED');
      await counters(quantities, zero);

      const next = await draft();
      const duplicate = await Promise.all([action(next), action(next)]);
      for (const response of duplicate) assert.equal((await response.json()).order.status, 'RESERVED');
      await counters(zero, quantities);
      // Inventory committed, but checkout lost the HTTP reply before saving RESERVED.
      await prisma.order.update({ where: { id: next }, data: { status: 'RESERVING', holdExpiresAt: null } });
      assert.equal((await (await action(next)).json()).order.status, 'RESERVED');
      await counters(zero, quantities);
      const past = new Date(Date.now() - 1000);
      await stockDb.orderHold.update({ where: { orderId: next }, data: { expiresAt: past } });
      // Wait for the inventory worker without reading the order through checkout.
      const until = Date.now() + 3000;
      while ((await stockDb.orderHold.findUniqueOrThrow({ where: { orderId: next } })).status === 'ACTIVE' && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await counters(quantities, zero);
      await prisma.order.update({ where: { id: next }, data: { holdExpiresAt: past } });
      assert.equal((await read(next)).status, 'EXPIRED');
      await counters(quantities, zero);
      assert.equal((await action(next)).status, 409);

      const recovery = await draft();
      await stop(inventoryServer);
      assert.equal((await action(recovery)).status, 503);
      assert.equal((await read(recovery)).status, 'RESERVING');
      await stop(checkoutServer);
      await prisma.order.update({ where: { id: recovery }, data: { updatedAt: new Date(Date.now() - 8000) } });
      inventoryServer = await startInventory();
      checkoutServer = await startCheckout();
      const deadline = Date.now() + 4000;
      while ((await read(recovery)).status === 'RESERVING' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal((await read(recovery)).status, 'RESERVED');
      await counters(zero, quantities);
      await stop(inventoryServer);
      assert.equal((await action(recovery, 'cancel')).status, 503);
      assert.equal((await read(recovery)).status, 'CANCELLING');
      inventoryServer = await startInventory();
      assert.equal((await (await action(recovery, 'cancel')).json()).order.status, 'CANCELLED');
      await counters(quantities, zero);

      // Simulate a delayed reserve arriving after cancellation reached inventory.
      const delayed = await draft();
      const headers = { 'X-Order-Hold-Secret': shared.ORDER_HOLD_SECRET, 'Content-Type': 'application/json' };
      const url = shared.INVENTORY_SERVICE_URL + '/internal/order-holds/' + delayed;
      assert.equal((await fetch(url + '/release', { method: 'POST', headers })).status, 200);
      const late = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({
        startedAt: new Date(), items: ids.map((productId, i) => ({ productId, quantity: quantities[i] })),
      }) });
      assert.equal((await late.json()).status, 'RELEASED');
      await counters(quantities, zero);
      await stop(checkoutServer);
      checkoutServer = await startCheckout(credentials);
      await inner.test('Razorpay capture, full and partial refunds, recovery, webhooks, competing amounts and one stock sale', () =>
        paymentFlow({ draft, action, read, counters, quantities, zero, a, b, request, base, stockDb, prisma, credentials,
          restartCheckout: async () => { await stop(checkoutServer); checkoutServer = await startCheckout(credentials); },
          promoteAdmin: () => authDb.user.update({ where: { id: users[1].id }, data: { role: 'ADMIN' } }),
          inventoryDown: () => stop(inventoryServer), inventoryUp: async () => { inventoryServer = await startInventory(); } }));
    });
    if (process.env.TEST_KAFKA === '1') {
      const { kafkaFlow } = await import('./kafka-flow.js');
      await t.test('Kafka lost ack, replay, cart edits and group restart', () =>
        kafkaFlow({ prisma, cartDb, topic: testTopic, cookie: a, ids }));
    }
    const countBeforeFailure = await prisma.order.count({ where: { userId: users[0].id } });
    // Missing product fails before persisting any order/lines.
    await productDb.product.delete({ where: { id: ids[1] } });
    assert.equal((await request('POST', '/orders', a, {}, randomUUID())).status, 409);
    assert.equal(await prisma.order.count({ where: { userId: users[0].id } }), countBeforeFailure);
    await stop(productServer);
    assert.equal((await request('POST', '/preview', a, {})).status, 503);
    assert.equal((await request('GET', `/orders/${order.id}`, a)).status, 200);
    await stop(cartServer);
    assert.equal((await request('POST', '/orders', a, {}, randomUUID())).status, 503);
    assert.equal((await request('POST', '/orders', a, {}, key)).status, 200); // replay doesn't reread cart
    assert.equal((await fetch('http://127.0.0.1:5104/ready')).status, 200);
    await stop(authServer);
    assert.equal((await request('GET', '/orders', a)).status, 503);
  } finally {
    await stop(inventoryServer); await stop(checkoutServer); await stop(cartServer); await stop(productServer); await stop(authServer);
    try {
      const where = { userId: { in: users.map(user => user.id) } };
      const orders = await prisma.order.findMany({ where, select: { id: true } });
      await stockDb.orderHold.deleteMany({ where: { orderId: { in: orders.map(o => o.id) } } });
      await stockDb.inventory.deleteMany({ where: { productId: { in: ids } } });
      await prisma.outboxEvent.deleteMany({ where: { orderId: { in: orders.map(o => o.id) } } });
      await prisma.payment.deleteMany({ where: { orderId: { in: orders.map(o => o.id) } } });
      await prisma.order.deleteMany({ where });
      await cartDb.cartItem.deleteMany({ where });
      await productDb.product.deleteMany({ where: { id: { in: ids } } });
      await authDb.user.deleteMany({ where: { email: { in: emails } } });
    } finally { await Promise.all([stockDb.$disconnect(), prisma.$disconnect(), authDb.$disconnect(), productDb.$disconnect(), cartDb.$disconnect()]); }
  }
});
