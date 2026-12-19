import { Router } from 'express';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { getInventory, setInventory } from '../controllers/inventoryController.js';

const router = Router();
router.get('/:productId', getInventory);
router.put('/:productId', requireAdmin, setInventory);
export default router;
