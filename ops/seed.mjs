import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const items = [
  ['Running Shoes', '1999.00'],
  ['Canvas Backpack', '849.00'],
  ['Desk Lamp', '699.00'],
  ['Sunglasses', '499.50'],
  ['Everyday Hoodie', '1299.00'],
  ['Premium Notebook', '149.50'],
  ['Coffee Mug', '279.00'],
  ['Steel Bottle', '399.50'],
  ['Compact Keyboard', '1499.00'],
  ['Football', '649.00'],
  ['Wireless Headphones', '1799.00'],
  ['Cotton T-shirt', '599.00'],
].map(([title, price], i) => ({
  id: 'f1a50000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
  title,
  price,
}));

// Explicit, local development data only. Stable keys preserve existing stock and edits.
const service = process.argv[2];
if (service && !['product', 'inventory'].includes(service)) throw Error('Unknown seed target');
for (const name of service ? [service] : ['product', 'inventory']) {
  const base = new URL(service ? './' : '../' + name + '-service/', import.meta.url);
  const url = service
    ? process.env.DATABASE_URL
    : parseEnv(readFileSync(new URL('.env', base), 'utf8')).DATABASE_URL;
  const target = new URL(url);
  const expected = service
    ? 'db/' + name
    : '127.0.0.1:55432/flash_commerce_' + (name === 'product' ? 'products' : name);
  if (target.host + target.pathname !== expected)
    throw Error('Only the local project databases are supported');
  const { PrismaClient } = await import(new URL('node_modules/@prisma/client/default.js', base));
  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    const data = name === 'product' ? items : items.map(({ id }) => ({ productId: id, availableQty: 25 }));
    const { count } = await db[name].createMany({ data, skipDuplicates: true });
    console.log(name, count, 'demo rows added');
  } finally {
    await db.$disconnect();
  }
}
