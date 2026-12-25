import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Clock3, RefreshCw, PackageCheck } from 'lucide-react';
import { money, api } from './api';

const date = (createdAt) =>
  new Date(createdAt).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const paymentLabels = {
  CREATING: 'Setting up payment',
  OPEN: 'Payment not verified',
  CAPTURED: 'Payment received',
  COMPLETED: 'Paid',
  REVIEW: 'Payment received · Refund review',
  REFUND_PENDING: 'Refund in progress',
  PARTIALLY_REFUNDED: 'Partially refunded',
  REFUNDED: 'Refunded',
  REFUND_FAILED: 'Refund needs attention',
};

function Status({ order }) {
  const status = order.status;
  return <b className={'pill state-' + status}>{status.replaceAll('_', ' ')}</b>;
}

export function Order({ initial, run, refreshCart, go }) {
  const [order, set] = useState(initial);
  const [now, tick] = useState(Date.now);
  const [events, history] = useState(null);
  const [notice, notify] = useState('');
  const { id, status, payment, holdExpiresAt } = order;
  const base = 'checkout/orders/' + id;
  const seconds = Math.max(0, Math.ceil((Date.parse(holdExpiresAt) - now) / 1000));
  const active = status === 'RESERVED' && seconds > 0;
  const canStart = active && now < Date.parse(order.paymentStartUntil);
  const pending = payment && ['OPEN', 'CREATING', 'CAPTURED'].includes(payment.status);
  const reload = async () => {
    const result = await api(base);
    tick(Date.now());
    set(result.order);
    history(null);
    if (result.order.status === 'CONFIRMED') await refreshCart();
  };
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => {
    if (status === 'RESERVED' && !active) run(reload);
  }, [status, active]);
  const action = (path) =>
    run(async () => {
      notify('');
      let result;
      try {
        result = await api(base + '/' + path, 'POST', {});
      } catch (error) {
        await reload();
        throw error;
      }
      if (result.paymentUrl) {
        const url = new URL(result.paymentUrl);
        if (!/^\/pay\/[a-f0-9-]{36}$/.test(url.pathname)) throw Error('Invalid payment link.');
        location.assign(url.pathname);
        return;
      }
      await reload();
      if (result.gatewayStatus) {
        notify('Latest payment check · ' + result.gatewayStatus.replaceAll('_', ' '));
      } else if (path.endsWith('/sync')) {
        notify('Status checked just now.');
      }
    });
  return (
    <>
      <button className="text back-orders" onClick={() => go('orders')}>
        <ArrowLeft size={16} /> My Orders
      </button>
      <div className="order">
        <div className="between">
          <small>{date(order.createdAt)}</small>
          <Status order={order} />
        </div>
        <small className="id">{id}</small>
        {order.items.map((i) => (
          <p className="between" key={i.productId}>
            <span>
              {i.title} × {i.quantity}
            </span>
            <b>{money(i.lineTotal)}</b>
          </p>
        ))}
        <h3 className="between">
          Total <span>{money(order.subtotal)}</span>
        </h3>
        {payment && (
          <p>
            {paymentLabels[payment.status]}{' '}
            {payment.refundedPaise > 0 && ' · ' + money(payment.refundedPaise / 100) + ' returned'}
          </p>
        )}
        {active && (
          <p className="hold-clock">
            <Clock3 size={19} /> Stock held for {Math.floor(seconds / 60)}:
            {String(seconds % 60).padStart(2, '0')}
          </p>
        )}
        {active && !canStart && !payment && (
          <p>
            Payment starts close 2 minutes before expiry. Cancel this order and check out again from your bag.
          </p>
        )}
        {active && !canStart && pending && (
          <p>New payment attempts are closed. Check the result of your existing attempt below.</p>
        )}
        {status === 'RESERVED' && !active && <p>Hold ended. Refresh the order before trying again.</p>}
        {pending && <p>If you already paid, check payment status before placing another order.</p>}
        {payment?.status === 'REVIEW' && (
          <p className="review-note">
            The stock hold closed before confirmation. This payment is already in the store’s refund review
            queue. Do not pay again.
          </p>
        )}
        {notice && <small role="status">{notice}</small>}
        {['REVIEW', 'REFUND_PENDING'].includes(payment?.status) && (
          <button className="primary" onClick={() => action('refund/sync')}>
            Check refund status
          </button>
        )}
        {status === 'DRAFT' && (
          <button className="primary" onClick={() => action('reserve')}>
            Reserve stock <ArrowRight />
          </button>
        )}
        {canStart && (!payment || payment.status === 'OPEN') && (
          <button className="primary" onClick={() => action('payment')}>
            {pending ? 'Resume' : 'Pay'} {money(order.subtotal)} · Test mode
          </button>
        )}
        {pending && (
          <button className="primary" onClick={() => action('payment/sync')}>
            Check payment status
          </button>
        )}
        <div className="actions">
          <button onClick={() => run(reload)}>
            <RefreshCw size={15} />
            Refresh
          </button>
          {['DRAFT', 'RESERVED', 'RESERVING'].includes(status) && !payment && (
            <button onClick={() => action('cancel')}>Cancel order</button>
          )}
          <button onClick={() => run(async () => history((await api(base + '/events')).events))}>
            Events
          </button>
        </div>
        {events && (
          <small>
            {events.map((e) => e.eventType + ' · ' + e.status).join(' / ') || 'No events recorded.'}
          </small>
        )}
        {(status === 'CONFIRMED' ||
          (!payment && ['STOCK_FAILED', 'EXPIRED', 'CANCELLED'].includes(status))) && (
          <button
            className="text"
            onClick={() =>
              run(async () => {
                await refreshCart();
                go('cart');
              })
            }
          >
            View bag
          </button>
        )}
      </div>
    </>
  );
}

