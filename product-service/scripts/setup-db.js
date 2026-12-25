import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import pg from 'pg';

// Local development bootstrap only. The running product service never reads auth's .env.
const authEnv = parseEnv(readFileSync(new URL('../../auth-service/.env', import.meta.url), 'utf8'));
const adminUrl = new URL(authEnv.DATABASE_URL);
if (adminUrl.hostname !== '127.0.0.1' || adminUrl.port !== '55432') {
  throw new Error('This helper only supports the isolated local PostgreSQL on 127.0.0.1:55432.');
}
const productUrl = new URL(adminUrl);
productUrl.pathname = '/flash_commerce_products';
const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) {
  const existing = parseEnv(readFileSync(envFile, 'utf8'));
  if (existing.DATABASE_URL !== productUrl.toString()) {
    throw new Error('Existing product DATABASE_URL differs; review it manually. Nothing was overwritten.');
  }
}
adminUrl.pathname = '/postgres';
const client = new pg.Client({ connectionString: adminUrl.toString() });
await client.connect();
try {
  const found = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', ['flash_commerce_products']);
  if (found.rowCount === 0) await client.query('CREATE DATABASE flash_commerce_products');
  if (!existsSync(envFile)) {
    const settings = [
      'PORT=5001',
      `DATABASE_URL=${productUrl}`,
      `AUTH_SERVICE_URL=http://127.0.0.1:${authEnv.PORT || 5000}`,
      'CLOUDINARY_CLOUD_NAME=',
      'CLOUDINARY_API_KEY=',
      'CLOUDINARY_API_SECRET=',
    ];
    writeFileSync(envFile, settings.join('\n') + '\n', { mode: 0o600 });
  }
  console.log('Product database ready; local .env configured without printing credentials.');
} finally {
  await client.end();
}
