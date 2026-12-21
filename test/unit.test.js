import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, upcEtoA, gtinCheckOk } from '../web/js/classify.js';
import * as keepa from '../web/js/providers/keepa.js';
import * as upc from '../web/js/providers/upcitemdb.js';
import * as mock from '../web/js/providers/mock.js';
import * as ebay from '../web/js/providers/ebay.js';
import * as market from '../web/js/providers/market.js';
import { startFakeApis } from './fake-apis.mjs';
import { RateLimitError, AuthError, effectivePrice, rankSpeed } from '../web/js/providers/common.js';

const fakeFetch = (status, body, headers = {}) => async (url, init) => {
  fakeFetch.last = { url, init };
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
};

test('classify: UPC/EAN/ISBN are product codes, normalized', () => {
  assert.equal(classify('0012993441012', 'EAN13').code, '012993441012');
  assert.equal(classify('9780306406157', 'EAN13').label, 'ISBN');
  assert.equal(classify('4006381333931', 'EAN13').kind, 'product');
  assert.equal(classify('4006381333932', 'EAN13').kind, 'other'); // bad check digit
});
test('classify: Amazon FNSKU / LPN are not queried', () => {
  assert.equal(classify('X001ABCDEF', 'Code128').kind, 'amazon');
  assert.equal(classify('LPNRR123456789', 'Code128').kind, 'amazon');
  assert.equal(classify('B07XJ8C8F5', 'Code128').kind, 'amazon');
});
test('UPC-E expansion', () => {
  assert.equal(upcEtoA('01234565'), '012345000065');
  assert.ok(gtinCheckOk('012345000065'));
});

test('keepa: picks Amazon price, image, asin; sends key/domain/code/stats', async () => {
  const body = { tokensLeft: 50, refillIn: 3000, refillRate: 5, products: [
    { asin: 'B000TEST01', title: 'Thing <b>Pro</b>', brand: 'Acme', images: [{ l: 'abc.jpg', m: 'abc_m.jpg' }],
      stats: { current: [2599, 2399, -1, 12000, 3999, -1, -1, -1, -1, -1, 2450, 3, 0, 0, 0, 0, 45, 100, 2599] } },
    { asin: 'B000TEST02', title: 'Cheap variant', stats: { current: [-1, 999] } }] };
  const r = await keepa.lookup('012993441012', { key: 'K', fetch: fakeFetch(200, body) });
  assert.match(fakeFetch.last.url, /^https:\/\/api\.keepa\.com\/product\?key=K&domain=1&code=012993441012&stats=90/);
  assert.equal(r.status, 'found');
  assert.equal(r.price, 25.99);
  assert.equal(r.asin, 'B000TEST01');
  assert.equal(r.title, 'Thing Pro');
  assert.equal(r.image, 'https://m.media-amazon.com/images/I/abc.jpg');
  assert.equal(r.url, 'https://www.amazon.com/dp/B000TEST01');
});
test('keepa: 90-day average, used price, sales rank, monthlySold', async () => {
  const body = { products: [{ asin: 'B0AVG00001', title: 'Avg', categoryTree: [{ catId: 1, name: 'Electronics' }], monthlySold: 300,
    stats: { current: [3999, 3500, 2100, 12345], avg: [2999, 2800, 1900, 15000] } }] };
  const r = await keepa.lookup('012993441012', { key: 'K', fetch: fakeFetch(200, body) });
  assert.equal(r.price, 29.99);
  assert.deepEqual([r.extra.current, r.extra.avg90, r.extra.used, r.extra.usedAvg90, r.extra.rank, r.extra.category, r.extra.monthlySold],
    [39.99, 29.99, 21, 19, 12345, 'Electronics', 300]);
  assert.equal(effectivePrice(r, 'current'), 39.99);
  assert.equal(effectivePrice(r, 'avg90'), 29.99);
  assert.equal(rankSpeed(12345).cls, 'fast');
});
test('keepa: falls back to csv history + imagesCSV; no products -> notfound', async () => {
  const r = await keepa.lookup('1', { key: 'K', fetch: fakeFetch(200, { products: [{ asin: 'B1', title: 't', imagesCSV: 'x.jpg,y.jpg', csv: [[1, 1000, 2, -1], [1, 1500, 2, 1700]] }] }) });
  assert.equal(r.price, 17);
  assert.equal(r.image, 'https://m.media-amazon.com/images/I/x.jpg');
  const n = await keepa.lookup('1', { key: 'K', fetch: fakeFetch(200, { products: [] }) });
  assert.equal(n.status, 'notfound');
});
test('keepa: 429 -> RateLimitError with refillIn; no key -> AuthError', async () => {
  await assert.rejects(keepa.lookup('1', { key: 'K', fetch: fakeFetch(429, { tokensLeft: -5, refillIn: 4000 }) }), e => e instanceof RateLimitError && e.retryAfterMs === 5000);
  await assert.rejects(keepa.lookup('1', { key: '' }), AuthError);
  // real response captured from api.keepa.com with a bad key
  await assert.rejects(keepa.lookup('1', { key: 'bad', fetch: fakeFetch(400, { error: { details: '[{"type":"key"}]', message: 'You used an invalid parameter', type: 'invalidParameter' }, tokensLeft: 0 }) }), AuthError);
});

