import { prisma } from '../db/prisma.js';
import { resolveRefund } from '../services/refunds.js';

// A cursor keeps unresolved payments from starving the rest of the queue.
// Only query pending submissions. REVIEW always needs explicit admin approval.
export async function checkPendingRefunds(after, sync = resolveRefund) {
  const pending = await prisma.payment.findMany({
    where: { status: 'REFUND_PENDING', ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: 'asc' }, select: { id: true, orderId: true }, take: 10,
  });
  for (const { orderId } of pending) {
    try { await sync(orderId); }
    catch (error) { console.error('Refund lookup deferred:', orderId, error.status || error.name); }
  }
  return pending.length === 10 ? pending.at(-1).id : null;
}

export function startRefundRecovery() {
  let cursor = null, running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try { cursor = await checkPendingRefunds(cursor); }
    catch (error) { console.error('Refund recovery failed:', error.code || error.name); }
    finally { running = false; }
  }
  const timer = setInterval(sweep, 30000);
  timer.unref();
  void sweep();
  return () => clearInterval(timer);
}
