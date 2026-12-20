// Keepa lookup (Amazon price by UPC/EAN/ISBN-13).
// GET https://api.keepa.com/product?key=KEY&domain=1&code=CODE&stats=90   (sends Access-Control-Allow-Origin: *, so it
//   also works straight from the browser). domain 1 = amazon.com. One code can map to several ASINs.
// Prices are integers in cents; -1 = no data. Arrays are indexed by price type:
//   0 AMAZON, 1 NEW, 2 USED, 3 SALES (sales rank), 4 LISTPRICE, 10 NEW_FBA, 18 BUY_BOX_SHIPPING.
// stats=90 -> product.stats.current[] (now) and stats.avg[] (average over the last 90 days; newer responses
//   also carry avg30/avg90/avg180). Tokens: tokensLeft / refillIn (ms) / refillRate; 429 when out of tokens.
// Images: product.images[] {l, m} (current) or deprecated imagesCSV -> https://m.media-amazon.com/images/I/<name>
import { RateLimitError, AuthError, NetworkError, notFound, amazonUrl, safeFetch } from './common.js';

export const id = 'keepa';
const IMG = 'https://m.media-amazon.com/images/I/';
const NEW_ORDER = [[0, 'amazon'], [18, 'buybox'], [1, 'new'], [10, 'new_fba'], [4, 'list']];

function lastValue(series) {
  // csv series: [keepaTime, value, keepaTime, value, ...] (BUY_BOX_SHIPPING has triples: skip it)
  if (!Array.isArray(series) || series.length < 2) return -1;
  return series[series.length - 1];
}
const pos = v => (typeof v === 'number' && v > 0 ? v : -1);

// First positive value following the priority order, from one array of the stats object.
function fromArray(arr, order) {
  if (!Array.isArray(arr)) return null;
  for (const [i, kind] of order) if (pos(arr[i]) > 0) return { cents: arr[i], kind };
  return null;
}

export function pickPrice(p) {
  const st = p.stats || {};
  const csv = Array.isArray(p.csv) ? p.csv : [];
  const current = fromArray(st.current, NEW_ORDER)
    || (() => { for (const [i, kind] of NEW_ORDER) if (i !== 18 && pos(lastValue(csv[i])) > 0) return { cents: lastValue(csv[i]), kind }; return null; })()
    || (pos(st.buyBoxPrice) > 0 ? { cents: st.buyBoxPrice, kind: 'buybox' } : null);
  const avgArr = Array.isArray(st.avg90) ? st.avg90 : st.avg;
  const avg90 = fromArray(avgArr, NEW_ORDER);
  const usedNow = pos((st.current || [])[2]) > 0 ? st.current[2] : pos(lastValue(csv[2]));
  const usedAvg = pos((avgArr || [])[2]);
  const rankNow = pos((st.current || [])[3]) > 0 ? st.current[3] : pos(lastValue(csv[3]));
  const rankAvg = pos((avgArr || [])[3]);
  return { current, avg90, usedNow, usedAvg, rank: rankNow > 0 ? rankNow : rankAvg };
}

function imageOf(p) {
  if (Array.isArray(p.images) && p.images.length) {
    const name = p.images[0].l || p.images[0].m;
    if (name) return IMG + name;
  }
  if (p.imagesCSV) return IMG + String(p.imagesCSV).split(',')[0];
  return '';
}

const c2d = c => (c > 0 ? Math.round(c) / 100 : null);

export async function lookup(code, { key = '', domain = 1, fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  if (!key) throw new AuthError('Keepa: falta la API key');
  const url = `https://api.keepa.com/product?key=${encodeURIComponent(key)}&domain=${domain}&code=${encodeURIComponent(code)}&stats=90`;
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
  // Several ASINs can share a code: keep the one with the highest typical price.
  let best = null;
  for (const p of products) {
    const pr = pickPrice(p);
    const v = (pr.avg90 || pr.current || { cents: -1 }).cents;
    if (!best || v > best.v) best = { p, pr, v };
  }
  const { p, pr } = best;
  const current = pr.current ? c2d(pr.current.cents) : null;
  const avg90 = pr.avg90 ? c2d(pr.avg90.cents) : null;
  const cat = Array.isArray(p.categoryTree) && p.categoryTree.length ? p.categoryTree[0].name : '';
  return {
    status: 'found',
    price: avg90 ?? current,          // default shown price; the app re-picks it with effectivePrice()
    title: (p.title || '').replace(/<[^>]*>/g, ''),
    brand: p.brand || '',
    image: imageOf(p),
    asin: p.asin || '',
    url: amazonUrl(p.asin, code),
    source: id,
    extra: {
      current, avg90, priceKind: (pr.current || pr.avg90 || {}).kind || null,
      used: c2d(pr.usedNow), usedAvg90: c2d(pr.usedAvg),
      rank: pr.rank > 0 ? pr.rank : null, category: cat,
      monthlySold: typeof p.monthlySold === 'number' && p.monthlySold > 0 ? p.monthlySold : null,
      tokensLeft: data.tokensLeft ?? null, matches: products.length
    }
  };
}
