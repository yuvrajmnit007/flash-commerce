import { appendFileSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';

const file = new URL('.env', import.meta.url);
const env = parseEnv(readFileSync(file, 'utf8'));
const db = new URL(env.DATABASE_URL);
if (db.hostname !== '127.0.0.1' || db.port !== '55432' || db.pathname !== '/flash_commerce_checkout') {
  throw new Error('Only use this helper in the local learning checkout database.');
}
const lines = [];
for (const name of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET']) {
  if (!(name in env)) lines.push(name + '=');
}
if (!env.RAZORPAY_WEBHOOK_SECRET) {
  lines.push('RAZORPAY_WEBHOOK_SECRET=' + randomBytes(32).toString('hex'));
}
if (lines.length) appendFileSync(file, '\n# Razorpay Test Mode\n' + lines.join('\n') + '\n');
console.log('Checkout .env ready. Fill the Test Mode API key pair locally. Existing keys preserved.');
