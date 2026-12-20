import { prisma } from '../db/prisma.js';
import { HttpError, transaction } from '../db/transaction.js';
import { reservationTtlSeconds } from '../config/reservations.js';

// Status transition and stock return must commit together. ACTIVE is the guard
// that prevents repeated release or competing expiry workers returning stock twice.
async function finish(tx, reservation, status) {
  if (reservation.status !== 'ACTIVE') return reservation;
  const changed = await tx.reservation.updateMany({
    where: { id: reservation.id, status: 'ACTIVE' }, data: { status },
  });
  if (changed.count === 1) {
    await tx.inventory.update({
      where: { productId: reservation.productId },
      data: { availableQty: { increment: reservation.quantity }, reservedQty: { decrement: reservation.quantity } },
    });
  }
  return tx.reservation.findUniqueOrThrow({ where: { id: reservation.id } });
}

export function reserve({ userId, productId, quantity, idempotencyKey }) {
  return transaction(async tx => {
    const existing = await tx.reservation.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
    if (existing) {
      if (existing.productId !== productId || existing.quantity !== quantity) {
        throw new HttpError(409, 'Idempotency-Key was already used with a different product or quantity.');
      }
      const reservation = existing.status === 'ACTIVE' && existing.expiresAt <= new Date()
        ? await finish(tx, existing, 'EXPIRED') : existing;
      return { reservation, replayed: true };
    }
    // The stock predicate and decrement are ONE database operation.
    const stock = await tx.inventory.updateMany({
      where: { productId, availableQty: { gte: quantity } },
      data: { availableQty: { decrement: quantity }, reservedQty: { increment: quantity } },
    });
    if (stock.count === 0) {
      const exists = await tx.inventory.findUnique({ where: { productId } });
      throw new HttpError(exists ? 409 : 404, exists ? 'Insufficient available stock.' : 'Inventory has not been configured for this product.');
    }
    const reservation = await tx.reservation.create({ data: {
      userId, productId, quantity, idempotencyKey,
      expiresAt: new Date(Date.now() + reservationTtlSeconds * 1000),
    } });
    return { reservation, replayed: false };
  });
}

export function readOrRelease({ userId, id, release = false }) {
  return transaction(async tx => {
    const reservation = await tx.reservation.findFirst({ where: { id, userId } });
    if (!reservation) throw new HttpError(404, 'Reservation not found.');
    if (reservation.status !== 'ACTIVE') return reservation;
    if (reservation.expiresAt <= new Date()) return finish(tx, reservation, 'EXPIRED');
    return release ? finish(tx, reservation, 'RELEASED') : reservation;
  });
}

export async function expireDueReservations() {
  const due = await prisma.reservation.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: new Date() } },
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }], take: 100, select: { id: true },
  });
  for (const { id } of due) {
    await transaction(async tx => {
      const reservation = await tx.reservation.findUnique({ where: { id } });
      if (reservation?.status === 'ACTIVE' && reservation.expiresAt <= new Date()) {
        await finish(tx, reservation, 'EXPIRED');
      }
    });
  }
  return due.length;
}
