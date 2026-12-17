import { appendFileSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const envFile = new URL('../.env', import.meta.url);
const contents = readFileSync(envFile, 'utf8');
if (/^\s*(?:export\s+)?JWT_SECRET\s*=/m.test(contents)) {
  console.log('Existing JWT_SECRET preserved.');
} else {
  appendFileSync(envFile, `\nJWT_SECRET=${randomBytes(48).toString('hex')}\n`);
  console.log('Generated a local JWT_SECRET in .env (value not printed).');
}
