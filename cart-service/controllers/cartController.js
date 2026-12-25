import { prisma } from '../db/prisma.js';
import { randomUUID } from 'node:crypto';

if (!process.env.PRODUCT_SERVICE_URL) throw new Error('PRODUCT_SERVICE_URL is required.');
const productBase = new URL(process.env.PRODUCT_SERVICE_URL);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const publicItem = ({ productId, quantity, updatedAt, revision }) => ({ productId, quantity, updatedAt, revision });

export async function getCart(req, res) {
  // Ownership comes only from the verified session, never a supplied userId.
  const items = await prisma.cartItem.findMany({
    where: { userId: req.user.id }, orderBy: { productId: 'asc' },
  });
  return res.json({ items: items.map(publicItem) });
}

export async function setItem(req, res) {
  const { productId } = req.params;
  if (!uuid.test(productId)) return res.status(400).json({ error: 'productId must be a UUID.' });
  const body = req.body;
  if (!body || Array.isArray(body) || !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 100) {
    return res.status(400).json({ error: 'quantity must be an integer between 1 and 100. Use DELETE to remove an item.' });
  }
  try {
    const response = await fetch(new URL(`/api/product/${productId}?fresh=1`, productBase), {
      signal: AbortSignal.timeout(3000), redirect: 'error',
    });
    if (response.status === 404) return res.status(404).json({ error: 'Product not found.' });
    if (!response.ok) return res.status(503).json({ error: 'Product service unavailable.' });
    const { product } = await response.json();
    if (typeof product?.id !== 'string' || product.id.toLowerCase() !== productId.toLowerCase()) {
      return res.status(503).json({ error: 'Product service unavailable.' });
    }
  } catch {
    return res.status(503).json({ error: 'Product service unavailable.' });
  }
  const userId = req.user.id;
  const item = await prisma.cartItem.upsert({
    where: { userId_productId: { userId, productId } },
    create: { userId, productId, quantity: body.quantity },
    // Even a same-quantity edit after checkout is a new cart intent.
    update: { quantity: body.quantity, revision: randomUUID() },
  });
  return res.json({ item: publicItem(item) });
}

export async function removeItem(req, res) {
  const { productId } = req.params;
  if (!uuid.test(productId)) return res.status(400).json({ error: 'productId must be a UUID.' });
  await prisma.cartItem.deleteMany({ where: { userId: req.user.id, productId } });
  return res.status(204).end();
}
