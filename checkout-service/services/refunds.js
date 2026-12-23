import { randomUUID } from 'node:crypto';
import { prisma } from '../db/prisma.js';
import { HttpError } from './snapshot.js';
import { fetchPayment, listRefunds, createRefund } from './razorpay.js';

const states = new Map([
  ['pending', 'REFUND_PENDING'], ['processed', 'REFUNDED'], ['failed', 'REFUND_FAILED'],
]);
const terminal = ['REFUNDED', 'PARTIALLY_REFUNDED', 'REFUND_FAILED'];
const refundable = ['REVIEW', 'REFUND_PENDING', ...terminal];
const refundId = /^rfnd_[a-zA-Z0-9]{1,75}$/;

// Match the catalog's decimal-string convention. Never round a client amount.
export function parseRefundBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Send {} for a full refund or an INR amount string.');
  }
  const keys = Object.keys(body);
  if (!keys.length) return null;
  if (keys.length !== 1 || keys[0] !== 'amount' || typeof body.amount !== 'string' ||
      !/^(0|[1-9]\d{0,13})(\.\d{1,2})?$/.test(body.amount)) {
    throw new HttpError(400, 'Use only amount as an INR string, for example "586.04".');
  }
  const [rupees, fraction = ''] = body.amount.split('.');
  const paise = BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (paise <= 0n) throw new HttpError(400, 'Refund must be greater than zero.');
  return paise;
}

export function refundTotals(p) {
  const processed = ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(p.status);
  const amount = p.refundAmountPaise == null ? null : Number(p.refundAmountPaise);
  return { amountPaise: Number(p.amountPaise), refundAmountPaise: amount,
    refundedPaise: processed ? amount : 0,
    retainedPaise: processed ? Number(p.amountPaise) - amount : null };
}

function checkIntent(p, requested) {
  if (requested != null && p.refundAmountPaise != null && requested !== p.refundAmountPaise) {
    throw new HttpError(409, 'A different refund amount is already recorded. Use refund/sync.');
  }
}

async function result(orderId, requested) {
  const p = await prisma.payment.findUniqueOrThrow({ where: { orderId }, include: { order: true } });
  checkIntent(p, requested);
  return { orderStatus: p.order.status, paymentStatus: p.status, ...refundTotals(p),
    currency: p.order.currency, gatewayRefundId: p.gatewayRefundId };
}

async function saveRefund(p, refund, requested) {
  let status = states.get(refund?.status);
  if (!status || typeof refund.id !== 'string' || !refundId.test(refund.id) ||
      refund.payment_id !== p.gatewayPaymentId || refund.currency !== 'INR' ||
      !Number.isSafeInteger(refund.amount) || refund.amount <= 0 || refund.amount > Number(p.amountPaise) ||
      (p.refundAmountPaise != null && BigInt(refund.amount) !== p.refundAmountPaise) ||
      (p.gatewayRefundId && p.gatewayRefundId !== refund.id)) {
    throw new HttpError(409, 'Refund details conflict with this payment. Check the dashboard.');
  }
  const amount = BigInt(refund.amount);
  if (status === 'REFUNDED' && amount < p.amountPaise) status = 'PARTIALLY_REFUNDED';
  // A delayed pending response may never overwrite the processed result.
  await prisma.payment.updateMany({
    where: { id: p.id, status: { in: ['REVIEW', 'REFUND_PENDING'] },
      AND: [
        { OR: [{ gatewayRefundId: null }, { gatewayRefundId: refund.id }] },
        { OR: [{ refundAmountPaise: null }, { refundAmountPaise: amount }] },
      ] },
    data: { status, gatewayRefundId: refund.id, refundAmountPaise: amount },
  });
  const saved = await result(p.orderId, requested);
  if (saved.gatewayRefundId !== refund.id) throw new HttpError(409, 'Conflicting refund ID.');
  return saved;
}

// Only the admin submit route supplies an actor. Sync only reads from the provider.
export async function resolveRefund(orderId, { actor = null, expectedId = null, amountPaise = null } = {}) {
  const p = await prisma.payment.findUnique({ where: { orderId }, include: { order: true } });
  if (!p?.gatewayPaymentId || !p.gatewayOrderId || !['EXPIRED', 'CANCELLED'].includes(p.order.status) ||
      !refundable.includes(p.status) || p.order.currency !== 'INR' || !Number.isSafeInteger(Number(p.amountPaise)) ||
      !p.order.subtotal.mul(100).equals(p.amountPaise.toString())) {
    throw new HttpError(409, 'Only a captured payment under review on a closed order is eligible.');
  }
  const requested = actor ? amountPaise ?? p.amountPaise : null;
  if (requested != null && (requested <= 0n || requested > p.amountPaise)) {
    throw new HttpError(400, 'Refund must be positive and cannot exceed the captured amount.');
  }
  checkIntent(p, requested);
  if (terminal.includes(p.status)) return result(orderId, requested);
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
  if (refunds.items.length === 1) return saveRefund(p, refunds.items[0], requested);
  if (payment.status !== 'captured' || payment.captured !== true || payment.amount_refunded !== 0 ||
      payment.refund_status != null || p.gatewayRefundId) {
    throw new HttpError(409, 'Cannot confirm the full refundable balance. Sync again or check the dashboard.');
  }
  if (!actor) return result(orderId);

  // Claim once before external I/O. Only an explicit admin retry can recover
  // an unacknowledged submission after 30s, with the original idempotency key.
  // Preserve the original full-refund key. A partial request following a
  // definitive full-refund rejection needs a new key for its different body.
  const refundKey = p.refundKey ?? (requested === p.amountPaise ? p.orderId : randomUUID());
  const claimed = await prisma.payment.updateMany({
    where: { id: p.id, gatewayRefundId: null, OR: [
      { status: 'REVIEW', refundAmountPaise: null },
      { status: 'REFUND_PENDING', refundAmountPaise: requested, refundKey, updatedAt: { lt: new Date(Date.now() - 30000) } },
    ] },
    data: { status: 'REFUND_PENDING', refundAmountPaise: requested, refundKey,
      refundRequestedBy: p.status === 'REVIEW' ? actor : p.refundRequestedBy, updatedAt: new Date() },
  });
  if (!claimed.count) return result(orderId, requested);
  const intent = { ...p, refundAmountPaise: requested, refundKey };
  let refund;
  try { refund = await createRefund(intent); }
  catch (error) {
    if (error.rejected) {
      await prisma.payment.updateMany({ where: { id: p.id, status: 'REFUND_PENDING', gatewayRefundId: null, refundKey },
        data: { status: 'REVIEW', refundAmountPaise: null, refundKey: null } });
      throw new HttpError(502, 'Razorpay rejected the refund. Check the Test Mode dashboard and sync before retrying.');
    }
    throw new HttpError(503, 'Refund outcome uncertain. Use refund/sync before retrying this order.');
  }
  return saveRefund(intent, refund, requested);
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
