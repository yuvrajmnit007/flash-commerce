import { prisma } from '../db/prisma.js';
import { HttpError, uuid } from '../services/snapshot.js';
import { startPayment, requireActive, recordPayment, syncPayment, paymentIdPattern, minimumPaymentWindowMs } from '../services/payments.js';
import { testKey, verifyCheckoutSignature, verifyWebhookSignature } from '../services/razorpay.js';
import { resolveRefund, handleRefundEvent, parseRefundBody, refundTotals } from '../services/refunds.js';

function validateRequest(req) {
  if (!uuid.test(req.params.id)) throw new HttpError(400, 'Invalid order ID.');
  if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length)) {
    throw new HttpError(400, 'Send no body or {}. The amount comes from the saved order.');
  }
}

async function ownedOrder(req) {
  validateRequest(req);
  const order = await prisma.order.findFirst({ where: { id: req.params.id, userId: req.user.id } });
  if (!order) throw new HttpError(404, 'Order not found.');
  return order;
}

export async function initiate(req, res) {
  const payment = await startPayment(await ownedOrder(req));
  res.json({
    paymentUrl: 'http://127.0.0.1:' + req.socket.localPort + '/pay/' + payment.id,
    gatewayOrderId: payment.gatewayOrderId, amountPaise: Number(payment.amountPaise),
    currency: 'INR', holdExpiresAt: payment.order.holdExpiresAt,
  });
}

export async function sync(req, res) {
  const order = await ownedOrder(req);
  res.json(await syncPayment(order.id));
}

export async function submitRefund(req, res) {
  if (req.user.role !== 'ADMIN') throw new HttpError(403, 'Admin access required.');
  if (!uuid.test(req.params.id)) throw new HttpError(400, 'Invalid order ID.');
  if (!req.is('application/json')) throw new HttpError(400, 'Send a JSON object.');
  const amountPaise = parseRefundBody(req.body);
  const result = await resolveRefund(req.params.id, { actor: req.user.id, amountPaise });
  res.status(result.paymentStatus === 'REFUND_PENDING' ? 202 : 200).json(result);
}

export async function syncRefund(req, res) {
  if (req.user.role === 'ADMIN') validateRequest(req);
  else await ownedOrder(req);
  res.json(await resolveRefund(req.params.id));
}

export async function refundQueue(req, res) {
  if (req.user.role !== 'ADMIN') throw new HttpError(403, 'Admin access required.');
  const after = req.query.after;
  if (after !== undefined && (typeof after !== 'string' || !uuid.test(after))) {
    throw new HttpError(400, 'Invalid order cursor.');
  }
  const rows = await prisma.payment.findMany({
    where: { status: { in: ['REVIEW', 'REFUND_PENDING', 'REFUND_FAILED'] },
      ...(after ? { orderId: { gt: after } } : {}) },
    select: { orderId: true, status: true, amountPaise: true, refundAmountPaise: true, gatewayRefundId: true, updatedAt: true,
      order: { select: { status: true, currency: true } } },
    orderBy: { orderId: 'asc' }, take: 26,
  });
  const items = rows.slice(0, 25).map(p => ({
    orderId: p.orderId, paymentStatus: p.status, ...refundTotals(p), gatewayRefundId: p.gatewayRefundId,
    updatedAt: p.updatedAt, orderStatus: p.order.status, currency: p.order.currency,
  }));
  res.json({ items, next: rows.length > 25 ? items.at(-1).orderId : null });
}

// A local Postman login and a browser do not share cookies. This random UUID
// link exposes only the public checkout parameters until the hold expires.
async function session(req) {
  if (!uuid.test(req.params.session)) throw new HttpError(404, 'Payment session not found.');
  const payment = await prisma.payment.findUnique({ where: { id: req.params.session }, include: { order: true } });
  if (!payment?.gatewayOrderId) throw new HttpError(404, 'Payment session not found.');
  return payment;
}

