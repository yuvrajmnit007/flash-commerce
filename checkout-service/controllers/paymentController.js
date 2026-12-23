import { prisma } from '../db/prisma.js';
import { HttpError, uuid } from '../services/snapshot.js';
import { startPayment, requireActive, recordPayment, syncPayment, paymentIdPattern } from '../services/payments.js';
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
  requireActive(payment.order);
  if (payment.status !== 'OPEN') throw new HttpError(409, 'Payment session closed.');
  const options = { key: testKey(), amount: Number(payment.amountPaise), currency: 'INR',
    order_id: payment.gatewayOrderId, name: 'Flash Commerce', description: 'Test payment' };
  const config = JSON.stringify(options).replaceAll('<', '\\u003c');
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Flash Commerce · Razorpay test</title>
    <style>body{font:17px system-ui;background:#eef5f4;color:#153b37;margin:0}main{margin:10vh auto;padding:2rem;max-width:25rem;background:white;border-radius:1rem}button{font:inherit;border:0;background:#006358;color:white;padding:1rem;border-radius:.5rem;width:100%;cursor:pointer}button:disabled{opacity:.55}p{line-height:1.5}</style>
    <main><strong>Flash Commerce · Test mode</strong><h1>₹${payment.order.subtotal.toFixed(2)}</h1>
    <p>Use Razorpay test details only. No real charge.</p><button id="pay">Pay with Razorpay</button>
    <p id="message" role="status"></p></main>
    <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
    <script>
      const options = ${config};
      const deadline = ${payment.order.holdExpiresAt.getTime()};
      const button = document.getElementById('pay');
      const message = document.getElementById('message');
      function tick() {
        const seconds = Math.ceil((deadline - Date.now()) / 1000);
        if (seconds <= 0) button.disabled = true;
        message.textContent = seconds > 0 ? 'Stock held for ' + seconds + ' more seconds.' : 'Stock hold expired. Create a new draft.';
      }
      const timer = setInterval(tick, 1000);
      tick();
      button.onclick = () => {
        if (!window.Razorpay) { clearInterval(timer); message.textContent = 'Could not load Razorpay. Check your connection.'; return; }
        if (Date.now() >= deadline) return tick();
        button.disabled = true;
        const checkout = new Razorpay({ ...options,
          modal: { ondismiss: () => { if (Date.now() < deadline) button.disabled = false; } },
          handler: async result => {
            clearInterval(timer);
            message.textContent = 'Verifying payment…';
            try {
              const response = await fetch(location.pathname + '/verify', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result)
              });
              const data = await response.json();
              if (!response.ok) throw new Error();
              message.textContent = data.orderStatus === 'CONFIRMED' ? 'Payment verified. Order confirmed.' :
                data.paymentStatus === 'REVIEW' ? 'Payment captured but stock hold closed. Do not pay again. Contact support for refund review.' :
                data.paymentStatus === 'REFUNDED' ? 'Test payment refunded. This order is closed.' :
                data.paymentStatus === 'PARTIALLY_REFUNDED' ? 'Test payment partially refunded. Check your order for the amount.' :
                data.paymentStatus === 'REFUND_PENDING' ? 'Refund pending. Do not pay again.' :
                data.paymentStatus === 'REFUND_FAILED' ? 'Refund failed. Contact support.' :
                'Confirmation pending. Check the same order in Postman.';
            } catch { message.textContent = 'Confirmation pending. Use payment sync in Postman before trying again.'; }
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
