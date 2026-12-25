import express from 'express';
import { prisma } from './db/prisma.js';
import orderHolds from './routes/orderHolds.js';
import inventoryRoutes from './routes/inventoryRoutes.js';

import { HttpError } from './db/transaction.js';
import { startExpiryWorker } from './workers/expiryWorker.js';
import { reservationTtlSeconds } from './config/reservations.js';

const app = express();
const port = Number(process.env.PORT ?? 5003);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
app.use(express.json({ limit: '16kb' }));
app.use('/internal/order-holds', orderHolds);
app.use('/api/inventory', inventoryRoutes);
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/ready', async (req, res) => {
  try {
    await prisma.inventory.findFirst({ select: { productId: true, reservedQty: true } });
    await prisma.reservation.findFirst({ select: { id: true } });
    await prisma.orderHold.findFirst({ select: { orderId: true } });
    res.json({ status: 'ready', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'not_ready', database: 'unavailable' });
  }
});
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body must contain valid JSON.' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body exceeds the 16 KB limit.' });
  console.error('Inventory request failed:', error.code || error.name || 'UnknownError');
  res.status(500).json({ error: 'Internal server error.' });
});
const server = app.listen(port, process.env.BIND_HOST || '127.0.0.1', () => {
  console.log(`Inventory service running at http://127.0.0.1:${port} (stock hold: ${reservationTtlSeconds}s)`);
  const stopWorker = startExpiryWorker();
  server.once('close', stopWorker);
});
server.on('error', error => { console.error('Inventory service failed to start:', error.message); process.exit(1); });
