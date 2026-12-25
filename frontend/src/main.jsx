import React, { useEffect, useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Search,
  ShoppingBag,
  Heart,
  UserRound,
  X,
  Plus,
  Minus,
  Trash2,
  PackageOpen,
  PackageCheck,
  ArrowDownUp,
} from 'lucide-react';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/space-grotesk';
import './style.css';
import { api, money, stock, catalog } from './api';
import { Art, kind, title } from './art';
import { Orders, Order } from './Orders';
import { Admin } from './Admin';

const labels = {
  cart: 'Your bag',
  login: 'Welcome back',
  register: 'Create an account',
  account: 'Your account',
  orders: 'My Orders',
  admin: 'Manage store',
  review: 'Review order',
  order: 'Your order',
  detail: 'Product details',
};
const groups = ['All', 'Fashion', 'Tech', 'Home', 'Sports', 'Stationery', 'More'];
function Drawer({ name, close, error, busy, children }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={labels[name]}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) close();
      }}
    >
      <article>
        <div className="drawer-head between">
          <h2>{labels[name]}</h2>
          <button className="round" aria-label="Close" disabled={busy} onClick={close}>
            <X />
          </button>
        </div>
        {busy && (
          <div className="progress" role="status">
            Working…
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <fieldset disabled={busy}>{children}</fieldset>
      </article>
    </dialog>
  );
}

function Hero({ products, open }) {
  const [slide, set] = useState(0);
  const slides = [
    ['runner', 'Step into', 'your stride.'],
    ['pack', 'Pack for', 'the day.'],
    ['lamp', 'Light up', 'your desk.'],
  ]
    .map(([key, a, b]) => ({ p: products.find((p) => kind(p).art === key), a, b }))
    .filter((s) => s.p);
  const { p, a, b } = slides[slide % slides.length] || { p: products[0], a: 'Fresh finds.', b: 'Every day.' };
  if (!p) return null;
  const move = (n) => set((slide + n + slides.length) % slides.length);
  return (
    <section className={'hero s' + slide}>
      <div className="copy">
        <div className="tag">
          <i /> THE FLASH EDIT
        </div>
        <h1>
          {a}
          <br />
          {b}
        </h1>
        <button className="shop" onClick={() => open(p)}>
          Shop now <ArrowUpRight size={21} />
        </button>
      </div>
      <button className="feature" aria-label={'View ' + title(p)} onClick={() => open(p)}>
        <svg className="trail" viewBox="0 0 700 370" aria-hidden="true">
          <path
            d="M15 225C74 269 153 140 75 141S44 322 255 265 586 168 716 37"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeDasharray="7 9"
          />
          <path
            d="M170 50q0 36 32 36-32 0-32 37 0-37-31-37 31 0 31-36ZM598 194q0 42 39 42-39 0-39 42 0-42-39-42 39 0 39-42Z"
            fill="#fff"
            stroke="currentColor"
            strokeWidth="3"
          />
          <path
            d="m60 276-36 18m59-7-25 30m111-206-10 7m24-85 5-18"
            stroke="currentColor"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </svg>
        <Art p={p} />
        <span className="price-tag">
          {title(p)} <b>{money(p.price)}</b>
        </span>
      </button>
      {slides.length > 1 && (
        <div className="carousel">
          <button aria-label="Previous feature" onClick={() => move(-1)}>
            <ChevronLeft size={19} />
          </button>
          <button aria-label="Next feature" onClick={() => move(1)}>
            <ChevronRight size={19} />
          </button>
        </div>
      )}
    </section>
  );
}

