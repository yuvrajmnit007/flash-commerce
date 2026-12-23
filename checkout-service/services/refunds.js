import { prisma } from '../db/prisma.js';
import { HttpError } from './snapshot.js';
import { fetchPayment, listRefunds, createRefund } from './razorpay.js';

const states = new Map([
  ['pending', 'REFUND_PENDING'], ['processed', 'REFUNDED'], ['failed', 'REFUND_FAILED'],
]);
const refundable = ['REVIEW', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'];
const refundId = /^rfnd_[a-zA-Z0-9]{1,75}$/;

async function result(orderId) {
  const p = await prisma.payment.findUniqueOrThrow({ where: { orderId }, include: { order: true } });
  return { orderStatus: p.order.status, paymentStatus: p.status, amountPaise: Number(p.amountPaise),
    currency: p.order.currency, gatewayRefundId: p.gatewayRefundId };
}

async function saveRefund(p, refund) {
  const status = states.get(refund?.status);
  if (!status || typeof refund.id !== 'string' || !refundId.test(refund.id) ||
      refund.payment_id !== p.gatewayPaymentId || refund.currency !== 'INR' ||
      refund.amount !== Number(p.amountPaise) || (p.gatewayRefundId && p.gatewayRefundId !== refund.id)) {
    throw new HttpError(409, 'Refund details conflict with this payment. Check the dashboard.');
  }
  // A delayed pending response may never overwrite the processed result.
  await prisma.payment.updateMany({
    where: { id: p.id, status: { in: ['REVIEW', 'REFUND_PENDING'] },
      OR: [{ gatewayRefundId: null }, { gatewayRefundId: refund.id }] },
    data: { status, gatewayRefundId: refund.id },
  });
  const saved = await result(p.orderId);
  if (saved.gatewayRefundId !== refund.id) throw new HttpError(409, 'Conflicting refund ID.');
  return saved;
}

// Only the admin submit route supplies an actor. Sync only reads from the provider.
export async function resolveRefund(orderId, { actor = null, expectedId = null } = {}) {
  const p = await prisma.payment.findUnique({ where: { orderId }, include: { order: true } });
  if (!p?.gatewayPaymentId || !p.gatewayOrderId || !['EXPIRED', 'CANCELLED'].includes(p.order.status) ||
      !refundable.includes(p.status) || p.order.currency !== 'INR' || !Number.isSafeInteger(Number(p.amountPaise)) ||
      !p.order.subtotal.mul(100).equals(p.amountPaise.toString())) {
    throw new HttpError(409, 'Only a captured payment under review on a closed order is eligible.');
  }
  if (['REFUNDED', 'REFUND_FAILED'].includes(p.status)) return result(orderId);
  const payment = await fetchPayment(p.gatewayPaymentId);
  if (payment?.id !== p.gatewayPaymentId || payment.order_id !== p.gatewayOrderId ||
      payment.currency !== 'INR' || payment.amount !== Number(p.amountPaise)) {
    throw new HttpError(409, 'Gateway payment mismatch. Check the original payment.');
  }
  // Recover dashboard refunds and responses lost between the gateway and our DB.
  const refunds = await listRefunds(p.gatewayPaymentId);
  if (!Array.isArray(refunds?.items)) throw new HttpError(502, 'Invalid gateway refund list.');
  if (refunds.items.length > 1) throw new HttpError(409, 'Multiple refunds need manual reconciliation.');
  if (expectedId && refunds.items[0]?.id !== expectedId) {
    throw new HttpError(503, 'Webhook refund is not yet visible on this payment.');
  }
  if (refunds.items.length === 1) return saveRefund(p, refunds.items[0]);
  if (payment.status !== 'captured' || payment.captured !== true || payment.amount_refunded !== 0 ||
      payment.refund_status != null || p.gatewayRefundId) {
    throw new HttpError(409, 'Cannot confirm the full refundable balance. Sync again or check the dashboard.');
  }
  if (!actor) return result(orderId);

  // Claim once before external I/O. Only an explicit admin retry can recover
  // an unacknowledged submission after 30s, with the original idempotency key.
  const claimed = await prisma.payment.updateMany({
    where: { id: p.id, gatewayRefundId: null, OR: [
      { status: 'REVIEW' },
      { status: 'REFUND_PENDING', updatedAt: { lt: new Date(Date.now() - 30000) } },
    ] },
    data: { status: 'REFUND_PENDING', refundRequestedBy: p.refundRequestedBy ?? actor, updatedAt: new Date() },
  });
  if (!claimed.count) return result(orderId);
  let refund;
  try { refund = await createRefund(p); }
  catch (error) {
    if (error.rejected) {
      await prisma.payment.updateMany({ where: { id: p.id, status: 'REFUND_PENDING', gatewayRefundId: null },
        data: { status: 'REVIEW' } });
      throw new HttpError(502, 'Razorpay rejected the refund. Check the Test Mode dashboard and sync before retrying.');
    }
    throw new HttpError(503, 'Refund outcome uncertain. Use refund/sync before retrying this order.');
  }
  return saveRefund(p, refund);
}

// A signed event is a notification. Fetch the current state to tolerate replay
// and out-of-order delivery. This path never submits money movement.
export async function handleRefundEvent(event) {
  const entity = event.payload?.refund?.entity;
  if (typeof entity?.id !== 'string' || !refundId.test(entity.id) ||
      typeof entity.payment_id !== 'string' || !/^pay_[a-zA-Z0-9]{1,76}$/.test(entity.payment_id)) {
    throw new HttpError(400, 'Invalid refund event.');
  }
  const p = await prisma.payment.findUnique({ where: { gatewayPaymentId: entity.payment_id } });
  if (!p || !refundable.includes(p.status)) return;
  if (p.gatewayRefundId && entity.id !== p.gatewayRefundId) {
    throw new HttpError(409, 'Refund event conflicts with the recorded refund.');
  }
  const synced = await resolveRefund(p.orderId, { expectedId: entity.id });
  if (event.event !== 'refund.created' && synced.paymentStatus === 'REFUND_PENDING') {
    throw new HttpError(503, 'Final refund status not yet available.');
  }
}
