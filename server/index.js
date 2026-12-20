// BinScan price proxy: keeps the API key server-side, caches results and rate-limits with a queue.
// Env: PROVIDER=mock|keepa|upcitemdb   KEEPA_KEY=...   UPCITEMDB_KEY=... (optional; empty = free trial)
//      APP_TOKEN=... (optional shared secret, sent by the app as X-App-Token)   ALLOWED_ORIGINS=* (comma list)
//      PORT=8080   CACHE_FILE=./data/cache.json   CACHE_DAYS=14
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { providers, RateLimitError, AuthError } from '../web/js/providers/index.js';
import { classify } from '../web/js/classify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const PROVIDER = (env.PROVIDER || (env.KEEPA_KEY ? 'keepa' : 'mock')).toLowerCase();
const PORT = Number(env.PORT || 8080);
const CACHE_FILE = env.CACHE_FILE || path.join(__dirname, '..', 'data', 'cache.json');
const CACHE_MS = Number(env.CACHE_DAYS || 14) * 86400000;
const NOTFOUND_MS = 3 * 86400000;
const SPACING = { mock: 0, keepa: Number(env.KEEPA_SPACING_MS || 250), upcitemdb: Number(env.UPCITEMDB_SPACING_MS || (env.UPCITEMDB_KEY ? 1100 : 10500)) };
const WAIT_MS = Number(env.REQUEST_WAIT_MS || 25000);
const ORIGINS = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);

if (!providers[PROVIDER] || PROVIDER === 'proxy') { console.error(`Unknown PROVIDER ${PROVIDER}`); process.exit(1); }
const providerOpts = () => PROVIDER === 'keepa' ? { key: env.KEEPA_KEY || '' } : PROVIDER === 'upcitemdb' ? { key: env.UPCITEMDB_KEY || '' } : {};

/* ---------- cache ---------- */
let cache = {};
try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { cache = {}; }
let saveTimer = null;
function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch (e) { console.warn('cache save failed', e.message); }
  }, 2000);
}
function cached(code) {
  const c = cache[`${PROVIDER}:${code}`];
  if (!c) return null;
  const ttl = c.result.status === 'found' ? CACHE_MS : NOTFOUND_MS;
  return Date.now() - c.at < ttl ? c.result : null;
}

/* ---------- queue ---------- */
const queue = [];              // codes
const inflight = new Map();    // code -> {promise, resolve, reject}
let pausedUntil = 0, running = false, lastError = '', stats = { lookups: 0, hits: 0, errors: 0 };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function enqueue(code) {
  if (inflight.has(code)) return inflight.get(code).promise;
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  promise.catch(() => {});
  inflight.set(code, { promise, resolve, reject });
  queue.push(code);
  run();
  return promise;
}

async function run() {
  if (running) return;
  running = true;
  while (queue.length) {
    const wait = pausedUntil - Date.now();
    if (wait > 0) await sleep(wait);
    const code = queue[0];
    const job = inflight.get(code);
    try {
      const result = await providers[PROVIDER].lookup(code, providerOpts());
      stats.lookups++;
      cache[`${PROVIDER}:${code}`] = { at: Date.now(), result };
      saveCache();
      queue.shift(); inflight.delete(code);
      job.resolve(result);
      lastError = '';
      pausedUntil = Date.now() + (SPACING[PROVIDER] || 0);
    } catch (e) {
      stats.errors++;
      lastError = e.message;
      if (e instanceof RateLimitError) { pausedUntil = Date.now() + e.retryAfterMs; continue; } // keep it queued
      queue.shift(); inflight.delete(code);
      job.reject(e);
      pausedUntil = Date.now() + 2000;
    }
  }
  running = false;
}

/* ---------- http ---------- */
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (ORIGINS.includes('*') || ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', ORIGINS.includes('*') ? '*' : origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'X-App-Token, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
const auth = (req, res, next) => {
  if (env.APP_TOKEN && req.get('X-App-Token') !== env.APP_TOKEN) return res.status(401).json({ error: 'Token de la app inválido' });
  next();
};

app.get('/api/health', (req, res) => {
  res.json({ ok: true, provider: PROVIDER, hasKey: PROVIDER === 'mock' || !!(providerOpts().key) || PROVIDER === 'upcitemdb',
    queue: queue.length, cached: Object.keys(cache).length, pausedForMs: Math.max(0, pausedUntil - Date.now()), lastError, stats });
});

app.get('/api/lookup', auth, async (req, res) => {
  const c = classify(String(req.query.code || ''), String(req.query.format || ''));
  if (c.kind !== 'product') return res.status(400).json({ error: 'Código no consultable (solo UPC/EAN/ISBN)', kind: c.kind });
  const hit = cached(c.code);
  if (hit) { stats.hits++; return res.json({ ...hit, cached: true }); }
  try {
    const result = await Promise.race([enqueue(c.code), sleep(WAIT_MS).then(() => { throw new RateLimitError('En cola, reintentar', Math.max(3000, pausedUntil - Date.now())); })]);
    res.json(result);
  } catch (e) {
    if (e instanceof RateLimitError) return res.status(429).json({ error: e.message, retryAfterMs: e.retryAfterMs });
    if (e instanceof AuthError) return res.status(503).json({ error: `Servidor mal configurado: ${e.message}` });
    res.status(502).json({ error: e.message });
  }
});

// Also serve the PWA itself, so a single Railway URL is enough.
app.use(express.static(path.join(__dirname, '..', 'web'), { extensions: ['html'] }));

app.listen(PORT, () => console.log(`BinScan proxy on :${PORT} provider=${PROVIDER}`));
