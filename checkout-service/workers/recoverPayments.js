import { prisma } from '../db/prisma.js';
import { syncPayment } from '../services/payments.js';
import { orderTopic } from '../services/outbox.js';

// Read-only provider lookups. Never retry an ambiguous create or initiate a refund.
export async function reconcilePayments(cursor, sync = syncPayment, topic = orderTopic) {
  const now = Date.now();
  const rows = await prisma.payment.findMany({
    where: { status: { in: ['CREATING', 'OPEN'] }, createdAt: { gte: new Date(now - 86400000), lt: new Date(now - 30000) },
      order: { events: { some: { topic } } }, ...(cursor ? { id: { gt: cursor } } : {}) },
    select: { id: true, orderId: true }, orderBy: { id: 'asc' }, take: 10,
  });
  for (const row of rows) {
    try { await sync(row.orderId); }
    catch (error) { console.warn('Payment lookup deferred', error.status || error.name); }
  }
  return rows.length === 10 ? rows.at(-1).id : null;
}

export function startPaymentRecovery() {
  let cursor, running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { cursor = await reconcilePayments(cursor); }
    catch (error) { console.error('Payment scan failed', error.code || error.name); }
    finally { running = false; }
  }, 60000);
  timer.unref();
  return () => clearInterval(timer);
}
