import express from 'express';
import { prisma } from './db/prisma.js';
import { startRecovery } from './workers/recoverOrders.js';
import { startRefundRecovery } from './workers/recoverRefunds.js';
import { startPaymentRecovery } from './workers/recoverPayments.js';
import checkoutRoutes from './routes/checkoutRoutes.js';

import { paymentPage, verify, webhook } from './controllers/paymentController.js';
import { HttpError } from './services/snapshot.js';

const app = express();
const port = Number(process.env.PORT ?? 5004);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
// Webhook HMAC covers the original bytes, before JSON parsing.
app.post('/api/checkout/webhooks/razorpay', express.raw({ type: 'application/json', limit: '256kb', inflate: false }), webhook);
app.use(express.json({ limit: '16kb' }));
app.get('/pay/:session', paymentPage);
app.post('/pay/:session/verify', verify);
app.use('/api/checkout', checkoutRoutes);
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/ready', async (req, res) => {
  try {
    await prisma.order.findFirst({ select: { id: true, holdExpiresAt: true } });
    await prisma.orderItem.findFirst({ select: { orderId: true } });
    await prisma.outboxEvent.findFirst({ select: { id: true, publishedAt: true } });
    await prisma.payment.findFirst({ select: { id: true, gatewayRefundId: true, refundRequestedBy: true, refundAmountPaise: true, refundKey: true } });
    res.json({ status: 'ready', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'not_ready', database: 'unavailable' });
  }
});
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body must contain valid JSON.' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body exceeds the size limit.' });
  console.error('Checkout request failed:', error.code || error.name || 'UnknownError');
  res.status(500).json({ error: 'Internal server error.' });
});
const server = app.listen(port, process.env.BIND_HOST || '127.0.0.1', () => {
  console.log(`Checkout service running at http://127.0.0.1:${port}`);
  server.once('close', startRecovery());
  server.once('close', startRefundRecovery());
  if (process.env.PAYMENT_RECOVERY !== 'off' && /^rzp_test_/.test(process.env.RAZORPAY_KEY_ID || '')) {
    server.once('close', startPaymentRecovery());
  }
});
server.on('error', error => { console.error('Checkout service failed to start:', error.message); process.exit(1); });
