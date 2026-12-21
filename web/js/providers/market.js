// Composite provider: PRICE from a price source (eBay today; an Amazon API can be plugged in later)
// + NAME/IMAGE from UPCitemdb (free plan, throttled; if it is limited, eBay's title/photo are used instead).
import * as ebay from './ebay.js';
import * as upcitemdb from './upcitemdb.js';
import * as openfacts from './openfacts.js';
import { RateLimitError, NetworkError, notFound } from './common.js';

export const id = 'market';
export const priceSources = { ebay }; // add e.g. { amazon: require('./amazon.js') } later, same lookup() contract

const upcState = { pausedUntil: 0, last: 0 };
const UPC_GAP_MS = 10500; // free plan: 6 per minute

async function info(code, o) {
  const now = Date.now();
  if (now < upcState.pausedUntil || now - upcState.last < UPC_GAP_MS) return null;
  upcState.last = now;
  try { return await upcitemdb.lookup(code, { key: o.upcKey || '', base: o.upcBase, fetch: o.fetch }); }
  catch (e) {
    upcState.pausedUntil = now + (e instanceof RateLimitError ? e.retryAfterMs : 60000);
    return null;
  }
}

// Without eBay keys (e.g. while the eBay developer account is pending): real name/photo from UPCitemdb, no price.
export const namesOnlyMode = o => (o.priceSource || 'ebay') === 'ebay' && !(o.clientId && o.clientSecret) && o.useUpcitemdb !== false;
async function namesOnly(code, o) {
  // 1) UPCitemdb (best coverage, ~100/day per IP)  2) Open Food/Beauty/Products Facts (no daily quota)
  let m = null, limited = false;
  if (Date.now() < upcState.pausedUntil) limited = true;
  else {
    try { m = await upcitemdb.lookup(code, { key: o.upcKey || '', base: o.upcBase, fetch: o.fetch }); }
    catch (e) {
      if (e instanceof RateLimitError) { upcState.pausedUntil = Date.now() + e.retryAfterMs; limited = true; }
      else if (!(e instanceof NetworkError)) throw e;
    }
  }
  if (!m || m.status !== 'found') {
    try {
      const f = await openfacts.lookup(code, { bases: o.openfactsBases, fetch: o.fetch });
      if (f.status === 'found') m = f;
    } catch (e) { if (!(e instanceof RateLimitError || e instanceof NetworkError)) throw e; }
  }
  const url = `https://www.ebay.com/sch/i.html?_nkw=${code}&LH_BIN=1&LH_ItemCondition=1000`;
  // Not found anywhere while UPCitemdb was out of quota: answer now, but let it be asked again later
  if (!m || m.status !== 'found') return { ...notFound('names'), url, extra: { namesOnly: true, retryLater: limited } };
  return { ...m, price: null, url, source: m.source,
    extra: { namesOnly: true, low: m.extra && m.extra.low, high: m.extra && m.extra.high } };
}

export async function lookup(code, o = {}) {
  if (namesOnlyMode(o)) return namesOnly(code, o);
  const src = priceSources[o.priceSource || 'ebay'];
  const [price, meta] = await Promise.all([src.lookup(code, o), o.useUpcitemdb === false ? null : info(code, o)]);
  const m = meta && meta.status === 'found' ? meta : null;
  if (price.status !== 'found' && !m) return price;
  return {
    ...price,
    status: 'found',
    title: (m && m.title) || price.title || '',
    brand: (m && m.brand) || price.brand || '',
    image: (m && m.image) || price.image || '',
    source: m ? `${price.source}+upcitemdb` : price.source,
    extra: { ...(price.extra || {}), infoFrom: m ? 'upcitemdb' : price.source }
  };
}
