import express from 'express';
import cookieParser from 'cookie-parser';
import { prisma } from './db/prisma.js';
import userRoutes from './routes/userRoutes.js';
/*ye ek library hai jo ki node.
js ke liye web application framework provide karta hai.
 Ye HTTP server banane aur handle karne ke liye use hota hai.*/

const app = express();
app.use(express.json({ limit: '16kb' }));
app.use(cookieParser());
app.use('/api/user', userRoutes);
const PORT = Number(process.env.PORT ?? 5000);

// A port must be an integer between 1 and 65535.
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

// This checks that the HTTP service responds, not database availability.
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Readiness requires both a working connection and the users migration.
app.get('/ready', async (req, res) => {
  try {
    await prisma.user.findFirst({ select: { id: true } });
    await prisma.session.findFirst({ select: { id: true } });
    res.status(200).json({ status: 'ready', database: 'connected' });
  } catch (error) {
    console.error('Database readiness check failed:', error.message);
    res.status(503).json({ status: 'not_ready', database: 'unavailable' });
  }
});

// Error middleware goes after routes and uses all four arguments.
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body must contain valid JSON.' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body exceeds the 16 KB limit.' });
  }
  // Avoid logging request bodies or Prisma error messages containing input data.
  console.error('Request failed:', error.code || error.name || 'UnknownError');
  return res.status(500).json({ error: 'Internal server error.' });
});

// Bind locally while we learn and develop on this machine.
const server = app.listen(PORT, process.env.BIND_HOST || '127.0.0.1', () => {
  console.log(`Auth service running at http://127.0.0.1:${PORT}`);
});

server.on('error', (error) => {
  console.error(`Auth service failed to start: ${error.message}`);
  process.exit(1);
});
