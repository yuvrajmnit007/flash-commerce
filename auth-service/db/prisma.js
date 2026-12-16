import { PrismaClient } from '@prisma/client';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Run npm run db:start first.');
}

// Bound the pool and connection wait for this small local service.
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set('connection_limit', '5');
url.searchParams.set('connect_timeout', '3');
url.searchParams.set('pool_timeout', '3');

// Reuse one client per process; do not create a client for every request.
export const prisma = new PrismaClient({
  datasources: { db: { url: url.toString() } },
});
