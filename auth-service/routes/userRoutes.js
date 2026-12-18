import { Router } from 'express';
import { registerUser, loginUser, getMe, logoutUser } from '../controllers/userController.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';

const router = Router();
router.post('/register', registerUser);
router.post('/login', loginUser);
router.get('/me', requireAuth, getMe);
// Learning endpoint: checks access only; does not change data or grant a role.
router.get('/admin-check', requireAuth, requireRole('ADMIN'), (req, res) => {
  res.status(200).json({ message: 'Admin access granted.' });
});
router.post('/logout', logoutUser);

export default router;
