// Composite provider: PRICE from a price source (eBay today; an Amazon API can be plugged in later)
// + NAME/IMAGE from UPCitemdb (free plan, throttled; if it is limited, eBay's title/photo are used instead).
import * as ebay from './ebay.js';
import * as upcitemdb from './upcitemdb.js';
import { RateLimitError } from './common.js';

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

export async function lookup(code, o = {}) {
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
