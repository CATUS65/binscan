// eBay Browse API: market price of NEW, FIXED-PRICE ("Buy It Now") listings for a GTIN (UPC/EAN/ISBN).
// Needs a server: api.ebay.com sends no CORS headers (verified Dec-2026) and the Client Secret must stay private.
//
// 1) Application token (client credentials grant):
//    POST {base}/identity/v1/oauth2/token   Authorization: Basic base64(clientId:clientSecret)
//    body: grant_type=client_credentials&scope=https://api.ebay.com/oauth/api_scope  -> { access_token, expires_in }
//    Bad credentials -> 401 {"error":"invalid_client"} (verified).
// 2) GET {base}/buy/browse/v1/item_summary/search?gtin=CODE&filter=buyingOptions:{FIXED_PRICE},conditionIds:{1000},priceCurrency:USD&limit=50
//    headers: Authorization: Bearer <token>, X-EBAY-C-MARKETPLACE-ID: EBAY_US
//    -> { total, itemSummaries:[{ title, price:{value,currency}, image:{imageUrl}, condition, itemWebUrl, shippingOptions }] }
import { RateLimitError, AuthError, NetworkError, notFound, safeFetch } from './common.js';

export const id = 'ebay';
const SCOPE = 'https://api.ebay.com/oauth/api_scope';
const tokens = new Map(); // clientId -> { token, exp }

const b64 = s => (typeof btoa === 'function' ? btoa(s) : Buffer.from(s).toString('base64'));

export async function getToken({ clientId, clientSecret, base = 'https://api.ebay.com', fetch: f, force = false }) {
  const c = tokens.get(clientId);
  if (!force && c && c.exp > Date.now() + 60000) return c.token;
  const res = await safeFetch(f, `${base}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + b64(`${clientId}:${clientSecret}`) },
    body: `grant_type=client_credentials&scope=${encodeURIComponent(SCOPE)}`
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 401 || res.status === 400) throw new AuthError(`eBay: Client ID o Client Secret inválidos (${(data && data.error) || res.status})`);
  if (res.status === 429) throw new RateLimitError('eBay: demasiados pedidos de token', 60000);
  if (!res.ok || !data || !data.access_token) throw new NetworkError(`eBay token HTTP ${res.status}`);
  tokens.set(clientId, { token: data.access_token, exp: Date.now() + (Number(data.expires_in) || 7200) * 1000 });
  return data.access_token;
}

export function median(nums) {
  const a = nums.filter(n => isFinite(n) && n > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return Math.round((a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) * 100) / 100;
}

export function searchUrl(code, { newOnly = true } = {}) {
  // Public eBay search page for the same thing (Buy It Now, New), to open from the app
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(code)}&LH_BIN=1${newOnly ? '&LH_ItemCondition=1000' : ''}`;
}

async function search(code, filter, o) {
  const { base = 'https://api.ebay.com', fetch: f, marketplace = 'EBAY_US' } = o;
  const url = `${base}/buy/browse/v1/item_summary/search?gtin=${encodeURIComponent(code)}&filter=${encodeURIComponent(filter)}&limit=50`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getToken({ ...o, fetch: f, force: attempt > 0 });
    const res = await safeFetch(f, url, { headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace, Accept: 'application/json' } });
    if (res.status === 401 && attempt === 0) continue; // expired token -> refresh once
    let data = null;
    try { data = await res.json(); } catch {}
    if (res.status === 429) throw new RateLimitError('eBay: límite diario de consultas alcanzado', Number(res.headers.get('Retry-After')) * 1000 || 600000);
    if (res.status === 401 || res.status === 403) throw new AuthError(`eBay: acceso denegado (HTTP ${res.status}). Revisá que las claves sean de Production`);
    if (res.status === 400 || res.status === 404) return { total: 0, itemSummaries: [] };
    if (!res.ok || !data) throw new NetworkError(`eBay HTTP ${res.status}`);
    return data;
  }
}

