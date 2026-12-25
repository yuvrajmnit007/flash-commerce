export const money = (n) =>
  Number(n).toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: Number(n) % 1 ? 2 : 0,
  });
export async function api(path, method = 'GET', body, key) {
  const res = await fetch('/api/' + path, {
    method,
    credentials: 'same-origin',
    signal: AbortSignal.timeout(30000),
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(key && { 'Idempotency-Key': key }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? {} : await res.json();
  if (!res.ok)
    throw Object.assign(Error(data.error || 'Request failed. Please retry.'), { status: res.status });
  return data;
}
export async function uploadProductPhoto(file) {
  const { cloudName, fields } = await api('product/images/sign', 'POST', {});
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  body.append('file', file);
  const endpoint = 'https://api.cloudinary.com/v1_1/' + encodeURIComponent(cloudName) + '/image/upload';
  const response = await fetch(endpoint, {
    method: 'POST',
    body,
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  }).catch(() => {
    throw Error('Could not reach Cloudinary. Check your connection and retry.');
  });
  if (!response.ok) {
    if (response.status === 401) throw Error('Cloudinary rejected the signature. Check the API keys.');
    if (response.status === 413) throw Error('Cloudinary rejected the size. Choose a smaller photo.');
    throw Error('Photo upload failed. Check the image and Cloudinary settings, then retry.');
  }
  const asset = await response.json();
  if (
    asset.public_id !== fields.public_id ||
    asset.resource_type !== 'image' ||
    !asset.secure_url?.startsWith('https://')
  )
    throw Error('Cloudinary did not return the expected product image.');
  return asset.secure_url;
}

export async function catalog() {
  const products = [];
  let page = 1;
  while (true) {
    const data = await api('product?limit=100&page=' + page);
    products.push(...data.products);
    if (page++ >= data.pagination.totalPages) break;
  }
  return products;
}
export async function stock(id) {
  try {
    return (await api('inventory/' + id)).inventory.availableQty;
  } catch (e) {
    if (e.status === 404) return 0;
    throw e;
  }
}
