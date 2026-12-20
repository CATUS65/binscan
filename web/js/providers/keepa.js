// Keepa lookup (Amazon price by UPC/EAN/ISBN-13).
// GET https://api.keepa.com/product?key=KEY&domain=1&code=CODE&stats=1   (sends Access-Control-Allow-Origin: *, so it
//   also works straight from the browser)
//   domain 1 = amazon.com. A `code` lookup may return several products (one code -> several ASINs).
// Prices are integers in cents; -1 = no offer. csv/stats.current indices: 0 AMAZON, 1 NEW, 2 USED, 4 LISTPRICE,
//   10 NEW_FBA, 18 BUY_BOX_SHIPPING. Response also carries tokensLeft / refillIn (ms) / refillRate.
// Images: product.images[] {l, m} (current) or deprecated imagesCSV -> https://m.media-amazon.com/images/I/<name>
import { RateLimitError, AuthError, NetworkError, notFound, amazonUrl, safeFetch } from './common.js';

export const id = 'keepa';
const IMG = 'https://m.media-amazon.com/images/I/';

function lastPrice(series) {
  // csv series: [keepaTime, price, keepaTime, price, ...] (BUY_BOX_SHIPPING has triples)
  if (!Array.isArray(series) || series.length < 2) return -1;
  return series[series.length - 1];
}

export function pickPrice(p) {
  const cur = (p.stats && Array.isArray(p.stats.current)) ? p.stats.current : [];
  const csv = Array.isArray(p.csv) ? p.csv : [];
  const get = i => (cur[i] != null && cur[i] > 0) ? cur[i] : (i !== 18 && lastPrice(csv[i]) > 0 ? lastPrice(csv[i]) : -1);
  // Amazon itself > Buy Box > new (3rd party) > new FBA > list price
  const order = [[0, 'amazon'], [18, 'buybox'], [1, 'new'], [10, 'new_fba'], [4, 'list']];
  for (const [i, kind] of order) {
    const v = get(i);
    if (v > 0) return { cents: v, kind };
  }
  if (p.stats && p.stats.buyBoxPrice > 0) return { cents: p.stats.buyBoxPrice, kind: 'buybox' };
  return null;
}

function imageOf(p) {
  if (Array.isArray(p.images) && p.images.length) {
    const im = p.images[0];
    const name = im.l || im.m;
    if (name) return IMG + name;
  }
  if (p.imagesCSV) return IMG + String(p.imagesCSV).split(',')[0];
  return '';
}

export async function lookup(code, { key = '', domain = 1, fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  if (!key) throw new AuthError('Keepa: falta la API key');
  const url = `https://api.keepa.com/product?key=${encodeURIComponent(key)}&domain=${domain}&code=${encodeURIComponent(code)}&stats=1`;
  const res = await safeFetch(f, url, { headers: { Accept: 'application/json' } });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 429 || (data && data.tokensLeft != null && data.tokensLeft < 0 && !data.products)) {
    const wait = data && data.refillIn ? Number(data.refillIn) + 1000 : 60000;
    throw new RateLimitError('Keepa: sin tokens, esperando recarga', wait);
  }
  if (res.status === 401 || res.status === 402 || res.status === 403) throw new AuthError(`Keepa: key inválida o plan vencido (HTTP ${res.status})`);
  if (!res.ok) {
    // Verified live: invalid key -> HTTP 400 {error:{type:'invalidParameter', details:'[{"type":"key"}]'}}
    const err = data && data.error;
    if (err && /"key"/.test(String(err.details || ''))) throw new AuthError('Keepa: API key inválida');
    if (res.status === 400 && err) return notFound(id);
    throw new NetworkError(`Keepa HTTP ${res.status}`);
  }
  const products = (data && data.products) || [];
  if (!products.length) return notFound(id);
  // Several ASINs can share a code: take the one with the highest current price.
  let best = null;
  for (const p of products) {
    const pr = pickPrice(p);
    if (!best || (pr && (!best.pr || pr.cents > best.pr.cents))) best = { p, pr };
  }
  const { p, pr } = best;
  return {
    status: 'found',
    price: pr ? pr.cents / 100 : null,
    title: (p.title || '').replace(/<[^>]*>/g, ''),
    brand: p.brand || '',
    image: imageOf(p),
    asin: p.asin || '',
    url: amazonUrl(p.asin, code),
    source: id,
    extra: { priceKind: pr ? pr.kind : null, tokensLeft: data.tokensLeft ?? null, matches: products.length }
  };
}
