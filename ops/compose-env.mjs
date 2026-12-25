import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const keys = [
  'POSTGRES_PASSWORD',
  'AUTH_DB',
  'PRODUCT_DB',
  'CART_DB',
  'INVENTORY_DB',
  'CHECKOUT_DB',
  'JWT_SECRET',
  'ORDER_HOLD_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
];
const values = keys.map((k) => k + '=' + randomBytes(32).toString('hex'));
const integrations = [
  'RAZORPAY_KEY_ID=',
  'RAZORPAY_KEY_SECRET=',
  'CLOUDINARY_CLOUD_NAME=',
  'CLOUDINARY_API_KEY=',
  'CLOUDINARY_API_SECRET=',
];
writeFileSync('.env', [...values, ...integrations, ''].join('\n'), {
  flag: 'wx',
  mode: 0o600,
});
console.log('Generated private Compose .env. Keep this file with your local volume.');