export function Orders(props) {
  const [rows, set] = useState(null),
    [page, setPage] = useState(1),
    [pages, total] = useState(1);
  const load = async (n) => {
    const data = await api('checkout/orders?limit=10&page=' + n);
    set(data.orders);
    total(data.pagination.totalPages);
    setPage(n);
  };
  useEffect(() => {
    props.run(() => load(1));
  }, []);
  return (
    <>
      {rows?.length === 0 && (
        <div className="empty">
          <PackageCheck />
          <h3>No orders yet</h3>
          <button onClick={() => props.go(null)}>Shop the collection</button>
        </div>
      )}
      {rows?.length > 0 && (
        <div className="between order-list-head">
          <small>Newest first</small>
          <button className="text" onClick={() => props.run(() => load(page))}>
            <RefreshCw size={15} /> Refresh
          </button>
        </div>
      )}
      {rows?.map((o) => (
        <OrderSummary key={o.id} order={o} onClick={() => props.run(() => props.openOrder(o.id))} />
      ))}
      <div className="actions">
        {page > 1 && <button onClick={() => props.run(() => load(page - 1))}>Newer</button>}
        {page < pages && <button onClick={() => props.run(() => load(page + 1))}>Older</button>}
      </div>
    </>
  );
}

export function OrderSummary({ order: o, onClick, expanded }) {
  return (
    <button className="order order-summary" aria-expanded={expanded} onClick={onClick}>
      <span className="between">
        <small>{date(o.createdAt)}</small>
        <Status order={o} />
      </span>
      <span className="id">#{o.id.slice(0, 8)}</span>
      <span className="between">
        <strong>
          {o.items[0].title} × {o.items[0].quantity}
          {o.items.length > 1 && ' + ' + (o.items.length - 1) + ' more'}
        </strong>
        <b>{money(o.subtotal)}</b>
      </span>
      <small>{o.payment ? paymentLabels[o.payment.status] : 'No payment started'}</small>
      <span className="details-link">
        {expanded ? 'Hide details' : 'View order'} <ArrowRight size={16} />
      </span>
    </button>
  );
}
