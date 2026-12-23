import { prisma } from '../db/prisma.js';
import { buildSnapshot, HttpError, uuid } from '../services/snapshot.js';
import { changeStock, reconcile, withItems } from '../services/orderStock.js';
import { refundTotals } from '../services/refunds.js';
import { draftedEvent } from '../services/outbox.js';
const serialize = order => ({ ...order, subtotal: order.subtotal.toFixed(2),
  payment: order.payment ? { ...order.payment, ...refundTotals(order.payment) } : null,
  items: order.items.map(item => ({ ...item, unitPrice: item.unitPrice.toFixed(2), lineTotal: item.lineTotal.toFixed(2) })) });
function emptyBody(req) {
  if (req.body !== undefined && (!req.body || Array.isArray(req.body) || typeof req.body !== 'object' || Object.keys(req.body).length)) {
    throw new HttpError(400, 'Send an empty JSON object or no body. Items and prices are read from your cart and catalog.');
  }
}
export async function preview(req, res) {
  emptyBody(req);
  return res.json({ preview: await buildSnapshot(req.headers.cookie) });
}
export async function createOrder(req, res) {
  emptyBody(req);
  const key = req.get('Idempotency-Key');
  if (!key || !uuid.test(key)) throw new HttpError(400, 'Idempotency-Key header must be a UUID.');
  const where = { userId_idempotencyKey: { userId: req.user.id, idempotencyKey: key.toLowerCase() } };
  const existing = await prisma.order.findUnique({ where, include: withItems });
  if (existing) return res.json({ order: serialize(existing), replayed: true });
  const snapshot = await buildSnapshot(req.headers.cookie);
  try {
    // Nested create commits the draft, its lines and the event together.
    const order = await prisma.order.create({ data: {
      userId: req.user.id, idempotencyKey: key.toLowerCase(), currency: snapshot.currency,
      subtotal: snapshot.subtotal, items: { create: snapshot.items },
      events: { create: draftedEvent(snapshot) },
    }, include: withItems });
    return res.location(`/api/checkout/orders/${order.id}`).status(201).json({ order: serialize(order), replayed: false });
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    const winner = await prisma.order.findUnique({ where, include: withItems });
    if (!winner) throw error;
    return res.json({ order: serialize(winner), replayed: true });
  }
}
export async function listOrders(req, res) {
  const pageText = req.query.page ?? '1', limitText = req.query.limit ?? '20';
  if (typeof pageText !== 'string' || typeof limitText !== 'string' || !/^[1-9]\d{0,4}$/.test(pageText)
      || !/^[1-9]\d{0,2}$/.test(limitText) || Number(limitText) > 100) throw new HttpError(400, 'page must be 1–99999 and limit 1–100.');
  const page = Number(pageText), limit = Number(limitText), where = { userId: req.user.id };
  const [orders, total] = await prisma.$transaction([
    prisma.order.findMany({ where, include: withItems, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit }),
    prisma.order.count({ where }),
  ], { isolationLevel: 'RepeatableRead' });
  res.json({ orders: orders.map(serialize), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
}
export async function getOrder(req, res) {
  if (!uuid.test(req.params.id)) throw new HttpError(400, 'Order ID must be a UUID.');
  const order = await prisma.order.findFirst({ where: { id: req.params.id, userId: req.user.id }, include: withItems });
  if (!order) throw new HttpError(404, 'Order not found.');
  const current = order.status === 'RESERVED' ? await reconcile(order) : order;
  return res.json({ order: serialize(current) });
}

// Owner-only learning endpoint. Expose delivery metadata, never the internal payload.
export async function getOrderEvents(req, res) {
  if (!uuid.test(req.params.id)) throw new HttpError(400, 'Invalid order ID.');
  const order = await prisma.order.findFirst({
    where: { id: req.params.id, userId: req.user.id },
    select: { id: true, events: {
      orderBy: [{ occurredAt: 'asc' }, { eventType: 'asc' }],
      select: { id: true, eventType: true, schemaVersion: true, occurredAt: true, publishedAt: true },
    } },
  });
  if (!order) throw new HttpError(404, 'Order not found.');
  res.json({ orderId: order.id, events: order.events.map(event => ({
    ...event, status: event.publishedAt ? 'PUBLISHED' : 'PENDING',
  })) });
}

async function updateStock(req, res, cancel) {
  emptyBody(req);
  if (!uuid.test(req.params.id)) throw new HttpError(400, 'Order ID must be a UUID.');
  const order = await changeStock(req.params.id, req.user.id, cancel);
  return res.json({ order: serialize(order) });
}
export const reserveOrder = (req, res) => updateStock(req, res, false);
export const cancelOrder = (req, res) => updateStock(req, res, true);
