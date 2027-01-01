// BinScan on Cloudflare Workers (free plan): serves the app (./web as static assets) + the price API.
// Secrets (Cloudflare dashboard → Settings → Variables and Secrets): EBAY_CLIENT_ID, EBAY_CLIENT_SECRET.
// Optional vars: PROVIDER (market|mock), UPCITEMDB_KEY, APP_TOKEN, EBAY_MARKETPLACE, CACHE_DAYS, EBAY_API_BASE, UPCITEMDB_BASE (tests).
import { providers, RateLimitError, AuthError } from '../web/js/providers/index.js';
import { getToken, byImage, byKeywords, cleanQuery } from '../web/js/providers/ebay.js';
import { namesOnlyMode } from '../web/js/providers/market.js';
import { classify } from '../web/js/classify.js';

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
});

function opts(env) {
  return {
    clientId: (env.EBAY_CLIENT_ID || '').trim(), clientSecret: (env.EBAY_CLIENT_SECRET || '').trim(),
    base: env.EBAY_API_BASE || undefined, marketplace: env.EBAY_MARKETPLACE || 'EBAY_US',
    upcKey: env.UPCITEMDB_KEY || '', upcBase: env.UPCITEMDB_BASE || undefined, useUpcitemdb: env.USE_UPCITEMDB !== '0',
    fetch: (...a) => fetch(...a)
  };
}
const providerName = env => (env.PROVIDER || (env.EBAY_CLIENT_ID ? 'market' : 'mock')).toLowerCase();

function cors(req, env) {
  const origin = req.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
  if (!origin || !(allowed.includes('*') || allowed.includes(origin))) return {};
  return { 'access-control-allow-origin': allowed.includes('*') ? '*' : origin, 'access-control-allow-headers': 'X-App-Token, Content-Type',
    'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'Origin' };
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const h = cors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const prov = providerName(env);

    if (url.pathname === '/api/health') {
      const o = opts(env);
      const hasKey = prov === 'mock' || !!(o.clientId && o.clientSecret);
      let keyCheck = null;
      if (url.searchParams.get('check') && prov === 'market' && hasKey) {
        try { await getToken(o); keyCheck = 'ok'; } catch (e) { keyCheck = e.message; }
      }
      const namesOnly = prov === 'market' && namesOnlyMode(o);
      return json({ ok: true, provider: prov, hasKey, namesOnly, keyCheck, runtime: 'cloudflare-workers' }, 200, h);
    }

    if (url.pathname === '/api/lookup') {
      if (env.APP_TOKEN && req.headers.get('x-app-token') !== env.APP_TOKEN) return json({ error: 'Token de la app inválido' }, 401, h);
      const c = classify(url.searchParams.get('code') || '', url.searchParams.get('format') || '');
      if (c.kind !== 'product') return json({ error: 'Código no consultable (solo UPC/EAN/ISBN)', kind: c.kind }, 400, h);
      // Edge cache: one lookup per code per data center for CACHE_DAYS (found) / 3 days (not found)
      const mode = prov === 'market' && namesOnlyMode(opts(env)) ? 'names' : prov; // names-only answers never mix with priced ones
      const cacheKey = new Request(`https://binscan-cache.internal/${mode}/${c.code}`);
      const cache = caches.default;
      const hit = await cache.match(cacheKey);
      if (hit) { const body = await hit.json(); return json({ ...body, cached: true }, 200, h); }
      try {
        const result = await providers[prov].lookup(c.code, opts(env));
        const days = result.extra && result.extra.retryLater ? 1 / 24 : mode === 'names' ? 30 : result.status === 'found' ? Number(env.CACHE_DAYS || 14) : 3;
        ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(result), { headers: { 'cache-control': `max-age=${days * 86400}` } })));
        return json(result, 200, h);
      } catch (e) {
        if (e instanceof RateLimitError) return json({ error: e.message, retryAfterMs: e.retryAfterMs }, 429, h);
        if (e instanceof AuthError) return json({ error: `Servidor mal configurado: ${e.message}` }, 503, h);
        return json({ error: e.message }, 502, h);
      }
    }
    if (url.pathname === '/api/search') {
      if (env.APP_TOKEN && req.headers.get('x-app-token') !== env.APP_TOKEN) return json({ error: 'Token de la app inválido' }, 401, h);
      if (prov !== 'market') return json({ status: 'notfound', source: 'ebay-name' }, 200, h);
      const q = cleanQuery(url.searchParams.get('q') || '');
      if (q.length < 3) return json({ error: 'Nombre muy corto' }, 400, h);
      const cacheKey = new Request(`https://binscan-cache.internal/name/${encodeURIComponent(q.toLowerCase())}`);
      const hit = await caches.default.match(cacheKey);
      if (hit) return json({ ...(await hit.json()), cached: true }, 200, h);
      try {
        const result = await byKeywords(q, opts(env));
        ctx.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(result), { headers: { 'cache-control': `max-age=${7 * 86400}` } })));
        return json(result, 200, h);
      } catch (e) {
        if (e instanceof RateLimitError) return json({ error: e.message, retryAfterMs: e.retryAfterMs }, 429, h);
        if (e instanceof AuthError) return json({ error: e.message }, 503, h);
        return json({ error: e.message }, 502, h);
      }
    }
    if (url.pathname === '/api/image' && req.method === 'POST') {
      if (env.APP_TOKEN && req.headers.get('x-app-token') !== env.APP_TOKEN) return json({ error: 'Token de la app inválido' }, 401, h);
      if (prov !== 'market') return json({ status: 'notfound', source: 'ebay-image' }, 200, h);
      let body = null; try { body = await req.json(); } catch {}
      const img = body && typeof body.image === 'string' ? body.image.replace(/^data:image\/\w+;base64,/, '') : '';
      if (!img || img.length > 3_000_000) return json({ error: 'Foto inválida o muy grande' }, 400, h);
      try { return json(await byImage(img, opts(env)), 200, h); }
      catch (e) {
        if (e instanceof RateLimitError) return json({ error: e.message, retryAfterMs: e.retryAfterMs }, 429, h);
        if (e instanceof AuthError) return json({ error: e.message }, 503, h);
        return json({ error: e.message }, 502, h);
      }
    }
    // everything else: the app (static assets)
    return env.ASSETS.fetch(req);
  }
};
