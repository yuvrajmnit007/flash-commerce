import { Router } from 'express';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { getInventory, setInventory } from '../controllers/inventoryController.js';

import { requireAuth } from '../middleware/requireAuth.js';
import { createReservation, getReservation, releaseReservation } from '../controllers/reservationController.js';

const router = Router();
router.post('/reservations', requireAuth, createReservation);
router.get('/reservations/:id', requireAuth, getReservation);
router.post('/reservations/:id/release', requireAuth, releaseReservation);
router.get('/:productId', getInventory);
router.put('/:productId', requireAdmin, setInventory);
export default router;