test('upcitemdb: trial endpoint, median of current new offers', async () => {
  const body = { code: 'OK', total: 1, items: [{ title: 'Widget', brand: 'B', images: ['http://x/a.jpg', 'https://x/b.jpg'],
    offers: [{ merchant: 'Walmart', price: 30 }, { merchant: 'Target', price: 27.5 }, { merchant: 'eBay', price: 9, condition: 'Used' }, { merchant: 'X', price: 26 }], lowest_recorded_price: 20, highest_recorded_price: 40 }] };
  const r = await upc.lookup('012993441012', { fetch: fakeFetch(200, body) });
  assert.equal(fakeFetch.last.url, 'https://api.upcitemdb.com/prod/trial/lookup?upc=012993441012');
  assert.equal(r.price, 27.5);
  assert.equal(r.url, 'https://www.amazon.com/s?k=012993441012');
  assert.equal(r.image, 'https://x/b.jpg');
  await upc.lookup('1', { key: 'abc', fetch: fakeFetch(200, body) });
  assert.match(fakeFetch.last.url, /prod\/v1\/lookup/);
  assert.equal(fakeFetch.last.init.headers.user_key, 'abc');
});
test('upcitemdb: empty -> notfound, 429 -> RateLimitError', async () => {
  assert.equal((await upc.lookup('1', { fetch: fakeFetch(200, { code: 'OK', total: 0, items: [] }) })).status, 'notfound');
  await assert.rejects(upc.lookup('1', { fetch: fakeFetch(429, { code: 'EXCEED_LIMIT' }, { 'Retry-After': '30' }) }), e => e instanceof RateLimitError && e.retryAfterMs === 31000);
  assert.equal((await upc.lookup('1', { fetch: fakeFetch(404, { code: 'NOT_FOUND' }) })).status, 'notfound');
});
test('mock: deterministic', async () => {
  const a = await mock.lookup('012993441012', { delayMs: 0 }), b = await mock.lookup('012993441012', { delayMs: 0 });
  assert.deepEqual(a, b);
});

test('ebay: app token + gtin search, median of NEW fixed-price items, token cached', async () => {
  const { server, stats } = await startFakeApis(18901);
  try {
    const o = { clientId: 'test-client-id', clientSecret: 'test-client-secret', base: 'http://localhost:18901' };
    let code = null;
    for (let i = 0; i < 200 && !code; i++) { const c = String(100000000000 + i); const r = await ebay.lookup(c, o); if (r.price != null) code = { c, r }; }
    assert.ok(code, 'some code has a price');
    const { r } = code;
    assert.equal(r.source, 'ebay');
    assert.ok(r.extra.ebay.count >= 2 && r.extra.ebay.min <= r.price && r.price <= r.extra.ebay.max);
    assert.match(r.url, /ebay\.com\/sch\/.*LH_BIN=1&LH_ItemCondition=1000/);
    assert.equal(stats.token, 1, 'token requested once and reused');
    await assert.rejects(ebay.lookup('1', { ...o, clientId: 'x', clientSecret: 'y' }), AuthError);
    await assert.rejects(ebay.lookup('1', { base: o.base }), AuthError);
  } finally { server.close(); }
});
test('ebay: median', () => {
  assert.equal(ebay.median([10, 30, 20]), 20);
  assert.equal(ebay.median([10, 20, 30, 40]), 25);
  assert.equal(ebay.median([]), null);
});
test('market: eBay price + UPCitemdb title when available', async () => {
  const { server } = await startFakeApis(18902);
  try {
    const o = { clientId: 'test-client-id', clientSecret: 'test-client-secret', base: 'http://localhost:18902', upcBase: 'http://localhost:18902' };
    const r = await market.lookup('012993441012', o);
    assert.ok(['ebay', 'ebay+upcitemdb'].includes(r.source));
    if (r.source === 'ebay+upcitemdb') assert.match(r.title, /UPCitemdb/);
    assert.ok(r.extra.ebay);
  } finally { server.close(); }
});
test('market: without eBay keys -> real name/photo from UPCitemdb, no price', async () => {
  const { server } = await startFakeApis(18903);
  try {
    assert.equal(market.namesOnlyMode({}), true);
    assert.equal(market.namesOnlyMode({ clientId: 'a', clientSecret: 'b' }), false);
    const r = await market.lookup('012993441012', { upcBase: 'http://localhost:18903' });
    assert.equal(r.price, null);
    assert.equal(r.extra.namesOnly, true);
    if (r.status === 'found') assert.ok(r.title);
  } finally { server.close(); }
});
test('names: UPCitemdb out of quota -> Open Facts fallback; unknown -> retryLater', async () => {
  const { server } = await startFakeApis(18904);
  try {
    const B = 'http://localhost:18904';
    const o = { upcBase: B + '/limited', openfactsBases: [B] };
    const a = await market.lookup('012993441015', o);
    assert.equal(a.status, 'found'); assert.match(a.title, /MarcaOFF Producto OFF/); assert.equal(a.price, null); assert.equal(a.extra.namesOnly, true);
    const b = await market.lookup('012993441012', o);
    assert.equal(b.status, 'notfound'); assert.equal(b.extra.retryLater, true);
  } finally { server.close(); }
});
