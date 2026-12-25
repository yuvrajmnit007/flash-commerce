import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PrismaClient as AuthClient } from '../../auth-service/node_modules/@prisma/client/default.js';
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

test('public catalog, admin creation, exact prices, pagination and auth outage', async t => {
  const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
  const authDb = new AuthClient({ datasources: { db: { url: authEnv.DATABASE_URL } } });
  const prefix = `catalog-${randomUUID()}`;
  const email = `${prefix}@example.test`;
  const base = 'http://127.0.0.1:5081/api/product';
  let authServer, productServer;
  const redisTests = process.env.TEST_REDIS === '1' ? await import('./redis-flow.js') : null;
  const cache = await redisTests?.testRedis();
  const post = (data, cookie) => fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(data) });
  try {
    authServer = await start(fileURLToPath(new URL('../../auth-service/', import.meta.url)), {
      DATABASE_URL: authEnv.DATABASE_URL, JWT_SECRET: randomBytes(48).toString('hex'), PORT: '5080', NODE_ENV: 'development',
    });
    productServer = await start(fileURLToPath(new URL('../', import.meta.url)), {
      DATABASE_URL: process.env.DATABASE_URL, AUTH_SERVICE_URL: 'http://127.0.0.1:5080', PORT: '5081',
      REDIS_URL: cache?.url || '', PRODUCT_CACHE_TTL_SECONDS: '2',
    });
    await authDb.user.create({ data: { firstName: 'Catalog', lastName: 'Test', email, passwordHash: await bcrypt.hash('Catalog-test-123', 12) } });
    const login = await fetch('http://127.0.0.1:5080/api/user/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Catalog-test-123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const data = { title: `${prefix} shoes`, price: '1499.90', description: 'Learning product' };
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await post(data)).status, 401);
    assert.equal((await post(data, 'token=forged')).status, 401);
    assert.equal((await post({ ...data, role: 'ADMIN' }, cookie)).status, 403);
    await authDb.user.update({ where: { email }, data: { role: 'ADMIN' } });
    const created = await post(data, cookie);
    assert.equal(created.status, 201);
    const { product } = await created.json();
    assert.equal(product.price, '1499.90'); assert.equal(product.currency, 'INR');
    assert.equal(created.headers.get('location'), `/api/product/${product.id}`);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).price.toFixed(2), '1499.90');
    const addBag = async () => assert.equal((await post({ ...data, title: `${prefix} bag`, price: '0.10' }, cookie)).status, 201);
    if (cache) {
      await t.test('Redis hit, TTL, invalidation, checkout repricing, timeouts and reconnect', () =>
        redisTests.redisFlow({ base, cache, prisma, product, addBag }));
    } else {
      const detail = await fetch(`${base}/${product.id}`);
      assert.equal(detail.headers.get('X-Cache'), 'BYPASS');
      assert.deepEqual((await detail.json()).product, product);
      await addBag();
    }
    const p1 = await (await fetch(`${base}?page=1&limit=1`)).json();
    const p2 = await (await fetch(`${base}?page=2&limit=1`)).json();
    assert.equal(p1.products.length, 1); assert.equal(p2.products.length, 1);
    assert.notEqual(p1.products[0].id, p2.products[0].id);
    assert.equal(p1.pagination.total, await prisma.product.count());
    for (const query of ['page=0', 'limit=101', 'limit=1.5', 'page=1&page=2']) {
      assert.equal((await fetch(`${base}?${query}`)).status, 400);
    }
    assert.equal((await fetch(`${base}/not-a-uuid`)).status, 400);
    assert.equal((await fetch(`${base}/${randomUUID()}`)).status, 404);
    for (const invalid of [
      { ...data, title: ' ' }, { ...data, price: -1 }, { ...data, price: '0' },
      { ...data, price: '12.345' }, { ...data, price: '10000000000.00' },
      { ...data, currency: 'USD' }, { ...data, imageUrl: 'javascript:alert(1)' }, [],
    ]) assert.equal((await post(invalid, cookie)).status, 400);
    await assert.rejects(prisma.product.create({ data: { title: prefix, price: '-1' } }));
    await authDb.user.update({ where: { email }, data: { role: 'CUSTOMER' } });
    assert.equal((await post(data, cookie)).status, 403);
    await stop(authServer);
    assert.equal((await post(data, cookie)).status, 503);
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await fetch('http://127.0.0.1:5081/ready')).status, 200);
    assert.equal(await prisma.product.count({ where: { title: { startsWith: prefix } } }), 2);
  } finally {
    await stop(productServer); await stop(authServer);
    await cache?.stop();
    try { await prisma.product.deleteMany({ where: { title: { startsWith: prefix } } }); }
    finally {
      try { await authDb.user.deleteMany({ where: { email } }); }
      finally { await prisma.$disconnect(); await authDb.$disconnect(); }
    }
  }
});
