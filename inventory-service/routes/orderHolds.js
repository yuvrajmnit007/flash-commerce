import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { reserveOrder, releaseOrder, consumeOrder } from '../services/orderHolds.js';

const router = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const secret = process.env.ORDER_HOLD_SECRET;
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!secret || secret.length < 32) return res.status(503).json({ error: 'Order holds not configured.' });
  const provided = Buffer.from(req.get('X-Order-Hold-Secret') ?? '');
  const expected = Buffer.from(secret);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return res.status(401).json({ error: 'Checkout service authentication required.' });
  }
  return next();
});

function respond(res, { orderId, status, expiresAt }) {
  return res.json({ orderId, status, expiresAt });
}

router.put('/:id', async (req, res) => {
  const { items, startedAt } = req.body ?? {};
  if (!uuid.test(req.params.id) || !Array.isArray(items) || !items.length || items.length > 50 ||
      typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt)) || Date.parse(startedAt) > Date.now() + 5000) {
    return res.status(400).json({ error: 'Invalid order hold.' });
  }
  const lines = [];
  const seen = new Set();
  for (const item of items) {
    if (typeof item?.productId !== 'string' || !uuid.test(item.productId) || seen.has(item.productId.toLowerCase()) ||
        !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) {
      return res.status(400).json({ error: 'Invalid or duplicate order line.' });
    }
    seen.add(item.productId.toLowerCase());
    lines.push({ productId: item.productId.toLowerCase(), quantity: item.quantity });
  }
  lines.sort((a, b) => a.productId.localeCompare(b.productId));
  return respond(res, await reserveOrder(req.params.id, lines, new Date(startedAt)));
});

router.post('/:id/release', async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Invalid order ID.' });
  return respond(res, await releaseOrder(req.params.id));
});
router.post('/:id/consume', async (req, res) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Invalid order ID.' });
  return respond(res, await consumeOrder(req.params.id));
});
export default router;
