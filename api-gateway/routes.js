// Explicit public contract. Never forward arbitrary paths or internal stock calls.
// Delegate UUID validation to the service so it can report 400 consistently.
const id = '[a-zA-Z0-9_-]{1,80}';
const routes = [
  ['user', 'GET', '/api/user/(me|admin-check)'],
  ['user', 'POST', '/api/user/(login|logout|register)'],
  ['product', 'GET', '/api/product(/' + id + ')?'],
  ['product', 'POST', '/api/product(/images/sign)?'],
  ['product', 'PATCH DELETE', '/api/product/' + id],
  ['cart', 'GET', '/api/cart'],
  ['cart', 'PUT DELETE', '/api/cart/items/' + id],
  ['inventory', 'GET PUT', '/api/inventory/' + id],
  ['inventory', 'POST', '/api/inventory/reservations(/' + id + '/release)?'],
  ['inventory', 'GET', '/api/inventory/reservations/' + id],
  ['checkout', 'GET', '/api/checkout/(admin/orders|refunds|orders(/' + id + '(/events)?)?)'],
  [
    'checkout',
    'POST',
    '/api/checkout/(webhooks/razorpay|preview|orders(/' +
      id +
      '/(reserve|cancel|payment|payment/sync|refund|refund/sync))?)',
  ],
  ['checkout', 'GET', '/pay/' + id],
  ['checkout', 'POST', '/pay/' + id + '/verify'],
].map(([service, methods, path]) => ({
  service,
  methods: methods.split(' '),
  path: new RegExp('^' + path + '$'),
}));

export function target(method, path) {
  return routes.find((r) => r.methods.includes(method) && r.path.test(path))?.service;
}

export function upstreams(env) {
  const names = ['user', 'product', 'cart', 'inventory', 'checkout'];
  return Object.fromEntries(
    names.map((name, index) => {
      const setting = (name === 'user' ? 'AUTH' : name.toUpperCase()) + '_SERVICE_URL';
      const url = new URL(env[setting] || 'http://127.0.0.1:' + (5200 + index));
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw Error('Invalid ' + setting);
      return [name, url.origin];
    }),
  );
}
