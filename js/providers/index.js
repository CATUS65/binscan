import * as ebay from './ebay.js';
import * as market from './market.js';
import * as keepa from './keepa.js';        // Amazon price source, kept for later
import * as upcitemdb from './upcitemdb.js';
import * as mock from './mock.js';
import * as proxy from './proxy.js';
export { RateLimitError, NetworkError, AuthError, effectivePrice, rankSpeed } from './common.js';
export const providers = { market, ebay, keepa, upcitemdb, mock, proxy };
