import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';
import { prisma } from '../db/prisma.js';

// Integration test: requires the local database and applied migrations.
test('registration validation, hashing, privacy and concurrent duplicates', async () => {
  const email = `registration-${randomUUID()}@example.test`;
  const raceEmail = `registration-${randomUUID()}@example.test`;
  const server = spawn(process.execPath, ['--env-file=.env', 'server.js'], {
    env: { ...process.env, PORT: '5058' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const url = 'http://127.0.0.1:5058/api/user/register';
  const data = { firstName: '  Test ', lastName: ' Learner ', email, password: 'Learning-pass-123' };
  const post = body => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timed out')), 5000);
      server.stdout.once('data', () => { clearTimeout(timer); resolve(); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
    });
    const response = await post({ ...data, email: ` ${email.toUpperCase()} `, role: 'ADMIN' });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('set-cookie'), null);
    const payload = await response.json();
    assert.equal(payload.user.email, email);
    assert.equal(payload.user.firstName, 'Test');
    assert.equal(payload.user.lastName, 'Learner');
    assert.equal(payload.user.role, 'CUSTOMER');
    assert.deepEqual(Object.keys(payload.user).sort(), ['createdAt', 'email', 'firstName', 'id', 'lastName', 'role']);

    const saved = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.notEqual(saved.passwordHash, data.password);
    assert.equal(await bcrypt.compare(data.password, saved.passwordHash), true);
    assert.equal(await bcrypt.compare('wrong-password', saved.passwordHash), false);
    assert.equal(bcrypt.getRounds(saved.passwordHash), 12);
    assert.equal((await post(data)).status, 409);

    for (const invalid of [
      {}, [], null, { ...data, firstName: 123 }, { ...data, lastName: ' ' },
      { ...data, email: 'bad-email' }, { ...data, password: 'short' },
      { ...data, password: 'a'.repeat(73) }, { ...data, password: '🙂'.repeat(19) },
    ]) assert.equal((await post(invalid)).status, 400);

    const malformed = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'Request body must contain valid JSON.' });
    assert.equal((await post({ ...data, firstName: 'x'.repeat(17000) })).status, 413);

    const simultaneous = await Promise.all([post({ ...data, email: raceEmail }), post({ ...data, email: raceEmail })]);
    assert.deepEqual(simultaneous.map(r => r.status).sort(), [201, 409]);
    assert.equal(await prisma.user.count({ where: { email: raceEmail } }), 1);
    assert.equal((await fetch('http://127.0.0.1:5058/health')).status, 200);
    assert.equal((await fetch('http://127.0.0.1:5058/ready')).status, 200);
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill('SIGTERM');
      await exited;
    }
    try {
      // Delete only uniquely named records created by this test run.
      await prisma.user.deleteMany({ where: { email: { in: [email, raceEmail] } } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
