import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PrismaClient as AuthClient } from '../../auth-service/node_modules/@prisma/client/default.js';
import { PrismaClient as ProductClient } from '../../product-service/node_modules/@prisma/client/default.js';
import bcrypt from '../../auth-service/node_modules/bcryptjs/index.js';
import { prisma } from '../db/prisma.js';

async function start(cwd, env) {
  const child = spawn(process.execPath, ['server.js'], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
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

test('cart ownership, replacement quantity, validation and dependency outages', async () => {
  const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
  const productEnv = parseEnv(readFileSync(new URL('../../product-service/.env', import.meta.url), 'utf8'));
  const authDb = new AuthClient({ datasources: { db: { url: authEnv.DATABASE_URL } } });
  const productDb = new ProductClient({ datasources: { db: { url: productEnv.DATABASE_URL } } });
  const suffix = randomUUID();
  const emails = [`cart-a-${suffix}@example.test`, `cart-b-${suffix}@example.test`];
  const users = [];
  const productId = randomUUID();
  const base = 'http://127.0.0.1:5088/api/cart';
  let authServer, productServer, cartServer;
  const request = (method, cookie, data, path = `/items/${productId}`) => fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  try {
    authServer = await start(fileURLToPath(new URL('../../auth-service/', import.meta.url)), {
      DATABASE_URL: authEnv.DATABASE_URL, JWT_SECRET: randomBytes(48).toString('hex'), PORT: '5086', NODE_ENV: 'development',
    });
    productServer = await start(fileURLToPath(new URL('../../product-service/', import.meta.url)), {
      DATABASE_URL: productEnv.DATABASE_URL, AUTH_SERVICE_URL: 'http://127.0.0.1:5086', PORT: '5087',
    });
    cartServer = await start(fileURLToPath(new URL('../', import.meta.url)), {
      AUTH_SERVICE_URL: 'http://127.0.0.1:5086', PRODUCT_SERVICE_URL: 'http://127.0.0.1:5087', PORT: '5088',
    });
    const cookies = [];
    for (const email of emails) {
      users.push(await authDb.user.create({ data: { firstName: 'Cart', lastName: 'Test', email, passwordHash: await bcrypt.hash('Cart-test-123', 12) } }));
      const login = await fetch('http://127.0.0.1:5086/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Cart-test-123' }),
      });
      assert.equal(login.status, 200);
      cookies.push(login.headers.get('set-cookie').split(';')[0]);
    }
    const [a, b] = cookies;
    await productDb.product.create({ data: { id: productId, title: 'Cart fixture', price: '12.50' } });
    for (const method of ['GET', 'PUT', 'DELETE']) {
      assert.equal((await request(method, undefined, method === 'PUT' ? { quantity: 2 } : undefined, method === 'GET' ? '' : `/items/${productId}`)).status, 401);
    }
    assert.equal((await request('GET', 'token=invalid', undefined, '')).status, 401);
    assert.deepEqual(await (await request('GET', a, undefined, '')).json(), { items: [] });
    // A body userId must never let user A write user B's cart.
    for (let i = 0; i < 2; i++) {
      const response = await request('PUT', a, { quantity: 2, userId: users[1].id, price: '0.01' });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).item.quantity, 2);
    }
    assert.equal(await prisma.cartItem.count({ where: { userId: users[0].id } }), 1);
    assert.deepEqual(await (await request('GET', b, undefined, `?userId=${users[0].id}`)).json(), { items: [] });
    assert.equal((await request('DELETE', b)).status, 204);
    assert.equal((await (await request('GET', a, undefined, '')).json()).items.length, 1);
    assert.equal((await request('PUT', b, { quantity: 5 })).status, 200);
    const concurrent = await Promise.all([request('PUT', a, { quantity: 3 }), request('PUT', a, { quantity: 3 })]);
    for (const response of concurrent) assert.equal(response.status, 200);
    assert.equal((await (await request('GET', a, undefined, '')).json()).items[0].quantity, 3);
    for (const data of [null, [], {}, { quantity: 0 }, { quantity: -1 }, { quantity: 1.5 }, { quantity: '2' }, { quantity: 101 }]) {
      assert.equal((await request('PUT', a, data)).status, 400);
    }
    assert.equal((await request('PUT', a, { quantity: 1 }, '/items/not-uuid')).status, 400);
    assert.equal((await request('DELETE', a, undefined, '/items/not-uuid')).status, 400);
    assert.equal((await request('PUT', a, { quantity: 1 }, `/items/${randomUUID()}`)).status, 404);
    await assert.rejects(prisma.cartItem.update({ where: { userId_productId: { userId: users[0].id, productId } }, data: { quantity: 0 } }));
    await stop(productServer);
    assert.equal((await request('PUT', a, { quantity: 9 })).status, 503);
    assert.equal((await (await request('GET', a, undefined, '')).json()).items[0].quantity, 3);
    assert.equal((await request('DELETE', a)).status, 204);
    assert.equal((await request('DELETE', a)).status, 204);
    assert.equal((await (await request('GET', b, undefined, '')).json()).items[0].quantity, 5);
    await stop(authServer);
    assert.equal((await request('GET', b, undefined, '')).status, 503);
    assert.equal((await fetch('http://127.0.0.1:5088/ready')).status, 200);
  } finally {
    await stop(cartServer); await stop(productServer); await stop(authServer);
    try {
      await prisma.cartItem.deleteMany({ where: { userId: { in: users.map(user => user.id) } } });
      await productDb.product.deleteMany({ where: { id: productId } });
      await authDb.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await prisma.$disconnect(); await productDb.$disconnect(); await authDb.$disconnect();
    }
  }
});
