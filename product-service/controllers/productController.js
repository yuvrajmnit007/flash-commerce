import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { invalidateProduct, invalidateLists, readCatalog } from '../cache/catalog.js';

const serialize = ({ archived, ...product }) => ({ ...product, price: product.price.toFixed(2) });
const isId = value => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

function productData(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'A JSON object is required.' };
  }
  const { title, description, price, imageUrl, currency } = body;
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
    return { error: 'Title must contain 1 to 200 characters.' };
  }
  if (description != null && (typeof description !== 'string' || description.length > 2000)) {
    return { error: 'Description must be a string of at most 2000 characters.' };
  }
  // Decimal strings avoid binary floating-point rounding at the API boundary.
  if (typeof price !== 'string' || !/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(price) || new Prisma.Decimal(price).lte(0)) {
    return { error: 'Price must be a positive decimal string with at most 10 integer digits and 2 decimal places.' };
  }
  if (currency !== undefined && currency !== 'INR') {
    return { error: 'Only INR is supported.' };
  }
  if (imageUrl != null) {
    try {
      if (typeof imageUrl !== 'string' || imageUrl.length > 2048) throw new Error();
      const url = new URL(imageUrl);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
    } catch {
      return { error: 'imageUrl must be an HTTPS URL without embedded credentials, at most 2048 characters.' };
    }
  }
  return { data: { title: title.trim(), description: description?.trim() || null,
    price: new Prisma.Decimal(price), currency: 'INR', imageUrl: imageUrl ?? null } };
}

export async function createProduct(req, res) {
  const { error, data } = productData(req.body);
  if (error) return res.status(400).json({ error });
  const product = await prisma.product.create({ data });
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
      prisma.product.findMany({ where: { archived: false }, skip: (page - 1) * limit, take: limit, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
      prisma.product.count({ where: { archived: false } }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { products: products.map(serialize), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  });
  res.set('X-Cache', status).json(body);
}

export async function modifyProduct(req, res) {
  const id = req.params.id.toLowerCase();
  if (!isId(id)) return res.status(400).json({ error: 'Product ID must be a UUID.' });
  const current = await prisma.product.findUnique({ where: { id, archived: false } });
  if (!current) return res.status(404).json({ error: 'Product not found.' });
  let data = { archived: true };
  if (req.method === 'PATCH') {
    const fields = Object.keys(req.body || {});
    if (!fields.length || fields.some(k => !['title', 'description', 'price', 'imageUrl'].includes(k))) {
      return res.status(400).json({ error: 'Supply title, description, price or imageUrl.' });
    }
    const parsed = productData({ ...serialize(current), ...req.body });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    data = Object.fromEntries(fields.map(key => [key, parsed.data[key]]));
  }
  const [updated] = await prisma.product.updateManyAndReturn({ where: { id, archived: false }, data });
  if (!updated) return res.status(404).json({ error: 'Product not found.' });
  await invalidateProduct(id);
  if (updated.archived) return res.status(204).end();
  return res.json({ product: serialize(updated) });
}

export async function getProduct(req, res) {
  if (!isId(req.params.id)) {
    return res.status(400).json({ error: 'Product ID must be a UUID.' });
  }
  const id = req.params.id.toLowerCase();
  const { status, body } = await readCatalog({ id, fresh: req.query.fresh === '1' }, async () => {
    const product = await prisma.product.findUnique({ where: { id, archived: false } });
    return product ? { product: serialize(product) } : null;
  });
  res.set('X-Cache', status);
  if (!body) return res.status(404).json({ error: 'Product not found.' });
  res.json(body);
}
