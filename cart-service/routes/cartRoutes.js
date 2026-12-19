import { Router } from 'express';
import { requireAuth } from '../middleware/requireAuth.js';
import { getCart, setItem, removeItem } from '../controllers/cartController.js';

const router = Router();
router.use(requireAuth);
router.get('/', getCart);
router.put('/items/:productId', setItem);
router.delete('/items/:productId', removeItem);
export default router;
