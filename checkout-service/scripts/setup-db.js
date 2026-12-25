import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import pg from 'pg';

// Local development bootstrap only. The running checkout service never reads auth's .env.
const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
const adminUrl = new URL(authEnv.DATABASE_URL);
if (adminUrl.hostname !== '127.0.0.1' || adminUrl.port !== '55432') {
  throw new Error('This helper only supports the isolated local PostgreSQL on 127.0.0.1:55432.');
}
const checkoutUrl = new URL(adminUrl);
checkoutUrl.pathname = '/flash_commerce_checkout';
const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) {
  const existing = parseEnv(readFileSync(envFile, 'utf8'));
  if (existing.DATABASE_URL !== checkoutUrl.toString()) {
    throw new Error('Existing checkout DATABASE_URL differs; review it manually. Nothing was overwritten.');
  }
}
adminUrl.pathname = '/postgres';
const client = new pg.Client({ connectionString: adminUrl.toString() });
await client.connect();
try {
  const found = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', ['flash_commerce_checkout']);
  if (found.rowCount === 0) await client.query('CREATE DATABASE flash_commerce_checkout');
  if (!existsSync(envFile)) {
    writeFileSync(envFile, `PORT=5004\nDATABASE_URL=${checkoutUrl}\nAUTH_SERVICE_URL=http://127.0.0.1:${authEnv.PORT || 5000}\nPRODUCT_SERVICE_URL=http://127.0.0.1:5001\nCART_SERVICE_URL=http://127.0.0.1:5002\n`, { mode: 0o600 });
  }
  console.log('Checkout database ready; local .env configured without printing credentials.');
} finally {
  await client.end();
}
