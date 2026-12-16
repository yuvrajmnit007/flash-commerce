import express from 'express';
import { prisma } from './db/prisma.js';
/*ye ek library hai jo ki node.
js ke liye web application framework provide karta hai.
 Ye HTTP server banane aur handle karne ke liye use hota hai.*/

const app = express();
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
    res.status(200).json({ status: 'ready', database: 'connected' });
  } catch (error) {
    console.error('Database readiness check failed:', error.message);
    res.status(503).json({ status: 'not_ready', database: 'unavailable' });
  }
});

// Bind locally while we learn and develop on this machine.
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`Auth service running at http://127.0.0.1:${PORT}`);
});

server.on('error', (error) => {
  console.error(`Auth service failed to start: ${error.message}`);
  process.exit(1);
});
