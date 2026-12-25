import { createHash, randomUUID } from 'node:crypto';

// Only sign server-selected Cloudinary options. Never sign a client-supplied public ID or transformation.
export function signProductImage(req, res) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const secret = process.env.CLOUDINARY_API_SECRET?.trim();
  res.set('Cache-Control', 'no-store');
  if (!/^[a-z][a-z0-9-]{1,127}$/i.test(cloudName || '') || !apiKey || !secret) {
    return res.status(503).json({
      error:
        'Photo uploads need Cloudinary settings in Product Service. You can still paste an HTTPS image URL.',
    });
  }

  const options = {
    allowed_formats: 'jpg,jpeg,png,webp',
    overwrite: 'false',
    public_id: 'flash-commerce/products/' + randomUUID(),
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  // Cloudinary's signed upload protocol excludes the binary, cloud name, API key and resource type.
  const payload = Object.keys(options)
    .sort()
    .map((key) => key + '=' + options[key])
    .join('&');
  const signature = createHash('sha256').update(payload).update(secret).digest('hex');
  return res.json({ cloudName, fields: { ...options, api_key: apiKey, signature } });
}
