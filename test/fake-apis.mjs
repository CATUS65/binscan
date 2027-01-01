// Local stand-ins for api.ebay.com and api.upcitemdb.com, shaped like the real responses, for offline tests.
import http from 'node:http';

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

export function startFakeApis(port) {
  const stats = { token: 0, search: 0, upc: 0 };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, obj, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...extra }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/identity/v1/oauth2/token' && req.method === 'POST') {
      stats.token++;
      const auth = Buffer.from((req.headers.authorization || '').replace('Basic ', ''), 'base64').toString();
      if (auth !== 'test-client-id:test-client-secret') return send(401, { error: 'invalid_client', error_description: 'client authentication failed' });
      return send(200, { access_token: 'v^1.1#fake', expires_in: 7200, token_type: 'Application Access Token' });
    }
    if (u.pathname === '/buy/browse/v1/item_summary/search') {
      stats.search++;
      if (req.headers.authorization !== 'Bearer v^1.1#fake') return send(401, { errors: [{ errorId: 1001 }] });
      if (req.headers['x-ebay-c-marketplace-id'] !== 'EBAY_US') return send(400, { errors: [{ errorId: 12000 }] });
      if (u.searchParams.get('q')) {
        const q = u.searchParams.get('q');
        const items = Array.from({ length: 10 }, (_, i) => ({ itemId: `q${i}`, title: `${q} listing ${i}`, price: { value: (30 + i * 2).toFixed(2), currency: 'USD' }, image: { imageUrl: '' }, itemWebUrl: `https://www.ebay.com/itm/q${i}` }));
        stats.q = (stats.q || 0) + 1;
        return send(200, { total: 10, itemSummaries: items });
      }
      const gtin = u.searchParams.get('gtin'), filter = u.searchParams.get('filter') || '';
      const h = hash(gtin);
      const newOnly = filter.includes('conditionIds:{1000}');
      if (h % 7 === 0 || (newOnly && h % 5 === 0)) return send(200, { total: 0, limit: 50, offset: 0 }); // nothing (new)
      const n = 2 + (h % 12);
      const base = 8 + (h % 9000) / 100;
      const items = Array.from({ length: n }, (_, i) => ({
        itemId: `v1|${gtin}|${i}`, title: `eBay listing ${gtin} #${i}`,
        price: { value: (base * (0.75 + (i % 5) * 0.12)).toFixed(2), currency: 'USD' },
        image: { imageUrl: `https://i.ebayimg.com/images/g/${gtin}/s-l225.jpg` },
        condition: newOnly ? 'New' : 'Used', conditionId: newOnly ? '1000' : '3000', buyingOptions: ['FIXED_PRICE'],
        itemWebUrl: `https://www.ebay.com/itm/${gtin}${i}`
      }));
      return send(200, { total: n, limit: 50, offset: 0, itemSummaries: items });
    }
    if (u.pathname === '/buy/browse/v1/item_summary/search_by_image' && req.method === 'POST') {
      stats.image = (stats.image || 0) + 1;
      if (req.headers.authorization !== 'Bearer v^1.1#fake') return send(401, { errors: [{ errorId: 1001 }] });
      let body = ''; req.on('data', d => { body += d; });
      req.on('end', () => {
        let img = ''; try { img = JSON.parse(body).image || ''; } catch {}
        if (!img || !/^[A-Za-z0-9+/=]+$/.test(img.slice(0, 200))) return send(400, { errors: [{ errorId: 12500, message: 'bad image' }] });
        const items = Array.from({ length: 14 }, (_, i) => ({ itemId: `img${i}`, title: `Parecido por foto #${i}`, price: { value: (40 + i * 3).toFixed(2), currency: 'USD' }, image: { imageUrl: '' }, itemWebUrl: `https://www.ebay.com/itm/img${i}` }));
        send(200, { total: 14, itemSummaries: items });
      });
      return;
    }
    if (u.pathname === '/prod/trial/lookup') {
      stats.upc++;
      const code = u.searchParams.get('upc'), h = hash(code);
      if (h % 2) return send(200, { code: 'OK', total: 0, offset: 0, items: [] });
      return send(200, { code: 'OK', total: 1, offset: 0, items: [{ ean: code, title: `Producto UPCitemdb ${code}`, brand: 'Marca', images: [], offers: [] }] });
    }
    if (u.pathname.startsWith('/api/v2/product/')) { // Open Food/Beauty/Products Facts
      stats.off = (stats.off || 0) + 1;
      const code = u.pathname.split('/').pop().replace('.json', '');
      if (code.endsWith('5')) return send(200, { code, status: 1, product: { product_name: `Producto OFF ${code}`, brands: 'MarcaOFF', image_front_small_url: '' } });
      return send(404, { code, status: 0, status_verbose: 'product not found' });
    }
    if (u.pathname === '/limited/prod/trial/lookup') return send(429, { code: 'EXCEED_LIMIT' }, { 'Retry-After': '3600' });
    send(404, { error: 'not found' });
  });
  return new Promise(r => server.listen(port, () => r({ server, stats })));
}
