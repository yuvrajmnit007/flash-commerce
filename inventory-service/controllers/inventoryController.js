import { prisma } from '../db/prisma.js';
import { HttpError, transaction } from '../db/transaction.js';

if (!process.env.PRODUCT_SERVICE_URL) throw new Error('PRODUCT_SERVICE_URL is required.');
const productBase = new URL(process.env.PRODUCT_SERVICE_URL);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getInventory(req, res) {
  res.set('Cache-Control', 'no-store');
  const { productId } = req.params;
  if (!uuid.test(productId)) return res.status(400).json({ error: 'productId must be a UUID.' });
  const inventory = await prisma.inventory.findUnique({ where: { productId } });
  if (!inventory) return res.status(404).json({ error: 'Inventory has not been configured for this product.' });
  return res.json({ inventory });
}

export async function setInventory(req, res) {
  const { productId } = req.params;
  if (!uuid.test(productId)) return res.status(400).json({ error: 'productId must be a UUID.' });
  const body = req.body;
  if (!body || Array.isArray(body) || !Number.isInteger(body.availableQty)
      || body.availableQty < 0 || body.availableQty > 1000000) {
    return res.status(400).json({ error: 'availableQty must be an integer between 0 and 1000000.' });
  }
  // Product owns the catalog; inventory does not query its database directly.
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
  // Absolute quantity: repeating PUT with 10 leaves quantity at 10, never 20.
  const inventory = await transaction(async tx => {
    const current = await tx.inventory.findUnique({ where: { productId } });
    if (current?.reservedQty > 0) {
      throw new HttpError(409, 'Cannot reset stock while reservations hold units. Release or expire them first.');
    }
    return tx.inventory.upsert({
      where: { productId },
      create: { productId, availableQty: body.availableQty },
      update: { availableQty: body.availableQty },
    });
  });
  return res.json({ inventory });
}
