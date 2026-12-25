import express from 'express';
import { prisma } from './db/prisma.js';
import productRoutes from './routes/productRoutes.js';
import { cacheStatus } from './cache/catalog.js';

const app = express();
const port = Number(process.env.PORT ?? 5001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
app.use(express.json({ limit: '16kb' }));
app.use('/api/product', productRoutes);
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/ready', async (req, res) => {
  try {
    await prisma.product.findFirst({ select: { id: true, archived: true } });
    res.json({ status: 'ready', database: 'connected', cache: cacheStatus() });
  } catch {
    res.status(503).json({ status: 'not_ready', database: 'unavailable' });
  }
});
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body must contain valid JSON.' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body exceeds the 16 KB limit.' });
  console.error('Product request failed:', error.code || error.name || 'UnknownError');
  res.status(500).json({ error: 'Internal server error.' });
});
const server = app.listen(port, process.env.BIND_HOST || '127.0.0.1', () => console.log(`Product service running at http://127.0.0.1:${port}`));
server.on('error', error => { console.error('Product service failed to start:', error.message); process.exit(1); });
