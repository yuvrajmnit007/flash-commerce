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
