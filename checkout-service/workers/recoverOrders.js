import { prisma } from '../db/prisma.js';
import { reconcile, withItems } from '../services/orderStock.js';

// One pass on startup and every five seconds. Use the persisted timestamps on retry.
export function startRecovery() {
  let running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try {
      const orders = await prisma.order.findMany({
        where: { OR: [
          { status: { in: ['RESERVING', 'CANCELLING', 'CONFIRMING'] }, updatedAt: { lte: new Date(Date.now() - 5000) } },
          { status: 'RESERVED', holdExpiresAt: { lte: new Date() } },
        ] },
        include: withItems, orderBy: { updatedAt: 'asc' }, take: 50,
      });
      for (const order of orders) {
        try { await reconcile(order); }
        catch (error) {
          console.error('Order recovery deferred:', error.code || error.name);
          if (error.status === 503) break;
        }
      }
    } catch (error) {
      console.error('Order recovery failed:', error.code || error.name);
    } finally { running = false; }
  }
  const timer = setInterval(sweep, 5000);
  timer.unref();
  void sweep();
  return () => clearInterval(timer);
}
