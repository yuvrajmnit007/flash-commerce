import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { invalidateLists, readCatalog } from '../cache/catalog.js';

const serialize = product => ({ ...product, price: product.price.toFixed(2) });

export async function createProduct(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'A JSON object is required.' });
  }
  const { title, description, price, imageUrl, currency } = body;
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
    return res.status(400).json({ error: 'Title must contain 1 to 200 characters.' });
  }
  if (description != null && (typeof description !== 'string' || description.length > 2000)) {
    return res.status(400).json({ error: 'Description must be a string of at most 2000 characters.' });
  }
  // Decimal strings avoid binary floating-point rounding at the API boundary.
  if (typeof price !== 'string' || !/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(price) || new Prisma.Decimal(price).lte(0)) {
    return res.status(400).json({ error: 'Price must be a positive decimal string with at most 10 integer digits and 2 decimal places.' });
  }
  if (currency !== undefined && currency !== 'INR') {
    return res.status(400).json({ error: 'Only INR is supported.' });
  }
  if (imageUrl != null) {
    try {
      if (typeof imageUrl !== 'string' || imageUrl.length > 2048) throw new Error();
      const url = new URL(imageUrl);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
    } catch {
      return res.status(400).json({ error: 'imageUrl must be an HTTPS URL without embedded credentials, at most 2048 characters.' });
    }
  }
  const product = await prisma.product.create({
    data: { title: title.trim(), description: description?.trim() || null, price: new Prisma.Decimal(price), currency: 'INR', imageUrl: imageUrl ?? null },
  });
  await invalidateLists();
  res.location(`/api/product/${product.id}`).status(201).json({ product: serialize(product) });
}

export async function listProducts(req, res) {
  const pageText = req.query.page ?? '1';
  const limitText = req.query.limit ?? '20';
  if (typeof pageText !== 'string' || typeof limitText !== 'string' ||
      !/^[1-9]\d{0,4}$/.test(pageText) || !/^[1-9]\d{0,2}$/.test(limitText) || Number(limitText) > 100) {
    return res.status(400).json({ error: 'page must be 1–99999 and limit must be 1–100.' });
  }
  const page = Number(pageText), limit = Number(limitText);
  const { status, body } = await readCatalog({ page, limit, fresh: req.query.fresh === '1' }, async () => {
    const [products, total] = await prisma.$transaction([
      prisma.product.findMany({ skip: (page - 1) * limit, take: limit, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
      prisma.product.count(),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { products: products.map(serialize), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  });
  res.set('X-Cache', status).json(body);
}

export async function getProduct(req, res) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) {
    return res.status(400).json({ error: 'Product ID must be a UUID.' });
  }
  const id = req.params.id.toLowerCase();
  const { status, body } = await readCatalog({ id, fresh: req.query.fresh === '1' }, async () => {
    const product = await prisma.product.findUnique({ where: { id } });
    return product ? { product: serialize(product) } : null;
  });
  res.set('X-Cache', status);
  if (!body) return res.status(404).json({ error: 'Product not found.' });
  res.json(body);
}
