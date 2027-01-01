// App state: price cache, session sightings, lookup queue (offline tolerant, rate limited).
import { db } from './db.js';
import { DEFAULT_SERVER } from './config.js';
import { classify } from './classify.js';
import { providers, RateLimitError, AuthError, NetworkError, effectivePrice } from './providers/index.js';

const DEFAULTS = {
  minPrice: 25, unitCost: '', provider: 'auto', feePct: 13.6, feeFixed: 0.4, minProfit: 5, keepaKey: '', upcKey: '', proxyUrl: '', proxyToken: '',
  priceMode: 'avg90', table: 1, sortBy: 'price', detector: 'auto', hiRes: true, sound: true, vibrate: true, cacheDays: 14, session: 1, sessionStarted: Date.now()
};

// Minimum spacing between lookups per provider (ms). Keepa is token-based (handled via 429/refillIn).
const SPACING = { mock: 0, keepa: 300, upcitemdb: 10500, proxy: 0 };

export class Store extends EventTarget {
  constructor() {
    super();
    this.settings = { ...DEFAULTS };
    try { Object.assign(this.settings, JSON.parse(localStorage.getItem('binscan.settings') || '{}')); } catch {}
    if (!this.settings.v2) { this.settings.v2 = true; this.settings.provider = 'auto'; } // v2: eBay replaces Keepa
    // v4: a server picked automatically by older versions goes back to auto-detect (demo until the eBay keys are loaded)
    if (!this.settings.v4) { this.settings.v4 = true; if (this.settings.provider === 'proxy' && (!this.settings.proxyUrl || this.settings.proxyUrl.replace(/\/+$/, '') === DEFAULT_SERVER)) this.settings.provider = 'auto'; }
    if (!this.settings.v3) { this.settings.v3 = true; this.settings.hiRes = true; } // v3: 4K by default (wide shots of a whole table)
    this.codes = new Map();      // code -> cache record
    this.seen = new Map();       // code -> sighting (current session)
    this.queue = [];             // codes waiting for lookup (FIFO)
    this.busy = false;
    this.pausedUntil = 0;
    this.blocked = '';           // auth / config problem message
    this.lastError = '';
    this.alerted = new Set(); this.imaging = new Set();
  }

