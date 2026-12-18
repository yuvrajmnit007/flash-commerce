// Always place requireAuth before this middleware.
export function requireRole(...allowedRoles) {
  if (allowedRoles.length === 0 || allowedRoles.some(role => !['CUSTOMER', 'ADMIN'].includes(role))) {
    throw new Error('requireRole needs at least one supported role.');
  }

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    // req.user comes from requireAuth's database lookup, not request input.
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'You do not have permission to access this resource.' });
    }
    return next();
  };
}
