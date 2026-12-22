import { prisma } from '../db/prisma.js';
import { HttpError, priceItems } from './snapshot.js';

export const withItems = { items: { orderBy: { productId: 'asc' } } };
const inventory = process.env.INVENTORY_SERVICE_URL;
const secret = process.env.ORDER_HOLD_SECRET;

async function requestHold(order) {
  const cancel = order.status === 'CANCELLING';
  if (!inventory || !secret || secret.length < 32) throw new HttpError(503, 'Order holds not configured.');
  const path = '/internal/order-holds/' + order.id + (cancel ? '/release' : '');
  try {
    const response = await fetch(new URL(path, inventory), {
      method: cancel ? 'POST' : 'PUT',
      redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: { 'Content-Type': 'application/json', 'X-Order-Hold-Secret': secret },
      body: cancel ? undefined : JSON.stringify({
        startedAt: order.reserveStartedAt,
        items: order.items.map(({ productId, quantity }) => ({ productId, quantity })),
      }),
    });
    if (!response.ok) throw new Error('Inventory request failed.');
    const hold = await response.json();
    if (hold.orderId !== order.id || !['ACTIVE', 'REJECTED', 'EXPIRED', 'RELEASED'].includes(hold.status) ||
        (hold.status === 'ACTIVE' && (cancel || !Number.isFinite(Date.parse(hold.expiresAt))))) {
      throw new Error('Invalid hold response.');
    }
    return hold;
  } catch {
    throw new HttpError(503, 'Inventory response unavailable. Check the same order before retrying.');
  }
}

const statuses = { ACTIVE: 'RESERVED', RELEASED: 'CANCELLED', EXPIRED: 'EXPIRED', REJECTED: 'STOCK_FAILED' };
export function due(order) {
  return order.status === 'RESERVING' || order.status === 'CANCELLING' ||
    (order.status === 'RESERVED' && order.holdExpiresAt <= new Date());
}

// Persisted intent + order ID let a retry recover a lost HTTP response.
// Guard every status update so a delayed reserve response cannot undo a cancellation.
export async function reconcile(order) {
  if (!due(order)) return order;
  const hold = await requestHold(order);
  const status = order.status === 'CANCELLING' && hold.status === 'REJECTED' ? 'CANCELLED' : statuses[hold.status];
  await prisma.order.updateMany({
    where: { id: order.id, status: order.status },
    data: { status, holdExpiresAt: hold.expiresAt ? new Date(hold.expiresAt) : null },
  });
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: withItems });
}

export async function changeStock(id, userId, cancel) {
  const where = { id, userId };
  let order = await prisma.order.findFirst({ where, include: withItems });
  if (!order) throw new HttpError(404, 'Order not found.');

  if (!cancel && order.status === 'DRAFT') {
    // Reprice saved quantities, never silently replace the draft with today's cart.
    const fresh = await priceItems(order.items);
    const prices = new Map(fresh.items.map(item => [item.productId, item.unitPrice]));
    if (order.items.some(line => prices.get(line.productId) !== line.unitPrice.toFixed(2))) {
      throw new HttpError(409, 'Catalog price changed. Review a new preview and create a fresh draft.');
    }
    await prisma.order.updateMany({ where: { ...where, status: 'DRAFT' },
      data: { status: 'RESERVING', reserveStartedAt: new Date() } });
  }
  if (cancel) {
    await prisma.order.updateMany({ where: { ...where, status: 'DRAFT' }, data: { status: 'CANCELLED' } });
    await prisma.order.updateMany({ where: { ...where, status: { in: ['RESERVING', 'RESERVED'] } },
      data: { status: 'CANCELLING' } });
  }
  order = await prisma.order.findFirstOrThrow({ where, include: withItems });
  order = await reconcile(order);
  if (!cancel && order.status !== 'RESERVED') {
    if (order.status === 'STOCK_FAILED') throw new HttpError(409, 'Insufficient or missing stock. No items held. Create a fresh draft to retry.');
    throw new HttpError(409, 'Cannot reserve an order in state ' + order.status + '.');
  }
  return order;
}