export async function lookup(code, { clientId = '', clientSecret = '', base, marketplace, fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  if (!clientId || !clientSecret) throw new AuthError('eBay: faltan las claves (Client ID y Client Secret)');
  const o = { clientId, clientSecret, base, marketplace, fetch: f };
  const data = await search(code, 'buyingOptions:{FIXED_PRICE},conditionIds:{1000},priceCurrency:USD', o);
  const items = (data.itemSummaries || []).filter(i => i.price && i.price.currency === 'USD');
  const prices = items.map(i => Number(i.price.value));
  const first = items[0];
  let other = null;
  if (!items.length) {
    // No new listings: look at any condition, only as a reference (not used as the price)
    const any = await search(code, 'buyingOptions:{FIXED_PRICE},priceCurrency:USD', o);
    const it2 = (any.itemSummaries || []).filter(i => i.price && i.price.currency === 'USD');
    if (!it2.length) return { ...notFound(id), url: searchUrl(code, { newOnly: false }) };
    other = { median: median(it2.map(i => Number(i.price.value))), count: it2.length };
    return {
      status: 'found', price: null, title: it2[0].title || '', brand: '', image: (it2[0].image && it2[0].image.imageUrl) || '',
      asin: '', url: searchUrl(code, { newOnly: false }), source: id,
      extra: { ebay: { median: null, count: 0, total: 0, min: null, max: null, otherMedian: other.median, otherCount: other.count } }
    };
  }
  return {
    status: 'found',
    price: median(prices),
    title: (first && first.title) || '',
    brand: '',
    image: (first && first.image && first.image.imageUrl) || '',
    asin: '',
    url: searchUrl(code),
    source: id,
    extra: { ebay: { median: median(prices), count: items.length, total: data.total ?? items.length, min: Math.min(...prices), max: Math.max(...prices) } }
  };
}

// 3) Image search (for products with only an Amazon X00/LPN sticker, which has no public price):
//    POST {base}/buy/browse/v1/item_summary/search_by_image?filter=...&limit=50   body: { "image": "<base64 JPEG>" }
//    Results come ranked by visual similarity: the price is the median of the closest matches.
export async function byImage(imageB64, { clientId = '', clientSecret = '', base = 'https://api.ebay.com', marketplace = 'EBAY_US', fetch: f = globalThis.fetch.bind(globalThis), top = 12 } = {}) {
  if (!clientId || !clientSecret) throw new AuthError('eBay: faltan las claves (Client ID y Client Secret)');
  const o = { clientId, clientSecret, base, fetch: f };
  async function run(filter) {
    const url = `${base}/buy/browse/v1/item_summary/search_by_image?filter=${encodeURIComponent(filter)}&limit=50`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getToken({ ...o, force: attempt > 0 });
      const res = await safeFetch(f, url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ image: imageB64 }) });
      if (res.status === 401 && attempt === 0) continue;
      let data = null; try { data = await res.json(); } catch {}
      if (res.status === 429) throw new RateLimitError('eBay: límite de búsquedas por foto', Number(res.headers.get('Retry-After')) * 1000 || 600000);
      if (res.status === 401 || res.status === 403) throw new AuthError(`eBay búsqueda por foto: acceso denegado (HTTP ${res.status}) ${data && data.errors && data.errors[0] ? data.errors[0].message : ''}`);
      if (!res.ok || !data) throw new NetworkError(`eBay foto HTTP ${res.status} ${data && data.errors && data.errors[0] ? data.errors[0].message : ''}`);
      return (data.itemSummaries || []).filter(i => i.price && i.price.currency === 'USD');
    }
    return [];
  }
  let items = await run('buyingOptions:{FIXED_PRICE},conditionIds:{1000},priceCurrency:USD');
  let condition = 'new';
  if (items.length < 3) { items = await run('buyingOptions:{FIXED_PRICE},priceCurrency:USD'); condition = 'any'; }
  if (!items.length) return { ...notFound(id), source: 'ebay-image' };
  const close = items.slice(0, top);
  const prices = close.map(i => Number(i.price.value));
  const first = close[0];
  return {
    status: 'found', price: median(prices), title: first.title || '', brand: '',
    image: (first.image && first.image.imageUrl) || '', asin: '', url: first.itemWebUrl || '', source: 'ebay-image',
    extra: { byImage: true, ebay: { median: median(prices), count: close.length, total: items.length, min: Math.min(...prices), max: Math.max(...prices), condition },
      matches: items.slice(0, 6).map(i => ({ title: i.title || '', price: Number(i.price.value), image: (i.image && i.image.imageUrl) || '', url: i.itemWebUrl || '' })) }
  };
}

// 4) Price by product NAME (chosen from a photo match, or read on an Amazon sticker): Best Match keyword
//    search of NEW fixed-price listings; the median of the 20 most relevant is the market price.
export const cleanQuery = q => String(q || '').replace(/\b(new|nuevo|brand new|free shipping|fast shipping|lot of \d+)\b/gi, ' ')
  .replace(/[^\p{L}\p{N}\s&'.-]/gu, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(w => /[\p{L}\p{N}]/u.test(w)).slice(0, 12).join(' ');
export async function byKeywords(q, { clientId = '', clientSecret = '', base = 'https://api.ebay.com', marketplace = 'EBAY_US', fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  if (!clientId || !clientSecret) throw new AuthError('eBay: faltan las claves (Client ID y Client Secret)');
  const query = cleanQuery(q);
  if (query.length < 3) return { ...notFound(id), source: 'ebay-name' };
  const o = { clientId, clientSecret, base, fetch: f };
  async function run(filter) {
    const url = `${base}/buy/browse/v1/item_summary/search?q=${encodeURIComponent(query)}&filter=${encodeURIComponent(filter)}&limit=50`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getToken({ ...o, force: attempt > 0 });
      const res = await safeFetch(f, url, { headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace, Accept: 'application/json' } });
      if (res.status === 401 && attempt === 0) continue;
      let data = null; try { data = await res.json(); } catch {}
      if (res.status === 429) throw new RateLimitError('eBay: límite diario de consultas alcanzado', Number(res.headers.get('Retry-After')) * 1000 || 600000);
      if (res.status === 401 || res.status === 403) throw new AuthError(`eBay: acceso denegado (HTTP ${res.status})`);
      if (res.status === 400 || res.status === 404) return [];
      if (!res.ok || !data) throw new NetworkError(`eBay HTTP ${res.status}`);
      return (data.itemSummaries || []).filter(i => i.price && i.price.currency === 'USD');
    }
    return [];
  }
  let items = await run('buyingOptions:{FIXED_PRICE},conditionIds:{1000},priceCurrency:USD'), condition = 'new';
  if (items.length < 3) { items = await run('buyingOptions:{FIXED_PRICE},priceCurrency:USD'); condition = 'any'; }
  if (!items.length) return { ...notFound(id), source: 'ebay-name', query };
  const close = items.slice(0, 20), prices = close.map(i => Number(i.price.value));
  return {
    status: 'found', price: median(prices), title: query, brand: '', image: (close[0].image && close[0].image.imageUrl) || '', asin: '',
    url: `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(query)}&LH_BIN=1${condition === 'new' ? '&LH_ItemCondition=1000' : ''}`, source: 'ebay-name',
    extra: { byName: true, query, ebay: { median: median(prices), count: close.length, total: items.length, min: Math.min(...prices), max: Math.max(...prices), condition } }
  };
}
