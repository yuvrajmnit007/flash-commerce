import { appendFileSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';

const configs = ['../inventory-service/.env', '.env'].map(path => {
  const file = new URL(path, import.meta.url);
  const env = parseEnv(readFileSync(file, 'utf8'));
  const db = new URL(env.DATABASE_URL);
  if (db.hostname !== '127.0.0.1' || db.port !== '55432') throw new Error('Local learning DB only.');
  return { file, env };
});
const keys = configs.map(c => c.env.ORDER_HOLD_SECRET).filter(Boolean);
const key = keys[0] || randomBytes(32).toString('hex');
if (!/^[a-f0-9]{64}$/.test(key) || keys.some(k => k !== key)) {
  throw new Error('Existing hold secrets differ or are invalid. Check both local configs.');
}
for (const { file, env } of configs) {
  if (!env.ORDER_HOLD_SECRET) appendFileSync(file, '\nORDER_HOLD_SECRET=' + key + '\n');
}
const [inventory, checkout] = configs;
if (!checkout.env.INVENTORY_SERVICE_URL) {
  appendFileSync(checkout.file, '\nINVENTORY_SERVICE_URL=http://127.0.0.1:' + (inventory.env.PORT || '5003') + '\n');
}
console.log('Local checkout and inventory hold settings ready.');
