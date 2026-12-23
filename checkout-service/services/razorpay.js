import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './snapshot.js';

const keyId = process.env.RAZORPAY_KEY_ID;
const keySecret = process.env.RAZORPAY_KEY_SECRET;
const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

export function testKey() {
  if (!/^rzp_test_[a-zA-Z0-9]+$/.test(keyId ?? '') || !keySecret) {
    throw new HttpError(503, 'Configure Razorpay Test Mode keys in checkout-service/.env and restart checkout.');
  }
  return keyId;
}

function validSignature(message, signature, secret) {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(message).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export function verifyCheckoutSignature(gatewayOrderId, paymentId, signature) {
  testKey();
  return validSignature(gatewayOrderId + '|' + paymentId, signature, keySecret);
}

export function verifyWebhookSignature(bytes, signature) {
  if (!webhookSecret || webhookSecret === keySecret) throw new HttpError(503, 'Configure a separate webhook secret.');
  return Buffer.isBuffer(bytes) && validSignature(bytes, signature, webhookSecret);
}

// The API host is fixed. Never send credentials to redirects or client-supplied URLs.
async function call(path, body, refundKey) {
  const authorization = Buffer.from(testKey() + ':' + keySecret).toString('base64');
  try {
    const res = await fetch('https://api.razorpay.com/v1/' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: { Authorization: 'Basic ' + authorization, 'Content-Type': 'application/json',
        ...(refundKey ? { 'X-Refund-Idempotency': refundKey } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = new HttpError(502, 'Razorpay API returned HTTP ' + res.status + '. Check Test Mode settings.');
      err.rejected = [400, 401, 403, 422].includes(res.status);
      throw err;
    }
    return await res.json();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'Razorpay is unavailable. Check the existing operation before retrying.');
  }
}

export const createGatewayOrder = payment => call('orders', {
  amount: Number(payment.amountPaise), currency: 'INR', receipt: payment.id, partial_payment: false,
});
export async function findGatewayOrder(receipt) {
  const data = await call('orders?receipt=' + encodeURIComponent(receipt));
  const matches = data?.items?.filter(item => item.receipt === receipt) ?? [];
  if (matches.length !== 1) throw new HttpError(503, 'Gateway order creation is unresolved. Check the receipt in Test Mode before retrying.');
  return matches[0];
}
export const fetchPayment = id => call('payments/' + encodeURIComponent(id));
export const listPayments = id => call('orders/' + encodeURIComponent(id) + '/payments');
export const listRefunds = id => call('payments/' + encodeURIComponent(id) + '/refunds');
// The amount and key are committed together before the first gateway request.
export const createRefund = payment => call('payments/' + encodeURIComponent(payment.gatewayPaymentId) + '/refund', {
  amount: Number(payment.refundAmountPaise), speed: 'normal', receipt: payment.refundKey,
}, payment.refundKey);
