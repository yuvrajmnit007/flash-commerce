import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'redis';

// Isolate this test from the learner's Redis on 6379, even during outage tests.
export async function testRedis() {
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const { port } = portProbe.address();
  await new Promise(resolve => portProbe.close(resolve));
  let child;
  async function start() {
    const binary = fileURLToPath(new URL('../../.local/redis-dev/redis-8.12.2/src/redis-server', import.meta.url));
    child = spawn(binary, ['--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no'],
      { stdio: ['ignore', 'pipe', 'inherit'], cwd: new URL('../../.local/redis-dev/', import.meta.url) });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(Error('Test Redis startup timed out')); }, 5000);
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('exit', () => { clearTimeout(timer); reject(Error('Test Redis exited')); });
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('Ready to accept connections')) { clearTimeout(timer); resolve(); }
      });
    });
  }
  async function stop() {
    if (child?.exitCode === null && !child.signalCode) {
      const done = once(child, 'exit');
      child.kill('SIGTERM');
      await done;
    }
  }
  await start();
  return { url: 'redis://127.0.0.1:' + port, stop, start };
}

export async function redisFlow({ base, cache, prisma, product, addBag }) {
  const ready = new URL('/ready', base);
  async function waitFor(state) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const response = await fetch(ready);
      assert.equal(response.status, 200);
      if ((await response.json()).cache === state) return;
      await delay(100);
    }
    assert.fail('Cache state never reached ' + state);
  }
  async function read(path, status) {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Cache'), status, path);
    return response.json();
  }
  await waitFor('connected');
  const id = product.id;
  const key = 'fc:catalog:v1:product:' + id;
  const redis = createClient({ url: cache.url, socket: { reconnectStrategy: false } });
  redis.on('error', () => {});
  await redis.connect();
  try {
    const pages = ['?page=1&limit=1', '?page=2&limit=1', '?page=1&limit=2'];
    for (const page of pages) {
      const cold = await read(page, 'MISS');
      assert.deepEqual(await read(page, 'HIT'), cold);
    }
    const version = await redis.get('fc:catalog:v1:list-version');
    assert.ok(version);
    await addBag();
    assert.notEqual(await redis.get('fc:catalog:v1:list-version'), version);
    for (const page of pages) {
      const fresh = await read(page, 'MISS');
      assert.equal(fresh.pagination.total, await prisma.product.count());
    }
    assert.deepEqual((await read('/' + id, 'MISS')).product, product);
    assert.deepEqual((await read('/' + id.toUpperCase(), 'HIT')).product, product);
    const ttl = await redis.pTTL(key);
    assert.ok(ttl > 0 && ttl <= 2000);

    // Simulate a price change outside the API while a public read is cached.
    await prisma.product.update({ where: { id }, data: { price: '1600.00' } });
    assert.equal((await read('/' + id, 'HIT')).product.price, '1499.90');
    assert.equal((await read('/' + id + '?fresh=1', 'BYPASS')).product.price, '1600.00');
    process.env.PRODUCT_SERVICE_URL = new URL(base).origin;
    process.env.CART_SERVICE_URL = 'http://127.0.0.1:5082';
    const { priceItems } = await import('../../checkout-service/services/snapshot.js');
    assert.equal((await priceItems([{ productId: id, quantity: 2 }])).subtotal, '3200.00');
    await delay(ttl + 50);
    assert.equal((await read('/' + id, 'MISS')).product.price, '1600.00');
    await redis.set(key, '{broken');
    assert.equal((await read('/' + id, 'MISS')).product.price, '1600.00');
    await read('/' + id, 'HIT');
    const absent = '00000000-0000-4000-8000-000000000000';
    assert.equal((await fetch(base + '/' + absent)).status, 404);
    assert.equal(await redis.exists('fc:catalog:v1:product:' + absent), 0);
    // A stalled connection must not keep the HTTP request waiting for Redis.
    await redis.sendCommand(['CLIENT', 'PAUSE', '450', 'ALL']);
    await read('/' + id, 'BYPASS');
    await delay(500);
  } finally { redis.destroy(); }
  await cache.stop();
  await waitFor('unavailable');
  await read('/' + id, 'BYPASS');
  await read('?page=1&limit=1', 'BYPASS');
  await cache.start();
  await waitFor('connected');
  await read('/' + id, 'MISS');
  await read('/' + id, 'HIT');
}
