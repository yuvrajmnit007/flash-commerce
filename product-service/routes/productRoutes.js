import { Router } from 'express';
import { createProduct, listProducts, getProduct } from '../controllers/productController.js';
import { requireAdmin } from '../middleware/requireAdmin.js';

const router = Router();
router.get('/', listProducts);
router.get('/:id', getProduct);
router.post('/', requireAdmin, createProduct);
export default router;
