import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { createHmac } from 'node:crypto';
import { checkPendingRefunds } from '../workers/recoverRefunds.js';

export async function paymentFlow({ draft, action, read, counters, quantities, zero, a, b, request, base,
  stockDb, prisma, credentials, inventoryDown, inventoryUp, promoteAdmin }) {
  const sign = (payload, secret) => createHmac('sha256', secret).update(payload).digest('hex');
  const start = id => action(id, 'payment');
  const sync = id => action(id, 'payment/sync');
  const verify = (session, suffix = '', tamper = false) => {
    const id = 'pay_' + session.gatewayOrderId.slice(6) + suffix;
    const digest = sign(session.gatewayOrderId + '|' + id, credentials.RAZORPAY_KEY_SECRET);
    return fetch(session.paymentUrl + '/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ razorpay_order_id: session.gatewayOrderId, razorpay_payment_id: id,
        razorpay_signature: tamper ? '0'.repeat(64) : digest }) });
  };
  const sendEvent = (event, tamper = false) => {
    const payload = JSON.stringify(event, null, 2);
    return fetch(base + '/webhooks/razorpay', { method: 'POST', headers: {
      'Content-Type': 'application/json',
      'X-Razorpay-Signature': sign(payload, credentials.RAZORPAY_WEBHOOK_SECRET),
    }, body: tamper ? payload + ' ' : payload });
  };
  const webhook = (session, tamper = false) => sendEvent({ event: 'payment.captured', payload: { payment: { entity: {
    id: 'pay_' + session.gatewayOrderId.slice(6), order_id: session.gatewayOrderId,
  } } } }, tamper);
  const refundEvent = (event, payment, tamper = false) => sendEvent({ event, payload: { refund: { entity: {
    id: payment.gatewayRefundId, payment_id: payment.gatewayPaymentId,
  } } } }, tamper);

  const id = await draft();
  assert.equal((await start(id)).status, 409);
  assert.equal((await action(id)).status, 200);
  assert.equal((await action(id, 'payment', b)).status, 404);
  assert.equal((await action(id, 'payment/sync', b)).status, 404);
  assert.equal((await request('POST', '/orders/' + id + '/payment', a, { amount: 1 })).status, 400);
  const created = await start(id);
  assert.equal(created.status, 200);
  const session = await created.json();
  assert.equal(session.amountPaise, 3240);
  assert.equal((await (await start(id)).json()).gatewayOrderId, session.gatewayOrderId);
  const page = await (await fetch(session.paymentUrl)).text();
  assert.ok(page.includes('https://checkout.razorpay.com/v1/checkout.js'));
  new Script(page.split('<script>')[1].split('</script>')[0]);
  assert.ok(!page.includes(credentials.RAZORPAY_KEY_SECRET));
  assert.ok(!page.includes(credentials.RAZORPAY_WEBHOOK_SECRET));
  assert.equal((await verify(session, '', true)).status, 400);
  assert.equal((await webhook(session, true)).status, 400);
  for (const suffix of ['Wrong', 'Mismatch', 'Foreign']) assert.equal((await verify(session, suffix)).status, 409);
  assert.equal((await (await verify(session, 'Pending')).json()).gatewayStatus, 'authorized');
  await counters(zero, quantities);
  assert.equal((await read(id)).status, 'RESERVED');
  // Expiry before a valid capture requires review. It cannot resurrect stock.
  await stockDb.orderHold.update({ where: { orderId: id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await webhook(session)).status, 204);
  assert.equal((await read(id)).payment.status, 'REVIEW');
  assert.equal((await read(id)).status, 'EXPIRED');
  await counters(quantities, zero);

  const cancelled = await draft();
  await action(cancelled);
  assert.equal((await start(cancelled)).status, 503); // fake gateway lost the reply
  const recovered = await (await start(cancelled)).json();
  assert.ok(recovered.gatewayOrderId);
  await action(cancelled, 'cancel');
  // No callback or webhook. Manual sync must fetch and match the actual payment.
  assert.deepEqual(await (await sync(cancelled)).json(), { orderStatus: 'CANCELLED', paymentStatus: 'REVIEW' });
  assert.equal((await webhook(recovered)).status, 204);
  assert.equal((await read(cancelled)).payment.status, 'REVIEW');
  assert.equal((await read(cancelled)).status, 'CANCELLED');
  await counters(quantities, zero);

  const refund = orderId => action(orderId, 'refund', b);
  const queue = () => request('GET', '/refunds', b);
  assert.equal((await queue()).status, 403);
  assert.equal((await action(id, 'refund')).status, 403);
  assert.equal((await action(id, 'refund/sync', b)).status, 404);
  assert.equal((await (await action(id, 'refund/sync')).json()).paymentStatus, 'REVIEW');
  const admin = await promoteAdmin();
  assert.ok((await (await queue()).json()).items.some(item => item.orderId === id && item.amountPaise === 3240));
  assert.equal((await request('GET', '/refunds?after=invalid', b)).status, 400);
  assert.equal((await request('POST', '/orders/' + id + '/refund', b, { amount: 1 })).status, 400);
  const pending = await refund(id);
  assert.equal(pending.status, 202);
  const initial = await pending.json();
  assert.equal(initial.paymentStatus, 'REFUND_PENDING');
  const firstPayment = (await read(id)).payment;
  assert.equal((await refundEvent('refund.processed', firstPayment, true)).status, 400);
  assert.equal((await refundEvent('refund.processed', { ...firstPayment, gatewayRefundId: 'rfnd_wrong' })).status, 409);
  assert.equal((await read(id)).payment.status, 'REFUND_PENDING');
  assert.equal((await refundEvent('refund.processed', firstPayment)).status, 204);
  assert.equal((await read(id)).payment.status, 'REFUNDED');
  assert.equal((await refundEvent('refund.created', firstPayment)).status, 204);
  assert.equal((await refundEvent('refund.processed', firstPayment)).status, 204);
  const done = await (await action(id, 'refund/sync')).json();
  assert.equal(done.paymentStatus, 'REFUNDED');
  assert.equal(done.gatewayRefundId, initial.gatewayRefundId);
  assert.deepEqual(await (await refund(id)).json(), done);
  assert.equal((await webhook(session)).status, 204);
  assert.equal((await read(id)).payment.status, 'REFUNDED');
  assert.equal((await read(id)).status, 'EXPIRED');
  assert.equal((await prisma.payment.findUnique({ where: { orderId: id } })).refundRequestedBy, admin.id);
  assert.equal((await refund(cancelled)).status, 503);
  // The worker only looks up pending refunds. Never use real credentials in tests.
  const lookedUp = [];
  let cursor = null;
  do {
    cursor = await checkPendingRefunds(cursor, async orderId => {
      lookedUp.push(orderId);
      if (orderId === cancelled) await action(orderId, 'refund/sync', b);
    });
  } while (cursor);
  assert.ok(lookedUp.includes(cancelled));
  assert.ok(!lookedUp.includes(id));
  assert.equal((await read(cancelled)).payment.status, 'REFUNDED');
  const recoveredRefund = await (await action(cancelled, 'refund/sync', b)).json();
  assert.equal(recoveredRefund.paymentStatus, 'REFUNDED');
  assert.equal(recoveredRefund.orderStatus, 'CANCELLED');
  await counters(quantities, zero);

  const lateCapture = async suffix => {
    const orderId = await draft();
    await action(orderId);
    const session = await (await start(orderId)).json();
    await action(orderId, 'cancel');
    assert.equal((await (await verify(session, suffix)).json()).paymentStatus, 'REVIEW');
    return orderId;
  };
  const rejected = await lateCapture('Reject');
  assert.equal((await refund(rejected)).status, 502);
  assert.equal((await read(rejected)).payment.status, 'REVIEW');
  assert.equal((await read(rejected)).payment.gatewayRefundId, null);
  const failed = await lateCapture('Fail');
  assert.equal((await refund(failed)).status, 202);
  assert.equal((await refundEvent('refund.failed', (await read(failed)).payment)).status, 204);
  assert.equal((await read(failed)).payment.status, 'REFUND_FAILED');
  assert.equal((await (await refund(failed)).json()).paymentStatus, 'REFUND_FAILED');
  const partial = await lateCapture('Partial');
  assert.equal((await refund(partial)).status, 202);
  assert.equal((await action(partial, 'refund/sync')).status, 409);
  assert.equal((await read(partial)).payment.status, 'REFUND_PENDING');
  const race = await lateCapture('Concurrent');
  const parallel = await Promise.all([refund(race), refund(race), refund(race)]);
  assert.ok(parallel.every(r => [200, 202].includes(r.status)));
  assert.equal((await (await action(race, 'refund/sync')).json()).paymentStatus, 'REFUNDED');
  await counters(quantities, zero);

  const sale = await draft();
  await action(sale);
  const ready = await (await start(sale)).json();
  await inventoryDown();
  assert.equal((await verify(ready)).status, 503);
  assert.equal((await read(sale)).status, 'CONFIRMING');
  assert.equal((await action(sale, 'cancel')).status, 409);
  await inventoryUp();
  const [callback, event, retry] = await Promise.all([verify(ready), webhook(ready), sync(sale)]);
  assert.equal(callback.status, 200);
  assert.equal(event.status, 204);
  assert.equal(retry.status, 200);
  assert.equal((await webhook(ready)).status, 204);
  assert.equal((await read(sale)).status, 'CONFIRMED');
  assert.equal((await read(sale)).payment.status, 'COMPLETED');
  assert.equal((await refund(sale)).status, 409);
  assert.equal((await stockDb.orderHold.findUniqueOrThrow({ where: { orderId: sale } })).status, 'CONSUMED');
  assert.equal((await action(sale, 'cancel')).status, 409);
  assert.equal((await fetch(ready.paymentUrl)).status, 409);
  await counters(zero, zero);
  assert.equal(await prisma.payment.count({ where: { orderId: sale } }), 1);
}
