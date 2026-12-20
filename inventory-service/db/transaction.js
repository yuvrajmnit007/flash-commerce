import { setTimeout as delay } from 'node:timers/promises';
import { prisma } from './prisma.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Prisma 6: serialization/deadlock conflict P2034; unique-key race P2002.
// Retry the complete transaction, never only its final statement.
export async function transaction(work) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: 'Serializable', maxWait: 3000, timeout: 5000 });
    } catch (error) {
      if (!['P2034', 'P2002'].includes(error.code)) throw error;
      if (attempt === 3) throw new HttpError(503, 'Concurrent inventory change; retry with the same Idempotency-Key.');
      await delay(10 * (attempt + 1) + Math.floor(Math.random() * 20));
    }
  }
}
