import jwt from 'jsonwebtoken';

const secret = process.env.JWT_SECRET;
if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
  throw new Error('JWT_SECRET must contain at least 32 bytes. Run npm run session:setup.');
}

export const SESSION_SECONDS = 60 * 60;
export const COOKIE_NAME = 'token';
export const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
};

const issuer = 'flash-commerce-auth';
const audience = 'flash-commerce';

export function createSessionToken(userId, sessionId) {
  return jwt.sign({}, secret, {
    algorithm: 'HS256', subject: userId, jwtid: sessionId, issuer, audience, expiresIn: SESSION_SECONDS,
  });
}

export function verifySessionToken(token) {
  const payload = jwt.verify(token, secret, { algorithms: ['HS256'], issuer, audience });
  // Do not pass malformed identifiers to the UUID database column.
  if (typeof payload !== 'object' || typeof payload.exp !== 'number' ||
      typeof payload.sub !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.sub)) {
    throw new jwt.JsonWebTokenError('Invalid session claims');
  }
  if (typeof payload.jti !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(payload.jti)) {
    throw new jwt.JsonWebTokenError('Session ID required');
  }
  return { id: payload.sub, sessionId: payload.jti };
}
