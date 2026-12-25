import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { target, upstreams } from './routes.js';
import { limits } from './limits.js';

const web = fileURLToPath(new URL('../frontend/dist/', import.meta.url));
const webhook = '/api/checkout/webhooks/razorpay';

export function gateway(env = process.env) {
  const services = upstreams(env);
  const origin = new URL(env.PUBLIC_ORIGIN || 'http://127.0.0.1:' + (env.PORT || 8080)).origin;
  const allowed = new Set([origin]);
  if (origin.startsWith('http://127.0.0.1:')) allowed.add(origin.replace('127.0.0.1', 'localhost'));
  const timeout = Number(env.UPSTREAM_TIMEOUT_MS || 25000);
  const budget = limits(env.REDIS_URL, Number(env.LOGIN_LIMIT || 20), Number(env.API_LIMIT || 600));
  const app = express();
  app.disable('x-powered-by');
  app.locals.close = budget.close;
  app.use((req, res, next) => {
    req.trace = randomUUID();
    res.set({
      'X-Request-ID': req.trace,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    if (!req.path.startsWith('/pay/')) {
      res.set(
        'Content-Security-Policy',
        "default-src 'self'; connect-src 'self' https://api.cloudinary.com; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      );
    }
    next();
  });
  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'gateway' }));
  app.get('/ready', async (req, res) => {
    const health = await Promise.all(
      Object.entries(services).map(async ([name, url]) => {
        try {
          const result = await fetch(url + '/ready', {
            signal: AbortSignal.timeout(1800),
            redirect: 'error',
          });
          if (result.ok && (await result.json()).status === 'ready') return [name, 'ready'];
        } catch {}
        return [name, 'unavailable'];
      }),
    );
    const ready = health.every(([, status]) => status === 'ready');
    res
      .status(ready ? 200 : 503)
      .json({
        status: ready ? 'ready' : 'degraded',
        services: Object.fromEntries(health),
        limiter: budget.mode(),
      });
  });

  app.use(async (req, res, next) => {
    const path = req.path.replace(/\/$/, '');
    if (!/^\/(api|pay|internal)(\/|$)/.test(path)) return next();
    const name = target(req.method, path);
    if (!name || !req.url.startsWith('/')) return res.status(404).json({ error: 'Unknown gateway route.' });
    const start = performance.now();
    res.on('finish', () => {
      if (env.ACCESS_LOG !== 'off')
        console.log(
          JSON.stringify({
            id: req.trace,
            service: name,
            method: req.method,
            status: res.statusCode,
            ms: Math.round(performance.now() - start),
          }),
        );
    });
    if (
      req.method !== 'GET' &&
      path !== webhook &&
      ((req.headers.origin && !allowed.has(req.headers.origin)) || req.get('sec-fetch-site') === 'cross-site')
    ) {
      return res.status(403).json({ error: 'Use the storefront origin for browser writes.' });
    }
    const rate = await budget.check(req.socket.remoteAddress, /^\/api\/user\/(login|register)$/.test(path));
    res.set({ 'RateLimit-Limit': String(rate.limit), 'RateLimit-Remaining': String(rate.remaining) });
    if (rate.blocked)
      return res
        .status(429)
        .set('Retry-After', String(rate.reset))
        .json({ error: 'Too many requests. Retry shortly.' });
    req.destination = { name, path };
    next();
  });

  // Preserve signed webhook bytes, never decode and re-serialize request JSON.
  const readBytes = express.raw({ type: () => true, limit: '256kb', inflate: false });
  app.use((req, res, next) => (req.destination ? readBytes(req, res, next) : next()));
  app.use(async (req, res, next) => {
    if (!req.destination) return next();
    const { name, path } = req.destination;
    const headers = { 'x-request-id': req.trace };
    for (const field of ['content-type', 'cookie', 'idempotency-key', 'x-razorpay-signature']) {
      if (req.headers[field]) headers[field] = req.headers[field];
    }
    const signal = AbortSignal.timeout(timeout);
    try {
      const upstream = await fetch(services[name] + path + req.url.slice(req.path.length), {
        method: req.method,
        headers,
        signal,
        redirect: 'error',
        body: req.method === 'GET' ? undefined : req.body,
      });
      let bytes = Buffer.from(await upstream.arrayBuffer());
      if (upstream.ok && path.endsWith('/payment')) {
        const data = JSON.parse(bytes);
        const paymentPath = new URL(data.paymentUrl).pathname;
        if (!target('GET', paymentPath) || !paymentPath.startsWith('/pay/'))
          throw Error('Invalid payment path');
        data.paymentUrl = origin + paymentPath;
        bytes = Buffer.from(JSON.stringify(data));
      }
      for (const field of ['content-type', 'location', 'x-cache']) {
        const value = upstream.headers.get(field);
        if (value) res.set(field, value);
      }
      if (name === 'user')
        for (const cookie of upstream.headers.getSetCookie()) res.append('Set-Cookie', cookie);
      res.status(upstream.status).set('Cache-Control', 'no-store').end(bytes);
    } catch {
      res
        .status(signal.aborted ? 504 : 502)
        .json({
          error: signal.aborted ? 'Service timed out.' : 'Service unavailable.',
          requestId: req.trace,
        });
    }
  });
  app.use(express.static(web, { dotfiles: 'ignore', index: 'index.html' }));
  app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = [400, 413, 415].includes(error.status) ? error.status : 500;
    res
      .status(status)
      .json({
        error: status === 413 ? 'Request body too large.' : 'Gateway request failed.',
        requestId: req.trace,
      });
  });
  return app;
}
