import { randomUUID } from 'node:crypto';
import { connectCache } from './redis.js';

const prefix = 'fc:catalog:v1';
const versionKey = prefix + ':list-version';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ttl = Number(process.env.PRODUCT_CACHE_TTL_SECONDS ?? 60);
if (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600) {
  throw new Error('PRODUCT_CACHE_TTL_SECONDS must be an integer between 1 and 3600.');
}
const redis = connectCache(process.env.REDIS_URL);
const pending = new Map();
let staleLists = false;

export async function invalidateProduct(id) {
  const key = prefix + ':product:' + id;
  await invalidateLists();
  if (!redis?.isReady) return;
  // A local stale fill must finish before its copy is evicted.
  await pending.get(key)?.catch(() => {});
  await redis.del(key).catch(() => console.warn('Detail eviction deferred to TTL.'));
}

export function cacheStatus() {
  return !redis ? 'disabled' : redis.isReady ? 'connected' : 'unavailable';
}

// Rotating the version invalidates all page sizes. Old and in-flight page
// writes have different keys and disappear naturally when their TTL expires.
export async function invalidateLists() {
  if (!redis) return;
  staleLists = true;
  if (!redis.isReady) return;
  try {
    await redis.set(versionKey, randomUUID());
    staleLists = false;
  } catch {
    console.warn('Catalog list invalidation deferred until the next list read.');
  }
}

async function listVersion() {
  if (staleLists) await invalidateLists();
  if (staleLists) return null;
  const version = await redis.get(versionKey);
  if (version && uuid.test(version)) return version;
  // A fresh random version after eviction cannot resurrect earlier pages.
  const next = randomUUID();
  if (await redis.set(versionKey, next, { condition: 'NX' })) return next;
  const current = await redis.get(versionKey);
  return uuid.test(current) ? current : null;
}

function validProduct(product) {
  return uuid.test(product?.id) && typeof product.title === 'string' &&
    typeof product.price === 'string' && /^\d{1,10}\.\d{2}$/.test(product.price) &&
    product.currency === 'INR' && typeof product.createdAt === 'string';
}

function matches(body, { id, page, limit }) {
  if (id) return validProduct(body?.product) && body.product.id === id;
  return body?.pagination?.page === page && body.pagination.limit === limit &&
    Number.isInteger(body.pagination.total) && Number.isInteger(body.pagination.totalPages) &&
    Array.isArray(body.products) && body.products.length <= limit && body.products.every(validProduct);
}

export async function readCatalog(query, load) {
  const bypass = async () => ({ status: 'BYPASS', body: await load() });
  if (query.fresh || !redis?.isReady) return bypass();

  let key;
  let raw;
  try {
    if (query.id) key = prefix + ':product:' + query.id;
    else {
      const version = await listVersion();
      if (!version) return bypass();
      key = [prefix, 'list', version, query.page, query.limit].join(':');
    }
    raw = await redis.get(key);
  } catch {
    return bypass();
  }
  if (raw !== null) {
    try {
      const body = JSON.parse(raw);
      if (matches(body, query)) return { status: 'HIT', body };
    } catch { /* Invalid JSON is a miss. Replace it from the database. */ }
  }

  // Concurrent misses for the same key share one Prisma read in this process.
  if (pending.has(key)) return pending.get(key);
  const fill = async () => {
    const body = await load(); // Database errors must reach Express.
    if (body) {
      try {
        await redis.set(key, JSON.stringify(body), { expiration: { type: 'EX', value: ttl } });
      } catch { return { status: 'BYPASS', body }; }
    }
    return { status: 'MISS', body };
  };
  const task = fill();
  pending.set(key, task);
  try { return await task; }
  finally { pending.delete(key); }
}
