import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, stock, money } from './api';
import { title } from './art';
import { OrderSummary } from './Orders';

const statuses = [
  'CONFIRMED',
  'RESERVED',
  'DRAFT',
  'EXPIRED',
  'CANCELLED',
  'STOCK_FAILED',
  'RESERVING',
  'CONFIRMING',
  'CANCELLING',
];

function StoreOrders({ run }) {
  const [result, setResult] = useState(null);
  const [expanded, expand] = useState(null);
  const [input, setInput] = useState('');
  const top = useRef(null);
  const status = result?.status || '';
  const orderId = result?.orderId || '';
  const { page = 1, total, totalPages } = result?.pagination || {};
  function load(n, filter = status, id = orderId) {
    run(async () => {
      const query = new URLSearchParams({ page: n, limit: 10 });
      if (filter) query.set('status', filter);
      if (id) query.set('orderId', id);
      const data = await api('checkout/admin/orders?' + query);
      setResult({ ...data, status: filter, orderId: id });
      setInput(id);
      expand(null);
      if (n !== page) top.current?.scrollIntoView({ block: 'start' });
    });
  }
  useEffect(() => {
    load(1);
  }, []);
  return (
    <section className="store-orders" ref={top}>
      <div className="between">
        <select aria-label="Order status" value={status} onChange={(e) => load(1, e.target.value)}>
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {s.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
        <button className="text" onClick={() => load(1)}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      <form
        className="between"
        onSubmit={(e) => {
          e.preventDefault();
          load(1, status, input.trim().replace(/^#/, ''));
        }}
      >
        <input
          type="search"
          aria-label="Order ID"
          placeholder="Order ID or first 8 characters"
          maxLength={37}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button>Find</button>
      </form>
      <div className="between">
        <small>{result && total + (total === 1 ? ' order' : ' orders') + ' · Newest first'}</small>
        {(status || orderId) && (
          <button className="text" onClick={() => load(1, '', '')}>
            Clear filters
          </button>
        )}
      </div>
      {result && !result.orders.length && <p>No orders found.</p>}
      {result?.orders.map((o) => (
        <div key={o.id}>
          <OrderSummary
            order={o}
            expanded={expanded === o.id}
            onClick={() => expand(expanded === o.id ? null : o.id)}
          />
          {expanded === o.id && (
            <div className="store-detail">
              <b>Order ID</b>
              <small className="id">{o.id}</small>
              <b>Customer ID</b>
              <small className="id">{o.userId}</small>
              {o.items.map((item, index) => (
                <p className="between" key={index}>
                  <span>
                    {item.title} · {item.quantity} × {money(item.unitPrice)}
                  </span>
                  <b>{money(item.lineTotal)}</b>
                </p>
              ))}
              <p className="between">
                <b>Total</b>
                <b>{money(o.subtotal)}</b>
              </p>
              {o.payment && <p>Payment · {o.payment.status.replaceAll('_', ' ')}</p>}
              {o.payment?.refundedPaise > 0 && <p>Refunded · {money(o.payment.refundedPaise / 100)}</p>}
              {o.payment?.status === 'REVIEW' && <p>Open the Refunds tab to review this payment.</p>}
            </div>
          )}
        </div>
      ))}
      {totalPages > 1 && (
        <div className="actions">
          <button disabled={page === 1} onClick={() => load(page - 1)}>
            Newer
          </button>
          <small>
            {page} / {totalPages}
          </small>
          <button disabled={page >= totalPages} onClick={() => load(page + 1)}>
            Older
          </button>
        </div>
      )}
    </section>
  );
}

function Refund({ row, run, reload }) {
  const [amount, set] = useState(((row.refundAmountPaise ?? row.amountPaise) / 100).toFixed(2));
  const retained = row.amountPaise - Math.round(Number(amount) * 100);
  const submit = (sync) =>
    run(async () => {
      if (
        !sync &&
        !window.confirm('Submit a Test Mode refund of ' + money(amount) + ' for order ' + row.orderId + '?')
      )
        return;
      const data = await api(
        'checkout/orders/' + row.orderId + '/refund' + (sync ? '/sync' : ''),
        'POST',
        sync ? {} : { amount },
      );
      await reload(data.paymentStatus);
    });
  return (
    <section className="order">
      <b>
        {row.paymentStatus} · {money(row.amountPaise / 100)}
      </b>
      <small className="id">{row.orderId}</small>
      <label>
        Refund in INR
        <input
          type="number"
          step=".01"
          min=".01"
          max={row.amountPaise / 100}
          disabled={row.paymentStatus !== 'REVIEW'}
          value={amount}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <p>Retained if processed · {money(retained / 100)}</p>
      <div className="actions">
        <button onClick={() => submit(true)}>Sync refund</button>
        {(row.paymentStatus === 'REVIEW' ||
          (row.paymentStatus === 'REFUND_PENDING' && !row.gatewayRefundId)) && (
          <button disabled={!amount || Number(amount) <= 0 || retained < 0} onClick={() => submit(false)}>
            {row.paymentStatus === 'REVIEW' ? 'Issue test refund' : 'Retry same refund'}
          </button>
        )}
      </div>
    </section>
  );
}

export function Admin({ products, refresh, run }) {
  const [mode, tab] = useState('Orders'),
    [editing, edit] = useState(null),
    [rows, set] = useState([]),
    [next, cursor] = useState(null);
  const [notice, say] = useState(''),
    [query, search] = useState('');
  async function refunds(result = '', after = '') {
    const response = await api('checkout/refunds' + (after ? '?after=' + after : ''));
    set(after ? [...rows, ...response.items] : response.items);
    cursor(response.next);
    say(result);
  }
  const change = async (m) => {
    tab(m);
    say('');
    edit(null);
    if (m === 'Refunds') await refunds();
  };
  async function save(form) {
    const { quantity, ...fields } = Object.fromEntries(new FormData(form));
    const path = editing.id ? 'product/' + editing.id : 'product';
    const { product } = await api(path, editing.id ? 'PATCH' : 'POST', {
      ...fields,
      imageUrl: fields.imageUrl || null,
    });
    edit({ ...product, quantity });
    await refresh();
    // A failed stock write is recoverable by editing the same saved product.
    if (!editing.id || Number(quantity) !== editing.quantity) {
      try {
        await api('inventory/' + product.id, 'PUT', { availableQty: Number(quantity) });
      } catch (e) {
        throw Error('Product saved. Retry the stock change. ' + e.message);
      }
    }
    edit(null);
    say('Product saved');
  }
  const archive = (p) =>
    run(async () => {
      if (!window.confirm('Archive ' + title(p) + '? This removes it from the catalog.')) return;
      await api('product/' + p.id, 'DELETE');
      await refresh();
      say('Product archived');
    });
  return (
    <>
      <div className="actions">
        {['Orders', 'Catalog', 'Refunds'].map((m) => (
          <button
            className={mode === m ? 'chosen' : ''}
            aria-pressed={mode === m}
            key={m}
            onClick={() => (m === 'Refunds' ? run(() => change(m)) : change(m))}
          >
            {m}
          </button>
        ))}
      </div>
      {notice && <p role="status">{notice}</p>}
      {mode === 'Orders' ? (
        <StoreOrders run={run} />
      ) : mode === 'Refunds' ? (
        <>
          <p>Captured payments on closed orders. Refunds require explicit approval.</p>
          {!rows.length && <p>Queue empty.</p>}
          {rows.map((r) => (
            <Refund row={r} key={r.orderId} run={run} reload={refunds} />
          ))}
          {next && <button onClick={() => run(() => refunds('', next))}>Load more</button>}
        </>
      ) : editing ? (
        <form
          key={editing.id || 'new'}
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            run(() => save(form));
          }}
        >
          <label>
            Product name
            <input required maxLength="200" name="title" defaultValue={editing.title} />
          </label>
          <label>
            Price (INR)
            <input required type="number" step=".01" min=".01" name="price" defaultValue={editing.price} />
          </label>
          <label>
            Available stock
            <input
              required
              type="number"
              min="0"
              max="1000000"
              name="quantity"
              defaultValue={editing.quantity ?? 0}
            />
          </label>
          <label>
            Description
            <textarea name="description" maxLength="2000" defaultValue={editing.description} />
          </label>
          <label>
            Image URL (HTTPS)
            <input type="url" name="imageUrl" defaultValue={editing.imageUrl} />
          </label>
          <button className="primary">Save product</button>
          <button type="button" onClick={() => edit(null)}>
            Back
          </button>
        </form>
      ) : (
        <>
          <button className="primary" onClick={() => edit({})}>
            Add product
          </button>
          <input
            aria-label="Filter products"
            placeholder="Find a product"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {products
            .filter((p) => p.title.toLowerCase().includes(query.toLowerCase()))
            .map((p) => (
              <div className="admin-row" key={p.id}>
                <span>
                  {p.title}
                  <small>{money(p.price)}</small>
                </span>
                <button onClick={() => run(async () => edit({ ...p, quantity: await stock(p.id) }))}>
                  Edit stock & price
                </button>
                <button onClick={() => archive(p)}>Archive</button>
              </div>
            ))}
        </>
      )}
    </>
  );
}
