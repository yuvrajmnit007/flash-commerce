import { Router } from 'express';
import { createProduct, listProducts, getProduct, modifyProduct } from '../controllers/productController.js';
import { requireAdmin } from '../middleware/requireAdmin.js';

const router = Router();
router.get('/', listProducts);
router.get('/:id', getProduct);
router.post('/', requireAdmin, createProduct);
router.patch('/:id', requireAdmin, modifyProduct);
router.delete('/:id', requireAdmin, modifyProduct);
export default router;
