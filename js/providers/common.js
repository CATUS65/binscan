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
