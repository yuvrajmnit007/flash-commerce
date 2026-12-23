// Loaded only by the test child with --import. Never forward test or real keys externally.
import assert from 'node:assert/strict';
const original = globalThis.fetch;
const orders = new Map();
const refunds = new Map();
globalThis.fetch = async (url, options) => {
  const target = new URL(url);
  if (target.hostname === '127.0.0.1') return original(url, options);
  assert.equal(target.origin, 'https://api.razorpay.com');
  assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('rzp_test_localfixture:' + process.env.RAZORPAY_KEY_SECRET).toString('base64'));
  const path = target.pathname;
  if (options.method === 'POST' && path === '/v1/orders') {
    const data = JSON.parse(options.body);
    assert.equal(data.currency, 'INR');
    assert.equal(data.partial_payment, false);
    assert.equal(data.amount, 3240);
    assert(!orders.has(data.receipt));
    const order = { ...data, id: 'order_' + data.receipt.replaceAll('-', '').slice(0, 14) };
    orders.set(data.receipt, order);
    if (orders.size === 2) throw new Error('Lost order-create response');
    return Response.json(order);
  }
  if (path === '/v1/orders') return Response.json({ items: [orders.get(target.searchParams.get('receipt'))] });
  if (path.endsWith('/payments')) {
    return Response.json({ items: [{ id: 'pay_' + path.split('/')[3].slice(6), status: 'captured' }] });
  }
  assert.match(path, /^\/v1\/payments\/pay_/);
  if (path.endsWith('/refunds')) {
    const refund = refunds.get(path.split('/')[3]);
    if (refund) refund.status = refund.payment_id.endsWith('Fail') ? 'failed' : 'processed';
    if (refund?.payment_id.endsWith('Partial')) return Response.json({ items: [{ ...refund, amount: 100 }] });
    return Response.json({ items: refund ? [refund] : [] });
  }
  if (path.endsWith('/refund')) {
    const payment = path.split('/')[3];
    const body = JSON.parse(options.body);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['X-Refund-Idempotency'], body.receipt);
    if (payment.endsWith('Custom') || payment.endsWith('Lost')) assert.equal(body.amount, 3105);
    else if (payment.endsWith('Compete')) assert.ok([3000, 3105].includes(body.amount));
    else if (payment.endsWith('Reject')) assert.ok([3240, 3105].includes(body.amount));
    else assert.equal(body.amount, 3240);
    assert.equal(body.speed, 'normal');
    assert(!refunds.has(payment), 'No duplicate refund POST');
    if (payment.endsWith('Reject') && body.amount === 3240) return Response.json({ error: { description: 'invalid request sent' } }, { status: 400 });
    const refund = { id: 'rfnd_' + payment.slice(4), payment_id: payment, amount: body.amount,
      currency: 'INR', status: 'pending' };
    refunds.set(payment, refund);
    if (refunds.size === 2 || payment.endsWith('Lost')) throw new Error('Lost refund response');
    return Response.json(refund);
  }
  const id = path.split('/').at(-1);
  const state = id.endsWith('Pending') ? 'authorized' : 'captured';
  return Response.json({ id, order_id: id.endsWith('Mismatch') ? 'order_other' : 'order_' + id.slice(4, 18),
    amount: id.endsWith('Wrong') ? 1 : 3240, currency: id.endsWith('Foreign') ? 'USD' : 'INR',
    status: state, captured: state === 'captured', amount_refunded: 0 });
};
