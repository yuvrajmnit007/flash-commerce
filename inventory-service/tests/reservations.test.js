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

test('reservation races, idempotency, ownership, release, expiry and restart recovery', async () => {
  const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
  const productEnv = parseEnv(readFileSync(new URL('../../product-service/.env', import.meta.url), 'utf8'));
  const authDb = new AuthClient({ datasources: { db: { url: authEnv.DATABASE_URL } } });
  const productDb = new ProductClient({ datasources: { db: { url: productEnv.DATABASE_URL } } });
  const emails = [0, 1].map(i => `hold-${i}-${randomUUID()}@example.test`);
  const productId = randomUUID();
  const base = 'http://127.0.0.1:5092/api/inventory';
  const users = [], cookies = [];
  let authServer, productServer, inventoryServer;
  const env = { AUTH_SERVICE_URL: 'http://127.0.0.1:5090', PRODUCT_SERVICE_URL: 'http://127.0.0.1:5091', PORT: '5092', RESERVATION_TTL_SECONDS: '60', RESERVATION_SWEEP_INTERVAL_MS: '100' };
  const request = (method, path, cookie, body, key) => fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const hold = (cookie, key = randomUUID(), quantity = 1, pid = productId) => request('POST', '/reservations', cookie, { productId: pid, quantity }, key);
  const stock = async (available, reserved) => {
    const row = await prisma.inventory.findUniqueOrThrow({ where: { productId } });
    assert.equal(row.availableQty, available); assert.equal(row.reservedQty, reserved);
  };
  const expireFixture = id => prisma.reservation.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  async function waitExpired(id) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if ((await prisma.reservation.findUniqueOrThrow({ where: { id } })).status === 'EXPIRED') return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Expiry worker did not reclaim persisted hold.');
  }
  try {
    authServer = await start(fileURLToPath(new URL('../../auth-service/', import.meta.url)), { DATABASE_URL: authEnv.DATABASE_URL, JWT_SECRET: randomBytes(48).toString('hex'), PORT: '5090', NODE_ENV: 'development' });
    productServer = await start(fileURLToPath(new URL('../../product-service/', import.meta.url)), { DATABASE_URL: productEnv.DATABASE_URL, AUTH_SERVICE_URL: 'http://127.0.0.1:5090', PORT: '5091' });
    inventoryServer = await start(fileURLToPath(new URL('../', import.meta.url)), env);
    await productDb.product.create({ data: { id: productId, title: 'Reservation fixture', price: '10.00' } });
    await prisma.inventory.create({ data: { productId, availableQty: 1 } });
    for (const email of emails) {
      users.push(await authDb.user.create({ data: { firstName: 'Hold', lastName: 'Test', email, passwordHash: await bcrypt.hash('Reservation-test-123', 12) } }));
      const login = await fetch('http://127.0.0.1:5090/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Reservation-test-123' }) });
      assert.equal(login.status, 200); cookies.push(login.headers.get('set-cookie').split(';')[0]);
    }
    const [a, b] = cookies;
    assert.equal((await hold()).status, 401);
    assert.equal((await hold('token=invalid')).status, 401);
    assert.equal((await request('POST', '/reservations', a, { productId, quantity: 1 })).status, 400);
    assert.equal((await hold(a, 'invalid')).status, 400);
    for (const quantity of [0, -1, '1', 1.5, 101]) assert.equal((await hold(a, randomUUID(), quantity)).status, 400);
    assert.equal((await hold(a, randomUUID(), 1, 'bad-id')).status, 400);
    assert.equal((await hold(a, randomUUID(), 1, randomUUID())).status, 404);
    const race = await Promise.all([hold(a), hold(b)]);
    assert.deepEqual(race.map(r => r.status).sort(), [201, 409]);
    const winnerIndex = race.findIndex(r => r.status === 201);
    const first = (await race[winnerIndex].json()).reservation;
    const winner = cookies[winnerIndex], loser = cookies[1 - winnerIndex];
    await stock(0, 1);
    assert.ok(new Date(first.expiresAt).getTime() > Date.now() + 50000);
    assert.equal((await request('GET', `/reservations/${first.id}`, loser)).status, 404);
    assert.equal((await request('POST', `/reservations/${first.id}/release`, loser)).status, 404);
    await authDb.user.update({ where: { id: users[0].id }, data: { role: 'ADMIN' } });
    assert.equal((await request('PUT', `/${productId}`, a, { availableQty: 100 })).status, 409);
    const releases = await Promise.all([request('POST', `/reservations/${first.id}/release`, winner), request('POST', `/reservations/${first.id}/release`, winner)]);
    for (const r of releases) { assert.equal(r.status, 200); assert.equal((await r.json()).reservation.status, 'RELEASED'); }
    await stock(1, 0);
    const key = randomUUID();
    const duplicates = await Promise.all([hold(a, key), hold(a, key)]);
    assert.deepEqual(duplicates.map(r => r.status).sort(), [200, 201]);
    const bodies = await Promise.all(duplicates.map(r => r.json()));
    const id = bodies[0].reservation.id;
    assert.equal(id, bodies[1].reservation.id);
    assert.equal(await prisma.reservation.count({ where: { userId: users[0].id, idempotencyKey: key } }), 1);
    await stock(0, 1);
    assert.equal((await hold(a, key, 2)).status, 409);
    assert.equal((await hold(a, key, 1, randomUUID())).status, 409);
    assert.equal((await hold(b, key)).status, 409); // user-scoped key, not A's replay
    assert.equal((await request('GET', '/reservations/bad-id', a)).status, 400);
    assert.equal((await request('GET', `/reservations/${randomUUID()}`, a)).status, 404);
    await expireFixture(id); await waitExpired(id); await stock(1, 0);
    const replay = await hold(a, key);
    assert.equal(replay.status, 200); assert.equal((await replay.json()).reservation.status, 'EXPIRED');
    assert.equal((await (await request('POST', `/reservations/${id}/release`, a)).json()).reservation.status, 'EXPIRED');
    await stock(1, 0);
    const recovery = await hold(a); assert.equal(recovery.status, 201);
    const recoveryId = (await recovery.json()).reservation.id;
    await stop(inventoryServer); await expireFixture(recoveryId);
    inventoryServer = await start(fileURLToPath(new URL('../', import.meta.url)), env);
    await waitExpired(recoveryId); await stock(1, 0);
    const contested = await hold(a); assert.equal(contested.status, 201);
    const contestedId = (await contested.json()).reservation.id;
    await stop(inventoryServer); await expireFixture(contestedId);
    const { expireDueReservations, readOrRelease } = await import('../services/reservations.js');
    await Promise.all([expireDueReservations(), expireDueReservations(), readOrRelease({ userId: users[0].id, id: contestedId, release: true })]);
    await stock(1, 0);
    assert.equal((await prisma.reservation.findUniqueOrThrow({ where: { id: contestedId } })).status, 'EXPIRED');
    const { transaction } = await import('../db/transaction.js');
    await assert.rejects(transaction(async tx => {
      await tx.inventory.update({ where: { productId }, data: { availableQty: { decrement: 1 }, reservedQty: { increment: 1 } } });
      throw new Error('Simulated persistence failure');
    }), /Simulated persistence failure/);
    await stock(1, 0);
    await assert.rejects(prisma.inventory.update({ where: { productId }, data: { reservedQty: -1 } }));
    await assert.rejects(prisma.inventory.update({ where: { productId }, data: { reservedQty: 1000000 } }));
    inventoryServer = await start(fileURLToPath(new URL('../', import.meta.url)), env);
    assert.equal((await request('PUT', `/${productId}`, a, { availableQty: 3 })).status, 200);
    await stop(productServer);
    const last = await hold(a); assert.equal(last.status, 201);
    const lastId = (await last.json()).reservation.id;
    await stop(authServer);
    assert.equal((await hold(a)).status, 503);
    assert.equal((await request('GET', `/reservations/${lastId}`, a)).status, 503);
    assert.equal((await request('POST', `/reservations/${lastId}/release`, a)).status, 503);
    assert.equal((await fetch(`${base}/${productId}`)).status, 200);
  } finally {
    await stop(inventoryServer); await stop(productServer); await stop(authServer);
    try {
      await prisma.reservation.deleteMany({ where: { productId } });
      await prisma.inventory.deleteMany({ where: { productId } });
      await productDb.product.deleteMany({ where: { id: productId } });
      await authDb.user.deleteMany({ where: { email: { in: emails } } });
    } finally { await prisma.$disconnect(); await productDb.$disconnect(); await authDb.$disconnect(); }
  }
});
