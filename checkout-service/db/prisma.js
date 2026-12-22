import { PrismaClient } from '@prisma/client';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required. Run npm run db:setup.');
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set('connection_limit', '5');
url.searchParams.set('connect_timeout', '3');
url.searchParams.set('pool_timeout', '3');
export const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
