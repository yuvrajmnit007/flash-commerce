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

test('stock authorization, absolute quantities, validation and upstream outages', async () => {
  const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
  const productEnv = parseEnv(readFileSync(new URL('../../product-service/.env', import.meta.url), 'utf8'));
  const authDb = new AuthClient({ datasources: { db: { url: authEnv.DATABASE_URL } } });
  const productDb = new ProductClient({ datasources: { db: { url: productEnv.DATABASE_URL } } });
  const email = `inventory-${randomUUID()}@example.test`;
  const productId = randomUUID();
  const base = `http://127.0.0.1:5085/api/inventory/${productId}`;
  let authServer, productServer, inventoryServer;
  const put = (data, cookie, url = base) => fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(data),
  });
  try {
    authServer = await start(fileURLToPath(new URL('../../auth-service/', import.meta.url)), {
      DATABASE_URL: authEnv.DATABASE_URL, JWT_SECRET: randomBytes(48).toString('hex'), PORT: '5083', NODE_ENV: 'development',
    });
    productServer = await start(fileURLToPath(new URL('../../product-service/', import.meta.url)), {
      DATABASE_URL: productEnv.DATABASE_URL, AUTH_SERVICE_URL: 'http://127.0.0.1:5083', PORT: '5084',
    });
    inventoryServer = await start(fileURLToPath(new URL('../', import.meta.url)), {
      AUTH_SERVICE_URL: 'http://127.0.0.1:5083', PRODUCT_SERVICE_URL: 'http://127.0.0.1:5084', PORT: '5085',
    });
    await authDb.user.create({ data: { firstName: 'Inventory', lastName: 'Test', email, passwordHash: await bcrypt.hash('Inventory-test-123', 12) } });
    await productDb.product.create({ data: { id: productId, title: 'Inventory integration fixture', price: '10.00' } });
    const login = await fetch('http://127.0.0.1:5083/api/user/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Inventory-test-123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base)).status, 404);
    assert.equal((await put({ availableQty: 10 })).status, 401);
    assert.equal((await put({ availableQty: 10 }, 'token=forged')).status, 401);
    assert.equal((await put({ availableQty: 10, role: 'ADMIN' }, cookie)).status, 403);
    await authDb.user.update({ where: { email }, data: { role: 'ADMIN' } });
    for (const availableQty of [10, 10, 0, 25]) {
      const response = await put({ availableQty }, cookie);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).inventory.availableQty, availableQty);
      assert.equal((await (await fetch(base)).json()).inventory.availableQty, availableQty);
    }
    for (const data of [{}, [], null, { availableQty: -1 }, { availableQty: 1.5 }, { availableQty: '10' }, { availableQty: 1000001 }]) {
      assert.equal((await put(data, cookie)).status, 400);
    }
    assert.equal((await fetch('http://127.0.0.1:5085/api/inventory/bad-id')).status, 400);
    assert.equal((await put({ availableQty: 1 }, cookie, 'http://127.0.0.1:5085/api/inventory/bad-id')).status, 400);
    assert.equal((await put({ availableQty: 1 }, cookie, `http://127.0.0.1:5085/api/inventory/${randomUUID()}`)).status, 404);
    await assert.rejects(prisma.inventory.update({ where: { productId }, data: { availableQty: -1 } }));
    await stop(productServer);
    assert.equal((await put({ availableQty: 100 }, cookie)).status, 503);
    assert.equal((await (await fetch(base)).json()).inventory.availableQty, 25);
    await authDb.user.update({ where: { email }, data: { role: 'CUSTOMER' } });
    assert.equal((await put({ availableQty: 100 }, cookie)).status, 403);
    await stop(authServer);
    assert.equal((await put({ availableQty: 100 }, cookie)).status, 503);
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await fetch('http://127.0.0.1:5085/ready')).status, 200);
  } finally {
    await stop(inventoryServer); await stop(productServer); await stop(authServer);
    try {
      await prisma.inventory.deleteMany({ where: { productId } });
      await productDb.product.deleteMany({ where: { id: productId } });
      await authDb.user.deleteMany({ where: { email } });
    } finally {
      await prisma.$disconnect(); await productDb.$disconnect(); await authDb.$disconnect();
    }
  }
});
