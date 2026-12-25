import jwt from 'jsonwebtoken';
import { prisma } from '../db/prisma.js';
import { COOKIE_NAME, verifySessionToken } from '../config/session.js';

export async function requireAuth(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const token = req.cookies?.[COOKIE_NAME];
  if (typeof token !== 'string' || !token) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  try {
    const { id, sessionId } = verifySessionToken(token);
    const user = await prisma.user.findUnique({
      where: { id, sessions: { some: { id: sessionId, expiresAt: { gt: new Date() } } } },
      select: { id: true, firstName: true, lastName: true, email: true, role: true, createdAt: true },
    });
    if (!user) return res.status(401).json({ error: 'Invalid or expired session.' });
    req.user = user;
    return next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.NotBeforeError) {
      return res.status(401).json({ error: 'Invalid or expired session.' });
    }
    return next(error);
  }
}
