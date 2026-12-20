// Shared by the browser app and the Node proxy (pure ESM, fetch only).
export class RateLimitError extends Error {
  constructor(msg, retryAfterMs = 60000) { super(msg); this.name = 'RateLimitError'; this.retryAfterMs = retryAfterMs; }
}
export class NetworkError extends Error {
  constructor(msg) { super(msg); this.name = 'NetworkError'; }
}
export class AuthError extends Error {
  constructor(msg) { super(msg); this.name = 'AuthError'; }
}

// Normalized result:
// { status: 'found'|'notfound', price: number|null (USD), title, brand, image, asin, url, source, extra }
export function notFound(source) {
  return { status: 'notfound', price: null, title: '', brand: '', image: '', asin: '', url: '', source };
}

export function amazonUrl(asin, code) {
  if (asin) return `https://www.amazon.com/dp/${encodeURIComponent(asin)}`;
  return `https://www.amazon.com/s?k=${encodeURIComponent(code)}`;
}

export async function safeFetch(fetchImpl, url, init) {
  try {
    return await fetchImpl(url, init);
  } catch (e) {
    throw new NetworkError(e && e.message ? e.message : 'network error');
  }
}

// Price the app compares with the minimum. mode: 'avg90' (default, steadier) | 'current'.
export function effectivePrice(result, mode = 'avg90') {
  if (!result) return null;
  const x = result.extra || {};
  if (mode === 'current' && x.current != null) return x.current;
  if (mode === 'avg90' && x.avg90 != null) return x.avg90;
  return result.price ?? null;
}

// Rough sales-speed label from the Amazon sales rank (top-level category).
export function rankSpeed(rank) {
  if (!rank) return null;
  if (rank <= 50000) return { label: 'se vende rápido', cls: 'fast' };
  if (rank <= 250000) return { label: 'ventas medias', cls: 'mid' };
  return { label: 'se vende lento', cls: 'slow' };
}