export async function paymentPage(req, res) {
  const payment = await session(req);
  const returnUrl = '/#orders/' + payment.order.id;
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
  try {
    requireActive(payment.order);
    if (payment.status !== 'OPEN') throw new HttpError(409, 'Payment session closed.');
  } catch (error) {
    if (error.status !== 409) throw error;
    return res.status(409).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Flash Commerce · My Orders</title>
      <main style="font:17px system-ui;margin:12vh auto;max-width:25rem;padding:1.5rem">
      <strong>Flash Commerce</strong><h1>Payment window closed</h1>
      <p>This link can no longer start a payment. If you already paid, check the order before doing anything else.</p>
      <a href="${returnUrl}">View this order</a> · <a href="/#orders">My Orders</a></main></html>`);
  }
  const options = { key: testKey(), amount: Number(payment.amountPaise), currency: 'INR',
    order_id: payment.gatewayOrderId, name: 'Flash Commerce', description: 'Test payment' };
  const config = JSON.stringify(options).replaceAll('<', '\\u003c');
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Flash Commerce · Razorpay test</title>
    <style>body{font:17px system-ui;background:#eef5f4;color:#153b37;margin:0}main{margin:10vh auto;padding:2rem;max-width:25rem;background:white;border-radius:1rem}button{font:inherit;border:0;background:#006358;color:white;padding:1rem;border-radius:.5rem;width:100%;cursor:pointer}button:disabled{opacity:.55}p{line-height:1.5}</style>
    <main><strong>Flash Commerce · Test mode</strong><h1>₹${payment.order.subtotal.toFixed(2)}</h1>
    <p>Use Razorpay test details only. No real charge.</p><button disabled id="pay">Pay with Razorpay</button>
    <p id="message" role="status">Checking the stock hold…</p>
    <a href="${returnUrl}">View this order</a> · <a href="/#orders">My Orders</a></main>
    <script defer src="https://checkout.razorpay.com/v1/checkout.js"></script>
    <script>
      const options = ${config};
      // Navigation time includes script loading. Avoid relying on the device clock.
      const remainingAtRender = ${payment.order.holdExpiresAt.getTime() - Date.now()};
      const minimumWindow = ${minimumPaymentWindowMs};
      const remaining = () => remainingAtRender - performance.now();
      const button = document.getElementById('pay');
      const message = document.getElementById('message');
      let opened = false;
      let verifying = false;
      function tick() {
        if (verifying || opened) return;
        const ms = remaining();
        const seconds = Math.max(0, Math.ceil(ms / 1000));
        button.disabled = ms <= minimumWindow || !window.Razorpay;
        if (ms <= minimumWindow) {
          clearInterval(timer);
          message.textContent = 'Payment window closed. Check this order before starting another checkout.';
        } else if (!window.Razorpay) {
          message.textContent = 'Waiting for Razorpay. Check your connection if it does not load.';
        } else {
          message.textContent = 'Stock held for ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + '. Start payment before the last 2 minutes.';
        }
      }
      const timer = setInterval(tick, 1000);
      window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
      document.addEventListener('DOMContentLoaded', tick);
      tick();
      button.onclick = () => {
        if (opened || verifying || !window.Razorpay || remaining() <= minimumWindow) return tick();
        opened = true;
        button.disabled = true;
        // Leave time for the callback and inventory consumption.
        const checkout = new Razorpay({ ...options,
          timeout: Math.floor(remaining() / 1000) - 30,
          modal: { ondismiss: () => { opened = false; tick(); } },
          handler: async result => {
            verifying = true;
            button.disabled = true;
            clearInterval(timer);
            message.textContent = 'Verifying payment…';
            try {
              const response = await fetch(location.pathname + '/verify', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result)
              });
              const data = await response.json();
              if (!response.ok) throw new Error();
              message.textContent = data.orderStatus === 'CONFIRMED' ? 'Payment verified. Order confirmed.' :
                data.paymentStatus === 'REVIEW' ? 'Payment received. The hold closed before confirmation. This order is in the refund review queue. Do not pay again.' :
                data.paymentStatus === 'REFUNDED' ? 'Test payment refunded. This order is closed.' :
                data.paymentStatus === 'PARTIALLY_REFUNDED' ? 'Test payment partially refunded. Check your order for the amount.' :
                data.paymentStatus === 'REFUND_PENDING' ? 'Refund pending. Do not pay again.' :
                data.paymentStatus === 'REFUND_FAILED' ? 'Refund failed. Contact support.' :
                'Confirmation pending. Check your order before trying again.';
            } catch { message.textContent = 'Confirmation pending. Check payment status before trying again.'; }
          }
        });
        checkout.open();
      };
    </script></html>`);
}

export async function verify(req, res) {
  const payment = await session(req);
  const { razorpay_order_id: orderId, razorpay_payment_id: id, razorpay_signature: signature } = req.body ?? {};
  if (orderId !== payment.gatewayOrderId || typeof id !== 'string' || !paymentIdPattern.test(id) ||
      !verifyCheckoutSignature(payment.gatewayOrderId, id, signature)) {
    throw new HttpError(400, 'Invalid checkout signature or order.');
  }
  res.set('Cache-Control', 'no-store').json(await recordPayment(payment, id));
}

export async function webhook(req, res) {
  if (!verifyWebhookSignature(req.body, req.get('X-Razorpay-Signature'))) {
    throw new HttpError(400, 'Invalid webhook signature.');
  }
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid webhook JSON.'); }
  if (['refund.created', 'refund.processed', 'refund.failed'].includes(event?.event)) {
    await handleRefundEvent(event);
    return res.sendStatus(204);
  }
  if (event?.event !== 'payment.captured') return res.sendStatus(204);
  const entity = event.payload?.payment?.entity;
  if (typeof entity?.order_id !== 'string' || typeof entity.id !== 'string' || !paymentIdPattern.test(entity.id)) {
    throw new HttpError(400, 'Invalid capture event.');
  }
  const payment = await prisma.payment.findUnique({ where: { gatewayOrderId: entity.order_id } });
  if (!payment) return res.sendStatus(204); // Other orders on the same merchant account.
  const result = await recordPayment(payment, entity.id);
  if (result.paymentStatus === 'OPEN') throw new HttpError(503, 'Capture not yet confirmed by gateway.');
  res.sendStatus(204);
}
