import { prisma } from '../db/prisma.js';
import { reservationTtlSeconds } from '../config/reservations.js';
import { transaction } from '../db/transaction.js';

const withItems = { items: { orderBy: { productId: 'asc' } } };

// Only one ACTIVE transition wins. A sale removes held units without restoring availability.
async function settle(tx, hold, action) {
  if (hold.status !== 'ACTIVE') return hold;
  const expired = hold.expiresAt <= new Date();
  if (!expired && !action) return hold;
  const status = expired ? 'EXPIRED' : action;
  const changed = await tx.orderHold.updateMany({
    where: { orderId: hold.orderId, status: 'ACTIVE' }, data: { status },
  });
  if (changed.count) {
    for (const { productId, quantity } of hold.items) {
      await tx.inventory.update({
        where: { productId },
        data: {
          ...(status === 'CONSUMED' ? {} : { availableQty: { increment: quantity } }),
          reservedQty: { decrement: quantity },
        },
      });
    }
  }
  return tx.orderHold.findUniqueOrThrow({ where: { orderId: hold.orderId } });
}

export function reserveOrder(orderId, items, startedAt) {
  return transaction(async tx => {
    const existing = await tx.orderHold.findUnique({ where: { orderId }, include: withItems });
    if (existing) return settle(tx, existing);

    const expiresAt = new Date(startedAt.getTime() + reservationTtlSeconds * 1000);
    if (expiresAt <= new Date()) {
      return tx.orderHold.create({ data: { orderId, status: 'EXPIRED', expiresAt } });
    }

    // Serializable isolation covers the whole stock check and all updates.
    // Save a stable rejection so a delayed duplicate cannot reserve after a restock.
    const rows = await tx.inventory.findMany({
      where: { productId: { in: items.map(item => item.productId) } },
      select: { productId: true, availableQty: true },
    });
    const stock = new Map(rows.map(row => [row.productId, row.availableQty]));
    if (items.some(item => (stock.get(item.productId) ?? 0) < item.quantity)) {
      return tx.orderHold.create({ data: { orderId, status: 'REJECTED' } });
    }

    for (const { productId, quantity } of items) {
      const changed = await tx.inventory.updateMany({
        where: { productId, availableQty: { gte: quantity } },
        data: { availableQty: { decrement: quantity }, reservedQty: { increment: quantity } },
      });
      if (!changed.count) throw new Error('Stock changed during order hold.');
    }
    return tx.orderHold.create({
      data: { orderId, status: 'ACTIVE', expiresAt, items: { create: items } },
    });
  });
}

export function consumeOrder(orderId) {
  return transaction(async tx => {
    const hold = await tx.orderHold.findUnique({ where: { orderId }, include: withItems });
    if (!hold) return { orderId, status: 'MISSING', expiresAt: null };
    return settle(tx, hold, 'CONSUMED');
  });
}

export function releaseOrder(orderId) {
  return transaction(async tx => {
    const hold = await tx.orderHold.findUnique({ where: { orderId }, include: withItems });
    // Cancellation can arrive first when the original HTTP request is delayed.
    if (!hold) return tx.orderHold.create({ data: { orderId, status: 'RELEASED' } });
    return settle(tx, hold, 'RELEASED');
  });
}

export async function expireOrderHolds() {
  const due = await prisma.orderHold.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: new Date() } },
    orderBy: { expiresAt: 'asc' }, take: 100, select: { orderId: true },
  });
  for (const { orderId } of due) {
    await transaction(async tx => {
      const hold = await tx.orderHold.findUnique({ where: { orderId }, include: withItems });
      if (hold) await settle(tx, hold);
    });
  }
}