  // 'auto': use the BinScan server (eBay prices) if there is one, otherwise the demo.
  async resolveProvider() {
    // Also re-check when the last choice was automatic and temporary (demo, or names-only while eBay keys are missing).
    if (this.settings.provider !== 'auto' && !this.settings.autoFallback) return;
    this.settings.provider = 'auto';
    const base = (this.settings.proxyUrl || DEFAULT_SERVER || location.origin).replace(/\/+$/, '');
    let ok = false, noKeys = false, names = false;
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 70000);
      const r = await fetch(base + '/api/health', { signal: ctl.signal }); clearTimeout(t);
      const j = r.ok ? await r.json() : null;
      ok = !!(j && j.ok && j.provider && j.provider !== 'mock' && j.hasKey);
      noKeys = !!(j && j.ok && j.provider !== 'mock' && !j.hasKey);
      names = noKeys && !!j.namesOnly;
    } catch {}
    this.namesOnly = names;
    this.settings.provider = ok || names ? 'proxy' : 'mock';
    this.settings.autoFallback = !ok;          // temporary until the server has its eBay keys
    this.demoReason = ok || names ? '' : noKeys ? 'faltan cargar las claves de eBay en el servidor' : 'no hay conexión con el servidor de precios';
    if ((ok || names) && !this.settings.proxyUrl && base !== location.origin) this.settings.proxyUrl = base;
    localStorage.setItem('binscan.settings', JSON.stringify(this.settings));
    // name-only answers are re-asked once prices are available
    if (ok) for (const [c, rec] of this.codes) if (rec.result && rec.result.extra && rec.result.extra.namesOnly) { rec.status = 'queued'; if (this.seen.has(c)) this.ensureLookup(c, false); }
  }

  async load() {
    try {
      for (const r of await db.allCodes()) {
        if (r.result && r.result.extra && r.result.extra.byImage) continue; // old photo-similarity guesses: dropped
        this.codes.set(r.code, r);
      }
      for (const s of await db.sessionSightings(this.settings.session)) {
        this.seen.set(s.code, s);
        if (s.alerted) this.alerted.add(s.code);
      }
    } catch (e) { console.warn('IndexedDB unavailable', e); }
    // Re-queue whatever was pending when the app closed
    for (const s of this.seen.values()) if (s.kind === 'product') this.ensureLookup(s.code, false);
    window.addEventListener('online', () => { this.pausedUntil = 0; this.pump(); });
    this.resolveProvider().then(() => { this.pump(); this.emit(); });
    this.emit();
  }

  saveSettings(patch) {
    const providerChanged = ['provider', 'keepaKey', 'upcKey', 'proxyUrl', 'proxyToken'].some(k => k in patch && patch[k] !== this.settings[k]);
    Object.assign(this.settings, patch);
    if ('provider' in patch && patch.provider !== 'auto') this.settings.autoFallback = false; // a provider picked by hand stays as chosen
    localStorage.setItem('binscan.settings', JSON.stringify(this.settings));
    if (providerChanged) {
      this.blocked = ''; this.pausedUntil = 0;
      if (this.settings.provider === 'auto') this.resolveProvider().then(() => { this.pump(); this.emit(); });
      // Retry codes that failed because of configuration
      for (const s of this.seen.values()) if (s.kind === 'product') this.ensureLookup(s.code, false);
      this.pump();
    }
    this.emit();
  }

  emit(detail) { this.dispatchEvent(new CustomEvent('change', { detail })); }

  // Called by the scanner for every decoded barcode. Returns {kind, code, label, rec}
  onDetected(text, format) {
    const c = classify(text, format);
    if (c.kind === 'other') return c;
    let s = this.seen.get(c.code);
    const now = Date.now();
    if (!s) {
      s = { session: this.settings.session, code: c.code, kind: c.kind, label: c.label, table: this.settings.table || 1, firstSeen: now, dismissed: false, alerted: false };
      this.seen.set(c.code, s);
      db.putSighting(s).catch(() => {});
      if (c.kind === 'product') this.ensureLookup(c.code, true);
      this.emit({ newCode: c.code });
    }
    if (c.kind === 'product' || c.kind === 'amazon') this.maybeAlert(c.code);
    return c;
  }

  ensureLookup(code, pump = true) {
    const rec = this.codes.get(code);
    const fresh = rec && (rec.status === 'done' || rec.status === 'notfound') &&
      (Date.now() - (rec.lookedUpAt || 0) < this.settings.cacheDays * 86400000) &&
      (rec.provider === this.settings.provider || (rec.provider !== 'mock' && this.settings.provider !== 'mock')) &&
      !(rec.result && rec.result.extra && rec.result.extra.namesOnly && !this.namesOnly) &&
      !(rec.result && rec.result.extra && rec.result.extra.retryLater && Date.now() - (rec.lookedUpAt || 0) > 3600000);
    if (fresh) return;
    if (!this.queue.includes(code)) this.queue.push(code);
    const r = rec || { code };
    r.status = 'queued';
    this.codes.set(code, r);
    if (pump) this.pump();
  }

  status(code) { const r = this.codes.get(code); return r ? r.status : 'queued'; }
  price(code) { const r = this.codes.get(code); return r && r.result ? effectivePrice(r.result, this.settings.priceMode) : null; }

  // 'above' | 'below' | 'pending' | 'noprice' | 'amazon'
  verdict(code, kind = 'product') {
    const r = this.codes.get(code);
    if (kind === 'amazon' || (this.seen.get(code) || {}).kind === 'amazon') {
      // Amazon sticker: priced from a photo of the product (eBay image search)
      if (this.imaging.has(code)) return 'pending';
      // Photo-similarity prices proved unreliable (ornament -> motorbike part): never shown. Only a price
      // found from the product name printed on the sticker (byLabel) counts.
      if (!(r && r.result && r.result.extra && r.result.extra.byLabel && r.result.price != null)) return 'amazon';
    }
    if (!r || r.status === 'queued' || r.status === 'pending' || r.status === 'error') return 'pending';
    const p = r.status === 'notfound' ? null : this.price(code);
    if (p == null) return 'noprice';
    return p >= Number(this.settings.minPrice || 0) ? 'above' : 'below';
  }

  maybeAlert(code) {
    if (this.alerted.has(code)) return;
    if (this.verdict(code) !== 'above') return;
    const s = this.seen.get(code);
    if (!s || s.dismissed) return;
    this.alerted.add(code);
    s.alerted = true;
    db.putSighting(s).catch(() => {});
    this.dispatchEvent(new CustomEvent('hit', { detail: { code, rec: this.codes.get(code) } }));
  }

  // ---- "¿Qué es esto?": a loose product (no box, no label) identified from a photo ----
  apiBase() { return (this.settings.proxyUrl || '').trim().replace(/\/+$/, '') || location.origin; }
  async api(path, init = {}) {
    const tok = (this.settings.proxyToken || '').trim();
    const res = await fetch(this.apiBase() + path, { ...init, headers: { ...(init.headers || {}), ...(tok ? { 'X-App-Token': tok } : {}) } });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }
  // -> up to 6 similar listings [{title, price, image, url}] for the user to pick from
  async identifyByPhoto(dataUrl) {
    const r = this.settings.provider === 'mock' ? await providers.mock.byImage('foto' + dataUrl.length)
      : await this.api('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: dataUrl }) });
    return (r && r.extra && r.extra.matches) || [];
  }
  // market price for a product name (median of the most relevant new listings)
  async priceByName(q) {
    return this.settings.provider === 'mock' ? providers.mock.byName(q) : this.api(`/api/search?q=${encodeURIComponent(q)}`);
  }
  // ---- Amazon sticker: the product name printed on it (read on the phone) -> market price by that name ----
  labelInfo(code) { const r = this.codes.get(code); return r && r.result && r.result.extra && r.result.extra.byLabel ? r.result.extra : null; }
  async labelPrice(code, title, confidence = 0) {
    if (this.imaging.has(code) || this.labelInfo(code)) return;
    this.imaging.add(code); this.emit({ code });
    let result = null;
    try { result = await this.priceByName(title); } catch (e) { this.lastError = `Precio por nombre: ${e.message}`; }
    const found = !!(result && result.status === 'found' && result.price != null);
    const r = { code, status: found ? 'done' : 'notfound', provider: this.settings.provider, lookedUpAt: Date.now(),
      result: { ...(result || { status: 'notfound' }), title, extra: { ...((result && result.extra) || {}), byLabel: true, labelText: title, confidence } } };
    this.codes.set(code, r); db.putCode(r).catch(() => {});
    this.imaging.delete(code);
    this.emit({ code });
    this.maybeAlert(code);
  }

  addPhotoFinding({ title, result, snap }) {
    const code = `FOTO-${Date.now().toString(36).toUpperCase()}`;
    const s = { session: this.settings.session, code, kind: 'photo', label: 'Foto', table: this.settings.table || 1, firstSeen: Date.now(), dismissed: false, alerted: true, snap };
    const r = { code, status: result && result.status === 'found' ? 'done' : 'notfound', provider: this.settings.provider, lookedUpAt: Date.now(),
      result: { ...(result || {}), title, image: (result && result.image) || '', extra: { ...((result && result.extra) || {}), byPhoto: true } } };
    this.seen.set(code, s); this.codes.set(code, r); this.alerted.add(code);
    db.putSighting(s).catch(() => {}); db.putCode(r).catch(() => {});
    this.emit({ newCode: code });
    return code;
  }

  setBoxPrice(code, value) {
    const s = this.seen.get(code);
    if (!s) return;
    s.boxPrice = value === '' || value == null ? null : Number(value);
    db.putSighting(s).catch(() => {});
    this.emit();
  }

  setSnap(code, url) {
    const s = this.seen.get(code);
    if (!s || !url) return;
    s.snap = url;
    db.putSighting(s).catch(() => {});
    this.emit();
  }

  dismiss(code, value = true) {
    const s = this.seen.get(code);
    if (!s) return;
    s.dismissed = value;
    db.putSighting(s).catch(() => {});
    this.emit();
  }

  async newSession() {
    this.settings.session = (this.settings.session || 1) + 1;
    this.settings.sessionStarted = Date.now();
    this.settings.table = 1;
    localStorage.setItem('binscan.settings', JSON.stringify(this.settings));
    this.seen.clear(); this.alerted.clear(); this.queue = [];
    this.emit();
  }

  async clearCache() {
    await db.clearCodes().catch(() => {});
    this.codes.clear(); this.queue = [];
    for (const s of this.seen.values()) if (s.kind === 'product') this.ensureLookup(s.code, false);
    this.pump(); this.emit();
  }

  counters() {
    let read = 0, consulted = 0, above = 0, noPrice = 0, amazon = 0, pending = 0;
    for (const s of this.seen.values()) {
      read++;
      const v = this.verdict(s.code);
      if (s.kind === 'amazon') amazon++;
      if (v === 'amazon') { noPrice++; continue; }
      if (v === 'pending') pending++;
      else consulted++;
      if (v === 'above') above++;
      if (v === 'noprice') noPrice++;
    }
    return { read, consulted, above, noPrice, amazon, pending };
  }

  providerOpts(p) {
    const s = this.settings;
    switch (p || s.provider) {
      case 'keepa': return { key: s.keepaKey.trim() };
      case 'upcitemdb': return { key: s.upcKey.trim() };
      case 'proxy': return { baseUrl: s.proxyUrl.trim(), token: s.proxyToken.trim() };
      default: return {};
    }
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length) {
        if (this.blocked || this.settings.provider === 'auto') break;
        if (navigator.onLine === false) { this.lastError = 'Sin conexión: los códigos quedan en cola'; break; }
        const wait = this.pausedUntil - Date.now();
        if (wait > 0) { setTimeout(() => this.pump(), wait); break; }
        const code = this.queue[0];
        const rec = this.codes.get(code) || { code };
        if (rec.status === 'done' || rec.status === 'notfound') { this.queue.shift(); continue; }
        rec.status = 'pending'; this.codes.set(code, rec); this.emit({ code });
        const provider = providers[this.settings.provider] || providers.mock;
        try {
          const result = await provider.lookup(code, this.providerOpts());
          rec.status = result.status === 'found' ? 'done' : 'notfound';
          rec.result = result;
          rec.provider = this.settings.provider;
          rec.lookedUpAt = Date.now();
          rec.attempts = 0;
          this.lastError = '';
          this.queue.shift();
          db.putCode(rec).catch(() => {});
          this.emit({ code });
          this.maybeAlert(code);
          const gap = SPACING[this.settings.provider] || 0;
          if (gap) this.pausedUntil = Date.now() + gap;
        } catch (e) {
          rec.status = 'queued';
          if (e instanceof RateLimitError) {
            this.pausedUntil = Date.now() + e.retryAfterMs;
            this.lastError = `${e.message} (reintento en ${Math.ceil(e.retryAfterMs / 1000)} s)`;
          } else if (e instanceof AuthError && this.settings.provider === 'proxy' && /claves/i.test(e.message)) {
            // Server is up but its eBay keys are missing: keep scanning in demo mode, re-checked on next start
            this.settings.provider = 'mock'; this.settings.autoFallback = true;
            this.demoReason = 'faltan cargar las claves de eBay en el servidor';
            localStorage.setItem('binscan.settings', JSON.stringify(this.settings));
          } else if (e instanceof AuthError) {
            this.blocked = e.message;
          } else {
            rec.attempts = (rec.attempts || 0) + 1;
            this.pausedUntil = Date.now() + Math.min(60000, 3000 * 2 ** Math.min(rec.attempts, 4));
            this.lastError = `Error de red, reintentando: ${e.message}`;
            // move failing code to the end so others can proceed
            this.queue.push(this.queue.shift());
          }
          this.emit({ code });
        }
      }
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  findings({ all = false } = {}) {
    const out = [];
    for (const s of this.seen.values()) {
      if (s.kind !== 'product' && s.kind !== 'amazon' && s.kind !== 'photo') continue;
      const rec = this.codes.get(s.code);
      const v = this.verdict(s.code);
      if (!all && (v !== 'above' || s.dismissed)) continue;
      out.push({ sighting: s, rec, verdict: v });
    }
    const pr = x => this.price(x.sighting.code) ?? -1;
    if (this.settings.sortBy === 'table') out.sort((a, b) => ((a.sighting.table || 1) - (b.sighting.table || 1)) || (pr(b) - pr(a)));
    else out.sort((a, b) => pr(b) - pr(a));
    return out;
  }
}