function App() {
  const [products, list] = useState([]),
    [ready, loaded] = useState(false),
    [user, login] = useState(null),
    [cart, bag] = useState([]);
  const [query, search] = useState(''),
    [group, choose] = useState('All'),
    [sort, orderBy] = useState('Featured'),
    [savedOnly, filterSaved] = useState(false);
  const [saved, save] = useState(() => JSON.parse(localStorage.getItem('fc:saved') || '[]'));
  const [panel, pane] = useState(null),
    [selected, select] = useState(null),
    [qty, amount] = useState(1),
    [available, count] = useState(null);
  const [draft, review] = useState(null),
    [purchase, order] = useState(null),
    [busy, working] = useState(false),
    [error, fail] = useState(''),
    [max, more] = useState(12);
  const afterLogin = useRef(null),
    lock = useRef(false);
  const refresh = async () => list(await catalog());
  const refreshCart = async () => bag((await api('cart')).items);
  function go(to, id) {
    fail('');
    pane(to);
    if (to === 'orders' || to === 'order') {
      history.replaceState(null, '', id ? '#orders/' + id : '#orders');
    } else if (to === 'admin') {
      history.replaceState(null, '', '#admin');
    } else if (!['login', 'register'].includes(to) && ordersRoute()) {
      history.replaceState(null, '', location.pathname + location.search);
    }
    if (!to) afterLogin.current = null;
  }
  function showOrder(data) {
    order(data);
    go('order', data.id);
  }
  async function openOrder(id) {
    const data = await api('checkout/orders/' + id);
    showOrder(data.order);
  }
  function ordersRoute() {
    if (location.hash === '#admin') return 'admin';
    const match = /^#orders(?:\/([0-9a-f-]{36}))?$/i.exec(location.hash);
    return match && (match[1] ? { orderId: match[1] } : 'orders');
  }
  function followOrderLink(account) {
    const target = ordersRoute();
    if (!target) return;
    if (!account) {
      afterLogin.current = target;
      go('login');
    } else if (target === 'admin') openAdmin(account);
    else if (target.orderId) run(() => openOrder(target.orderId));
    else go('orders');
  }
  function openAdmin(account) {
    if (account.role === 'ADMIN') return go('admin');
    go('account');
    fail('Sign in with an admin account to view store orders.');
  }
  async function run(fn) {
    if (lock.current) return;
    lock.current = true;
    working(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      if (e.status === 401 && !['login', 'register'].includes(panel)) {
        afterLogin.current = ordersRoute();
        login(null);
        bag([]);
        go('login');
      }
      fail(e.message);
    } finally {
      lock.current = false;
      working(false);
    }
  }
  async function init() {
    try {
      const me = await api('user/me').catch((e) => {
        if (e.status !== 401) throw e;
      });
      if (me) login(me.user);
      followOrderLink(me?.user);
      await Promise.all([refresh(), me && refreshCart()]);
    } catch (e) {
      fail(e.message);
    } finally {
      loaded(true);
    }
  }
  useEffect(() => {
    init();
  }, []);
  useEffect(() => {
    const navigate = () => followOrderLink(user);
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, [user]);
  useEffect(() => {
    more(12);
  }, [group, query, sort, savedOnly]);
  // Show a mix of styles before variants of the same product family.
  const seen = new Map();
  const all = products
    .map((p) => {
      const { rank } = kind(p);
      const variant = seen.get(rank) || 0;
      seen.set(rank, variant + 1);
      return { p, score: variant * 100 + (rank === 0 ? 4.5 : rank) };
    })
    .sort((a, b) => a.score - b.score)
    .map((entry) => entry.p);
  const shown = (sort === 'Newest' ? products : all).filter(
    (p) =>
      (group === 'All' || kind(p).category === group) &&
      (!savedOnly || saved.includes(p.id)) &&
      title(p).toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (sort.startsWith('Price'))
    shown.sort((a, b) => (Number(a.price) - Number(b.price)) * (sort.endsWith('high') ? 1 : -1));
  function reset() {
    choose('All');
    search('');
    filterSaved(false);
    orderBy('Featured');
  }
  function like(id) {
    const next = saved.includes(id) ? saved.filter((x) => x !== id) : [...saved, id];
    save(next);
    localStorage.setItem('fc:saved', JSON.stringify(next));
  }
  function open(p) {
    if (busy) return;
    select(p);
    amount(1);
    count(null);
    go('detail');
    run(async () => count(await stock(p.id)));
  }
  function gated(to) {
    if (!user) {
      afterLogin.current = to;
      go('login');
      return;
    }
    go(to);
    if (to === 'cart') run(refreshCart);
  }
  const changeQty = async (id, n) => {
    await api('cart/items/' + id, n ? 'PUT' : 'DELETE', n ? { quantity: n } : undefined);
    await refreshCart();
  };
  async function add(p, n, current = cart) {
    const total = n + (current.find((i) => i.productId === p.id)?.quantity || 0);
    if (total > 100 || total > (await stock(p.id)))
      throw Error('Not enough units available. Check your bag quantity.');
    await changeQty(p.id, total);
    go('cart');
  }
  function buy(p, n = 1) {
    if (!user) {
      afterLogin.current = { p, n };
      go('login');
      return;
    }
    run(() => add(p, n));
  }
  async function sign(form) {
    const data = Object.fromEntries(new FormData(form));
    if (panel === 'register') await api('user/register', 'POST', data);
    const { user } = await api('user/login', 'POST', { email: data.email, password: data.password });
    login(user);
    const next = afterLogin.current;
    afterLogin.current = null;
    go('account');
    const { items } = await api('cart');
    bag(items);
    if (next === 'admin') openAdmin(user);
    else if (next?.orderId) await openOrder(next.orderId);
    else if (next?.p) await add(next.p, next.n, items);
    else go(next || null);
  }
  function startReview() {
    run(async () => {
      const { preview } = await api('checkout/preview', 'POST', {});
      review(preview);
      go('review');
    });
  }
  async function createOrder() {
    const k = 'fc:checkout:' + user.id;
    const fingerprint = JSON.stringify(draft.items);
    const previous = JSON.parse(sessionStorage.getItem(k) || 'null');
    const key = previous?.fingerprint === fingerprint ? previous.key : crypto.randomUUID();
    sessionStorage.setItem(k, JSON.stringify({ key, fingerprint }));
    const result = await api('checkout/orders', 'POST', {}, key);
    showOrder(result.order);
    sessionStorage.removeItem(k);
  }
  const common = { run, refreshCart, go };
  const inCart = cart.reduce((a, i) => a + i.quantity, 0);
  return (
    <>
      <header>
        <div className="wrap nav">
          <button
            className="brand"
            onClick={() => {
              reset();
              window.scrollTo(0, 0);
            }}
          >
            <img src="/bolt.svg" alt="" />
            Flash<span>Commerce</span>
          </button>
          <div className="search">
            <Search size={20} />
            <input
              type="search"
              placeholder="Search for products"
              value={query}
              aria-label="Search products"
              onChange={(e) => {
                search(e.target.value);
                choose('All');
                filterSaved(false);
              }}
            />
          </div>
          <button className="order-nav" onClick={() => gated('orders')}>
            <PackageCheck size={20} /> My Orders
          </button>
          <div className="nav-actions">
            <button
              aria-label="Saved products"
              aria-pressed={savedOnly}
              onClick={() => {
                reset();
                filterSaved(!savedOnly);
              }}
            >
              <Heart fill={savedOnly ? 'currentColor' : 'none'} />
              {saved.length > 0 && <sup>{saved.length}</sup>}
            </button>
            <button
              aria-label={user ? 'Your account' : 'Sign in'}
              onClick={() => go(user ? 'account' : 'login')}
            >
              <UserRound />
              <span>{user ? user.firstName : 'Sign in'}</span>
            </button>
            <button className="bag" aria-label="Open bag" onClick={() => gated('cart')}>
              <ShoppingBag size={19} />
              <span>Bag</span>
              <b>{inCart}</b>
            </button>
          </div>
        </div>
      </header>
      <main className="wrap">
        {!panel && error && (
          <p className="error" role="alert">
            {error}{' '}
            <button
              onClick={() => {
                fail('');
                init();
              }}
            >
              Reload
            </button>
          </p>
        )}
        {!ready ? (
          <div className="empty">Loading products…</div>
        ) : (
          <>
            {!query && !savedOnly && group === 'All' && <Hero products={all} open={open} />}
            <div className="between heading">
              <h2>{savedOnly ? 'Saved items' : query ? 'Search results' : 'Shop the collection'}</h2>
              <label className="sort">
                <ArrowDownUp size={16} />
                <select aria-label="Sort products" value={sort} onChange={(e) => orderBy(e.target.value)}>
                  {['Featured', 'Newest', 'Price: low to high', 'Price: high to low'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="categories">
              {groups
                .filter((g) => g === 'All' || all.some((p) => kind(p).category === g))
                .map((g) => (
                  <button key={g} aria-pressed={g === group} onClick={() => choose(g)}>
                    {g === 'All' ? 'All items' : g}
                  </button>
                ))}
            </div>
            <div className="grid">
              {shown.slice(0, max).map((p) => (
                <div className="card" key={p.id}>
                  <button
                    className="tile"
                    onClick={() => open(p)}
                    aria-label={'View ' + title(p)}
                    style={{ background: kind(p).bg }}
                  >
                    <Art p={p} />
                  </button>
                  <button
                    className="like"
                    aria-label={'Save ' + title(p)}
                    aria-pressed={saved.includes(p.id)}
                    onClick={() => like(p.id)}
                  >
                    <Heart size={19} fill={saved.includes(p.id) ? '#ff633d' : 'none'} />
                  </button>
                  <div className="between info">
                    <div>
                      <small>{kind(p).category}</small>
                      <button onClick={() => open(p)}>{title(p)}</button>
                      <strong>{money(p.price)}</strong>
                    </div>
                    <button className="round add" onClick={() => buy(p)} aria-label={'Add ' + title(p)}>
                      <Plus size={21} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {!shown.length && (
              <div className="empty">
                <PackageOpen />
                <h3>{products.length ? 'No matching items' : 'The catalog is empty'}</h3>
                <button onClick={reset}>Reset filters</button>
              </div>
            )}
            {shown.length > max && (
              <button className="load" onClick={() => more(max + 12)}>
                Show more <Plus size={18} />
              </button>
            )}
          </>
        )}
      </main>
      <footer className="wrap between">
        <b>Flash Commerce</b>
        <span>Razorpay Test Mode · INR</span>
      </footer>
      {panel && (
        <Drawer key={panel} name={panel} error={error} busy={busy} close={() => go(null)}>
          {panel === 'detail' && (
            <>
              <div className="tile" style={{ background: kind(selected).bg }}>
                <Art p={selected} />
              </div>
              <h2>{title(selected)}</h2>
              <h3>{money(selected.price)}</h3>
              <p>{selected.description}</p>
              <p>
                {available === null
                  ? 'Checking availability…'
                  : available
                    ? available + ' in stock'
                    : 'Currently unavailable'}
              </p>
              <Quantity n={qty} max={Math.min(available, 100)} set={amount} />
              <button className="primary" disabled={!available} onClick={() => buy(selected, qty)}>
                Add to bag <ShoppingBag size={20} />
              </button>
            </>
          )}
          {['register', 'login'].includes(panel) && (
            <form
              key={panel}
              onSubmit={(e) => {
                e.preventDefault();
                const f = e.currentTarget;
                run(() => sign(f));
              }}
            >
              {panel === 'register' && (
                <>
                  <label>
                    First name
                    <input name="firstName" required maxLength="100" />
                  </label>
                  <label>
                    Last name
                    <input name="lastName" required maxLength="100" />
                  </label>
                </>
              )}
              <label>
                Email
                <input name="email" type="email" required autoComplete="email" />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  required
                  minLength={panel === 'register' ? 8 : 1}
                  autoComplete={panel === 'register' ? 'new-password' : 'current-password'}
                />
              </label>
              <button className="primary">
                {panel === 'login' ? 'Sign in' : 'Create account'} <ArrowRight size={19} />
              </button>
              <button
                type="button"
                className="text"
                onClick={() => go(panel === 'login' ? 'register' : 'login')}
              >
                {panel === 'login' ? 'New here? Create account' : 'Already registered? Sign in'}
              </button>
            </form>
          )}
          {panel === 'account' && user && (
            <>
              <h2>
                {user.firstName} {user.lastName}
              </h2>
              <p>{user.email}</p>
              <button className="primary" onClick={() => go('orders')}>
                Order history <ArrowRight />
              </button>
              {user.role === 'ADMIN' && (
                <button className="primary" onClick={() => go('admin')}>
                  Manage store
                </button>
              )}
              <button
                onClick={() =>
                  run(async () => {
                    await api('user/logout', 'POST', {});
                    login(null);
                    bag([]);
                    go(null);
                  })
                }
              >
                Sign out
              </button>
            </>
          )}
          {panel === 'cart' && (
            <>
              {!cart.length ? (
                <div className="empty">
                  <ShoppingBag />
                  <h3>Your bag is empty</h3>
                  <button onClick={() => go(null)}>Continue shopping</button>
                </div>
              ) : (
                <>
                  {cart.map((i) => {
                    const p = products.find((p) => p.id === i.productId);
                    return (
                      <div className="bag-row" key={i.productId}>
                        {p && (
                          <div className="mini" style={{ background: kind(p).bg }}>
                            <Art p={p} />
                          </div>
                        )}
                        <div>
                          <b>{p ? title(p) : 'Unavailable item'}</b>
                          <p>{p && money((Math.round(p.price * 100) * i.quantity) / 100)}</p>
                          <Quantity
                            n={i.quantity}
                            max={100}
                            set={(n) => run(() => changeQty(i.productId, n))}
                          />
                        </div>
                        <button aria-label="Remove item" onClick={() => run(() => changeQty(i.productId, 0))}>
                          <Trash2 size={18} />
                        </button>
                      </div>
                    );
                  })}
                  <button className="primary" onClick={startReview}>
                    Review checkout <ArrowRight />
                  </button>
                  <p>Current prices are checked at checkout.</p>
                </>
              )}
            </>
          )}
          {panel === 'review' && (
            <>
              <p>Review current prices before creating an order.</p>
              {draft.items.map((i) => (
                <p className="between" key={i.productId}>
                  {i.title} × {i.quantity}
                  <b>{money(i.lineTotal)}</b>
                </p>
              ))}
              <h3 className="between">
                Subtotal <span>{money(draft.subtotal)}</span>
              </h3>
              <button className="primary" onClick={() => run(createOrder)}>
                Create order <ArrowRight />
              </button>
              <button onClick={() => gated('cart')}>Back to bag</button>
            </>
          )}
          {panel === 'order' && <Order key={purchase.id} initial={purchase} {...common} />}
          {panel === 'orders' && <Orders openOrder={openOrder} {...common} />}
          {panel === 'admin' && user?.role === 'ADMIN' && (
            <Admin run={run} products={products} refresh={refresh} />
          )}
        </Drawer>
      )}
    </>
  );
}
function Quantity({ n, max, set }) {
  return (
    <div className="qty">
      <button disabled={n <= 1} aria-label="Decrease quantity" onClick={() => set(n - 1)}>
        <Minus size={15} />
      </button>
      <b>{n}</b>
      <button aria-label="Increase quantity" disabled={n >= max} onClick={() => set(n + 1)}>
        <Plus size={15} />
      </button>
    </div>
  );
}
createRoot(document.getElementById('root')).render(<App />);
