// Open Food Facts family (free, open data, no key, no daily quota): food, cosmetics/toiletries, other products.
// GET {base}/api/v2/product/{code}.json?fields=...  ->  { status: 1, product: {...} }  |  { status: 0 } (not found)
import { RateLimitError, NetworkError, notFound, safeFetch } from './common.js';

export const id = 'openfacts';
export const BASES = ['https://world.openbeautyfacts.org', 'https://world.openfoodfacts.org', 'https://world.openproductsfacts.org'];
const FIELDS = 'product_name,product_name_en,product_name_es,brands,image_front_small_url,image_url';

export async function lookup(code, { bases = BASES, fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  const codes = /^\d{12}$/.test(code) ? [code, '0' + code] : [code];
  let netErr = null;
  for (const base of bases) {
    for (const c of codes) {
      let res;
      try { res = await safeFetch(f, `${base}/api/v2/product/${c}.json?fields=${FIELDS}`, { headers: { Accept: 'application/json', 'User-Agent': 'SuperValeBins/1.0' } }); }
      catch (e) { netErr = e; continue; }
      if (res.status === 429) throw new RateLimitError('Open Facts: límite de consultas', 60000);
      if (res.status === 404) continue;
      if (!res.ok) { netErr = new NetworkError(`Open Facts HTTP ${res.status}`); continue; }
      let j = null; try { j = await res.json(); } catch { continue; }
      const p = j && j.status === 1 && j.product;
      const title = p && (p.product_name_es || p.product_name || p.product_name_en || '').trim();
      if (!title) continue;
      const brand = (p.brands || '').split(',')[0].trim();
      return { status: 'found', price: null, title: brand && !title.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${title}` : title,
        brand, image: p.image_front_small_url || p.image_url || '', asin: '', url: '', source: id, extra: { from: base } };
    }
  }
  if (netErr) throw netErr;
  return notFound(id);
}
