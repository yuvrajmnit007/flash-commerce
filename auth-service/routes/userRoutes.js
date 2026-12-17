import { Router } from 'express';
import { registerUser, loginUser, getMe, logoutUser } from '../controllers/userController.js';
import { requireAuth } from '../middleware/requireAuth.js';

const router = Router();
router.post('/register', registerUser);
router.post('/login', loginUser);
router.get('/me', requireAuth, getMe);
router.post('/logout', logoutUser);

export default router;
