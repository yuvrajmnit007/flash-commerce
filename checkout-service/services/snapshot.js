import { Prisma } from '@prisma/client';
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
for (const name of ['CART_SERVICE_URL', 'PRODUCT_SERVICE_URL']) {
  if (!process.env[name]) throw new Error(`${name} is required.`);
}
const cartUrl = new URL('/api/cart', process.env.CART_SERVICE_URL);
const productBase = new URL(process.env.PRODUCT_SERVICE_URL);

async function readJson(url, headers, label, missingStatus) {
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (response.status === 401) throw new HttpError(401, 'Session is no longer valid.');
    if (response.status === 404 && missingStatus) throw new HttpError(missingStatus, 'A cart product is no longer available.');
    if (!response.ok) throw new HttpError(503, `${label} service unavailable.`);
    return await response.json();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, `${label} service unavailable.`);
  }
}

export async function buildSnapshot(cookie) {
  const cart = await readJson(cartUrl, { Cookie: cookie }, 'Cart');
  const snapshot = await priceItems(cart?.items);
  const revisions = new Map(cart.items.map(line => [line.productId.toLowerCase(), line.revision]));
  for (const line of snapshot.items) {
    line.cartRevision = revisions.get(line.productId);
    if (!uuid.test(line.cartRevision)) throw new HttpError(503, 'Missing cart revision. Check cart service version.');
  }
  return snapshot;
}

export async function priceItems(lines) {
  if (!Array.isArray(lines)) throw new HttpError(503, 'Invalid cart response.');
  if (lines.length === 0) throw new HttpError(409, 'Cart is empty.');
  if (lines.length > 50) throw new HttpError(409, 'Checkout supports at most 50 distinct products.');
  const ids = new Set();
  for (const item of lines) {
    if (typeof item?.productId !== 'string' || !uuid.test(item.productId) || ids.has(item.productId.toLowerCase())
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) {
      throw new HttpError(503, 'Invalid cart response.');
    }
    ids.add(item.productId.toLowerCase());
  }
  const items = [];
  // Bound catalog fan-out: at most five simultaneous product lookups.
  for (let start = 0; start < lines.length; start += 5) {
    const batch = await Promise.all(lines.slice(start, start + 5).map(async item => {
      // Browsing tolerates cached data. Preview, draft and reserve use current prices.
      const result = await readJson(new URL(`/api/product/${item.productId}?fresh=1`, productBase), {}, 'Product', 409);
      const product = result?.product;
      if (typeof product?.id !== 'string' || product.id.toLowerCase() !== item.productId.toLowerCase() || product.currency !== 'INR'
          || typeof product.title !== 'string' || !product.title.trim() || product.title.length > 200
          || typeof product.price !== 'string' || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(product.price)
          || new Prisma.Decimal(product.price).lte(0)) throw new HttpError(503, 'Invalid product response.');
      const unitPrice = new Prisma.Decimal(product.price);
      return { productId: item.productId.toLowerCase(), title: product.title, quantity: item.quantity,
        unitPrice: unitPrice.toFixed(2), lineTotal: unitPrice.mul(item.quantity).toFixed(2) };
    }));
    items.push(...batch);
  }
  items.sort((a, b) => a.productId.localeCompare(b.productId));
  const subtotal = items.reduce((sum, item) => sum.plus(item.lineTotal), new Prisma.Decimal(0)).toFixed(2);
  return { currency: 'INR', subtotal, items };
}
