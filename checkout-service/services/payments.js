import { prisma } from '../db/prisma.js';
import { HttpError } from './snapshot.js';
import { reconcile, withItems } from './orderStock.js';
import { refundTotals } from './refunds.js';
import { testKey, createGatewayOrder, findGatewayOrder, fetchPayment, listPayments } from './razorpay.js';

export const paymentIdPattern = /^pay_[a-zA-Z0-9]{1,76}$/;
const gatewayIdPattern = /^order_[a-zA-Z0-9]{1,74}$/;
const paymentWithOrder = { order: true };

// Stop opening new payment windows near expiry. A callback already in flight
// must still be verified, even after this cutoff or the stock deadline.
export const minimumPaymentWindowMs = 120_000;
export function paymentStartUntil(order) {
  return order.status === 'RESERVED' && order.holdExpiresAt
    ? new Date(order.holdExpiresAt.getTime() - minimumPaymentWindowMs)
    : null;
}

export function requireActive(order) {
  const cutoff = paymentStartUntil(order);
  const now = Date.now();
  if (!cutoff || order.holdExpiresAt.getTime() <= now) {
    throw new HttpError(409, 'Payment requires an active RESERVED order. Check the hold deadline.');
  }
  if (cutoff.getTime() <= now) {
    throw new HttpError(409, 'Too little time left to start payment. Check this order in My Orders before trying again.');
  }
}

async function bindGatewayOrder(payment, remote) {
  if (!gatewayIdPattern.test(remote?.id) || remote.receipt !== payment.id ||
      remote.amount !== Number(payment.amountPaise) || remote.currency !== 'INR') {
    throw new HttpError(502, 'Unexpected gateway order details.');
  }
  await prisma.payment.updateMany({
    where: { id: payment.id, status: 'CREATING' },
    data: { status: 'OPEN', gatewayOrderId: remote.id },
  });
  const saved = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, include: paymentWithOrder });
  if (saved.gatewayOrderId !== remote.id) throw new HttpError(409, 'Gateway order conflict.');
  return saved;
}

export async function startPayment(order) {
  requireActive(order);
  testKey();
  const amount = order.subtotal.mul(100).toNumber();
  if (order.currency !== 'INR' || !Number.isSafeInteger(amount) || amount < 100) {
    throw new HttpError(400, 'Checkout requires a representable INR amount of at least one rupee.');
  }
  let payment = await prisma.payment.findUnique({ where: { orderId: order.id }, include: paymentWithOrder });
  if (!payment) {
    // Commit one local intent before the external POST. A concurrent caller cannot issue another POST.
    try {
      payment = await prisma.payment.create({ data: { orderId: order.id, amountPaise: BigInt(amount) } });
    } catch (error) {
      if (error.code === 'P2002') throw new HttpError(409, 'Payment is being started. Retry the same order.');
      throw error;
    }
    let remote;
    try { remote = await createGatewayOrder(payment); }
    catch (error) {
      // Only a definite rejection permits another attempt. Ambiguous timeouts retain the receipt.
      if (error.rejected) await prisma.payment.deleteMany({ where: { id: payment.id, status: 'CREATING' } });
      throw error;
    }
    payment = await bindGatewayOrder(payment, remote);
  } else if (payment.status === 'CREATING') {
    payment = await bindGatewayOrder(payment, await findGatewayOrder(payment.id));
  }
  requireActive(payment.order);
  if (payment.status !== 'OPEN') throw new HttpError(409, 'Check the current payment state.');
  return payment;
}

export async function paymentResult(id) {
  const saved = await prisma.payment.findUniqueOrThrow({ where: { id }, include: paymentWithOrder });
  return { orderStatus: saved.order.status, paymentStatus: saved.status,
    ...(saved.refundAmountPaise != null ? refundTotals(saved) : {}) };
}

async function resume(payment) {
  if (payment.status === 'CAPTURED') {
    const order = await prisma.order.findUniqueOrThrow({ where: { id: payment.orderId }, include: withItems });
    if (order.status === 'CONFIRMING') await reconcile(order);
  }
  return paymentResult(payment.id);
}

// Callback, webhook and manual synchronization all pass through the same captured-payment gate.
export async function recordPayment(payment, paymentId) {
  if (typeof paymentId !== 'string' || !paymentIdPattern.test(paymentId)) throw new HttpError(400, 'Invalid payment ID.');
  if (payment.gatewayPaymentId) {
    if (payment.gatewayPaymentId !== paymentId) throw new HttpError(409, 'Conflicting payment ID.');
    return resume(payment);
  }
  const remote = await fetchPayment(paymentId);
  if (remote?.id !== paymentId || remote.order_id !== payment.gatewayOrderId ||
      remote.amount !== Number(payment.amountPaise) || remote.currency !== 'INR') {
    throw new HttpError(409, 'Payment does not match the stored gateway order and amount.');
  }
  if (remote.status !== 'captured' || remote.captured !== true || remote.amount_refunded !== 0) {
    return { ...await paymentResult(payment.id), gatewayStatus: remote.status || 'unknown' };
  }
  // A lost response after this transaction is recoverable from CONFIRMING.
  await prisma.$transaction(async tx => {
    const changed = await tx.payment.updateMany({
      where: { id: payment.id, status: 'OPEN', gatewayPaymentId: null },
      data: { gatewayPaymentId: paymentId, status: 'CAPTURED' },
    });
    if (!changed.count) return;
    const claimed = await tx.order.updateMany({
      where: { id: payment.orderId, status: 'RESERVED' }, data: { status: 'CONFIRMING' },
    });
    // A capture can arrive after cancellation or expiry. Never resurrect those orders.
    if (!claimed.count) await tx.payment.update({ where: { id: payment.id }, data: { status: 'REVIEW' } });
  });
  const saved = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  if (saved.gatewayPaymentId !== paymentId) throw new HttpError(409, 'Conflicting payment ID.');
  return resume(saved);
}

export async function syncPayment(orderId) {
  let payment = await prisma.payment.findUnique({ where: { orderId } });
  if (!payment) throw new HttpError(404, 'Start payment first.');
  if (payment.status === 'CREATING') payment = await bindGatewayOrder(payment, await findGatewayOrder(payment.id));
  if (payment.gatewayPaymentId) return resume(payment);
  const data = await listPayments(payment.gatewayOrderId);
  if (!Array.isArray(data?.items)) throw new HttpError(502, 'Invalid gateway response.');
  const captured = data.items.find(item => item?.status === 'captured');
  if (!captured) return { ...await paymentResult(payment.id), gatewayStatus: data.items[0]?.status ?? 'awaiting_payment' };
  return recordPayment(payment, captured.id);
}
