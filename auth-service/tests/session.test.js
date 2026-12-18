import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import { prisma } from '../db/prisma.js';

test('login, verified identity, rejected tokens and logout cookie', async () => {
  const secret = randomBytes(48).toString('hex');
  const email = `session-${randomUUID()}@example.test`;
  const server = spawn(process.execPath, ['--env-file=.env', 'server.js'], {
    env: { ...process.env, PORT: '5059', JWT_SECRET: secret, NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = 'http://127.0.0.1:5059/api/user';
  const post = (path, body, cookie) => fetch(`${base}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const me = cookie => fetch(`${base}/me`, { headers: cookie ? { Cookie: cookie } : {} });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timed out')), 5000);
      server.stdout.once('data', () => { clearTimeout(timer); resolve(); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
    });
    const password = 'Session-password-123';
    assert.equal((await post('register', { firstName: 'Session', lastName: 'Test', email, password })).status, 201);
    assert.equal((await me()).status, 401);
    for (const invalid of [{}, { email, password: 123 }, { email, password: 'x'.repeat(73) }]) {
      assert.equal((await post('login', invalid)).status, 400);
    }
    const wrong = await post('login', { email, password: 'wrong-password' });
    const missing = await post('login', { email: `missing-${email}`, password });
    assert.equal(wrong.status, 401);
    assert.equal(missing.status, 401);
    assert.deepEqual(await wrong.json(), await missing.json());
    assert.equal(wrong.headers.get('set-cookie'), null);

    const login = await post('login', { email: ` ${email.toUpperCase()} `, password });
    assert.equal(login.status, 200);
    assert.equal(login.headers.get('cache-control'), 'no-store');
    const setCookie = login.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//i);
    assert.match(setCookie, /Max-Age=3600/i);
    const cookie = setCookie.split(';')[0];
    const payload = await login.json();
    assert.deepEqual(Object.keys(payload.user).sort(), ['createdAt', 'email', 'firstName', 'id', 'lastName', 'role']);
    const claims = jwt.verify(cookie.slice('token='.length), secret, { algorithms: ['HS256'], issuer: 'flash-commerce-auth', audience: 'flash-commerce' });
    assert.equal(claims.sub, payload.user.id);
    assert.equal(claims.exp - claims.iat, 3600);
    const profile = await me(cookie);
    assert.equal(profile.status, 200);
    assert.deepEqual((await profile.json()).user, payload.user);

    const adminCheck = (sessionCookie, headers = {}) => fetch(`${base}/admin-check`, {
      headers: { ...headers, ...(sessionCookie ? { Cookie: sessionCookie } : {}) },
    });
    assert.equal((await adminCheck()).status, 401);
    const denied = await adminCheck(cookie);
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: 'You do not have permission to access this resource.' });
    assert.equal((await adminCheck(cookie, { 'X-Role': 'ADMIN' })).status, 403);
    assert.equal((await fetch(`${base}/admin-check?role=ADMIN`, { headers: { Cookie: cookie } })).status, 403);

    // Only promote this randomly named test account; never alter real accounts.
    await prisma.user.update({ where: { email }, data: { role: 'ADMIN' } });
    const granted = await adminCheck(cookie);
    assert.equal(granted.status, 200);
    assert.deepEqual(await granted.json(), { message: 'Admin access granted.' });
    assert.equal((await (await me(cookie)).json()).user.role, 'ADMIN');

    // The same JWT must lose admin access immediately after database demotion.
    await prisma.user.update({ where: { email }, data: { role: 'CUSTOMER' } });
    assert.equal((await adminCheck(cookie)).status, 403);

    const options = { algorithm: 'HS256', subject: payload.user.id, issuer: 'flash-commerce-auth', audience: 'flash-commerce', expiresIn: '1h' };
    const invalidTokens = [
      'garbage',
      jwt.sign({}, 'different-secret', options),
      jwt.sign({}, secret, { ...options, expiresIn: -1 }),
      jwt.sign({}, secret, { ...options, audience: 'wrong-app' }),
      jwt.sign({}, secret, { ...options, algorithm: 'HS384' }),
      jwt.sign({}, secret, { ...options, subject: 'not-a-uuid' }),
      jwt.sign({}, secret, { ...options, subject: randomUUID() }),
    ];
    for (const token of invalidTokens) {
      assert.equal((await me(`token=${token}`)).status, 401);
      assert.equal((await adminCheck(`token=${token}`)).status, 401);
    }

    const logout = await post('logout', {}, cookie);
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie'), /^token=;/);
    assert.match(logout.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
    assert.equal((await me()).status, 401);
    assert.equal((await post('logout', {})).status, 200);
    // Document the stateless-JWT limitation: a copied token is not revoked.
    assert.equal((await me(cookie)).status, 200);
    await prisma.user.delete({ where: { email } });
    assert.equal((await me(cookie)).status, 401);

    const noSecret = spawnSync(process.execPath, ['--env-file=.env', 'server.js'], {
      env: { ...process.env, JWT_SECRET: '' }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(noSecret.status, 1);
    assert.match(noSecret.stderr, /JWT_SECRET must contain at least 32 bytes/);
    const production = spawnSync(process.execPath, ['--input-type=module', '-e',
      "const {cookieOptions}=await import('./config/session.js'); if(!cookieOptions.secure) process.exit(1);"], {
      env: { ...process.env, JWT_SECRET: secret, NODE_ENV: 'production' }, timeout: 5000,
    });
    assert.equal(production.status, 0);
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit'); server.kill('SIGTERM'); await exited;
    }
    try { await prisma.user.deleteMany({ where: { email } }); }
    finally { await prisma.$disconnect(); }
  }
});
