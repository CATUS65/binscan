// UPCitemdb lookup (docs: https://www.upcitemdb.com/wp/docs/main/development/getting-started/ , /responses/ , /api-rate-limits/)
// FREE plan:  GET https://api.upcitemdb.com/prod/trial/lookup?upc=CODE  -> 100 lookups/day per IP, burst 6/min.
//             Its CORS header only allows www.upcitemdb.com, so from the app it must go through the BinScan server.
// Paid plans: GET https://api.upcitemdb.com/prod/v1/lookup?upc=CODE  with headers user_key: KEY, key_type: 3scale
// Response: { code:'OK', total, items:[{ ean, upc, title, brand, images:[], offers:[{merchant,price,condition,availability,link}],
//             lowest_recorded_price, highest_recorded_price }] }   (Amazon offers/ASIN are NOT included)
// Errors: 400 INVALID_UPC, 401 AUTH_ERR, 404 NOT_FOUND, 429 EXCEED_LIMIT (+ Retry-After seconds, X-RateLimit-*).
import { RateLimitError, AuthError, NetworkError, notFound, amazonUrl, safeFetch } from './common.js';

export const id = 'upcitemdb';

export async function lookup(code, { key = '', base: host = 'https://api.upcitemdb.com', fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  if (!key && typeof window !== 'undefined') {
    throw new AuthError('El plan gratis de UPCitemdb no se puede usar directo desde el navegador (lo bloquea UPCitemdb). Usá Keepa, una key paga de UPCitemdb, o el servidor BinScan');
  }
  const base = key ? `${host}/prod/v1/lookup` : `${host}/prod/trial/lookup`;
  const headers = { Accept: 'application/json' };
  if (key) { headers.user_key = key; headers.key_type = '3scale'; }
  const res = await safeFetch(f, `${base}?upc=${encodeURIComponent(code)}`, { headers });
  if (res.status === 429) {
    const ra = Number(res.headers.get('Retry-After'));
    const reset = Number(res.headers.get('X-RateLimit-Reset'));
    const wait = ra ? ra * 1000 + 1000 : reset ? Math.max(5000, reset * 1000 - Date.now()) : 60000;
    throw new RateLimitError('UPCitemdb: límite de consultas alcanzado', Math.min(wait, 3600000));
  }
  if (res.status === 401 || res.status === 403) throw new AuthError('UPCitemdb: key inválida');
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 404 || res.status === 400 || (data && (data.code === 'INVALID_UPC' || data.code === 'NOT_FOUND'))) return notFound(id);
  if (!res.ok) throw new NetworkError(`UPCitemdb HTTP ${res.status}`);
  const item = data && data.items && data.items[0];
  if (!item) return notFound(id);

  const offers = (item.offers || []).filter(o => typeof o.price === 'number' && o.price > 0 &&
    !/out of stock/i.test(o.availability || '') && !/used/i.test(o.condition || ''));
  // Typical current retail price = median of current new offers; else midpoint of recorded range.
  let price = null;
  if (offers.length) {
    const ps = offers.map(o => o.price).sort((a, b) => a - b);
    price = ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2;
  } else {
    const lo = Number(item.lowest_recorded_price) || 0, hi = Number(item.highest_recorded_price) || 0;
    price = lo && hi ? (lo + hi) / 2 : (hi || lo || null);
  }

  return {
    status: 'found',
    price: price != null && isFinite(price) ? Math.round(price * 100) / 100 : null,
    title: item.title || '',
    brand: item.brand || '',
    image: (item.images || []).find(u => /^https:/.test(u)) || (item.images || [])[0] || '',
    asin: item.asin || '',
    url: amazonUrl(item.asin, code),
    source: id,
    extra: { low: item.lowest_recorded_price ?? null, high: item.highest_recorded_price ?? null, offers: offers.length }
  };
}
