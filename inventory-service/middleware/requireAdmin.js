if (!process.env.AUTH_SERVICE_URL) throw new Error('AUTH_SERVICE_URL is required.');
const authUrl = new URL('/api/user/me', process.env.AUTH_SERVICE_URL);

export async function requireAdmin(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!req.headers.cookie) return res.status(401).json({ error: 'Authentication required.' });
  try {
    const response = await fetch(authUrl, {
      headers: { Cookie: req.headers.cookie },
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
    });
    if (response.status === 401) return res.status(401).json({ error: 'Invalid or expired session.' });
    if (!response.ok) return res.status(503).json({ error: 'Authentication service unavailable.' });
    const { user } = await response.json();
    if (!user || typeof user.id !== 'string' || !['ADMIN', 'CUSTOMER'].includes(user.role)) {
      return res.status(503).json({ error: 'Authentication service unavailable.' });
    }
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin permission required.' });
    req.user = user;
    return next();
  } catch {
    return res.status(503).json({ error: 'Authentication service unavailable.' });
  }
}
