import { Router } from 'express';
import { createProduct, listProducts, getProduct, modifyProduct } from '../controllers/productController.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { signProductImage } from '../controllers/imageUpload.js';

const router = Router();
router.get('/', listProducts);
router.get('/:id', getProduct);
router.post('/', requireAdmin, createProduct);
router.post('/images/sign', requireAdmin, signProductImage);
router.patch('/:id', requireAdmin, modifyProduct);
router.delete('/:id', requireAdmin, modifyProduct);
export default router;
