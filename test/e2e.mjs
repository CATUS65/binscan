// End-to-end test in headless Chromium:
//  A) photo mode: multi-barcode detection on synthetic table images (zxing-wasm path)
//  B) live camera: Chromium fake camera fed with a panning MJPEG video -> fps, codes per frame, overlay, alerts
//  C) offline queue: provider = proxy server, go offline, codes stay queued, back online -> resolved
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classify } from '../web/js/classify.js';
import { startFakeApis } from './fake-apis.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 8787;
const BASE = `http://localhost:${PORT}`;
const scenes = JSON.parse(fs.readFileSync(OUT + 'expected.json', 'utf8'));
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const fake = await startFakeApis(8788);
try { fs.unlinkSync(OUT + 'cache.json'); } catch {}
const server = spawn('node', ['server/index.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), PROVIDER: 'market',
  EBAY_CLIENT_ID: 'test-client-id', EBAY_CLIENT_SECRET: 'test-client-secret', EBAY_API_BASE: 'http://localhost:8788', UPCITEMDB_BASE: 'http://localhost:8788',
  CACHE_FILE: OUT + 'cache.json' }, stdio: 'inherit' });
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/health'); break; } catch { await sleep(100); } }

try {
  /* ---------- A) photos ---------- */
  {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 1 });
    page.on('pageerror', e => { console.log('pageerror', e.message); failures++; });
    await page.goto(BASE + '/');
    for (const sc of scenes) {
      const seq0 = await page.evaluate(() => window.__binscan.perf.photoSeq || 0);
      await page.setInputFiles('#fileTest', OUT + sc.file);
      await page.waitForFunction(n => (window.__binscan.perf.photoSeq || 0) > n, seq0, { timeout: 60000 });
      await sleep(300);
      const got = await page.evaluate(() => [...window.__binscan.tracks.keys()]);
      const ms = await page.evaluate(() => window.__binscan.perf.lastPhoto.ms);
      const expP = sc.products.map(p => classify(p.text, p.format.replace('-', '')).code);
      const expA = sc.amazon;
      const hitP = expP.filter(c => got.includes(c)).length;
      const hitA = expA.filter(c => got.includes(c)).length;
      const extra = got.filter(c => !expP.includes(c) && !expA.includes(c));
      const need = sc.name.includes('tilt') ? 0.75 : 0.9; // tilted table: far row is tiny
      check(hitP >= Math.ceil(expP.length * need) && hitA >= Math.ceil(expA.length * (sc.name.includes('tilt') ? 0.3 : 0.6)), `${sc.name}: ${hitP}/${expP.length} product codes + ${hitA}/${expA.length} Amazon labels in ONE frame (${Math.round(ms)} ms)`);
      console.log(`      ${sc.name}: single-photo misreads (live mode filters these with multi-frame consensus): ${extra.join(',') || 'none'}`);
      const missing = expP.filter(c => !got.includes(c));
      if (missing.length) console.log('      missing:', missing.join(', '));
    }
    await sleep(3500); // mock lookups
    await page.screenshot({ path: OUT + 'shot-photo.png' });
    await browser.close();
  }

  /* ---------- B) live fake camera ---------- */
  {
    const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${OUT}pan.mjpeg`] });
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, permissions: ['camera'] });
    const page = await ctx.newPage();
    page.on('pageerror', e => { console.log('pageerror', e.message); failures++; });
    await page.addInitScript(() => {
      localStorage.setItem('binscan.settings', JSON.stringify({ v2: true, minPrice: 40, unitCost: '5', provider: 'mock' }));
      window.__hits = 0;
      navigator.vibrate = () => { window.__hits++; return true; };
    });
    await page.goto(BASE + '/');
    await page.waitForFunction(() => window.__binscan.detector, null, { timeout: 15000 }).catch(() => {});
    if (!(await page.evaluate(() => !!window.__binscan.detector))) await page.click('#btnStart');
    await sleep(9000);
    const r = await page.evaluate(() => {
      const b = window.__binscan;
      return { fps: b.perf.fps, max: b.perf.maxPerFrame, seen: b.store.seen.size, counters: b.store.counters(), detector: b.detector, hits: window.__hits,
        res: [document.getElementById('video').videoWidth, document.getElementById('video').videoHeight] };
    });
    console.log('      live:', JSON.stringify(r));
    const wide = scenes.find(s => s.name === 'wide-24');
    const valid = new Set([...wide.products.map(p => classify(p.text, p.format.replace('-', '')).code), ...wide.amazon]);
    const seenCodes = await page.evaluate(() => [...window.__binscan.store.seen.keys()]);
    const fp = seenCodes.filter(c => !valid.has(c));
    check(fp.length === 0, `live: no false positives among ${seenCodes.length} codes (${fp.join(',') || 'none'})`);
    check(r.res[0] >= 1920, `camera opened at ${r.res.join('x')}`);
    check(r.fps >= 3.5 && r.fps <= 6, `processing ~5 frames/s (got ${r.fps.toFixed(1)})`);
    check(r.max >= 8, `multiple codes per video frame (max ${r.max})`);
    check(r.seen >= 15, `distinct codes collected while panning: ${r.seen}`);
    check(r.counters.amazon >= 1, `Amazon labels counted as "sin precio": ${r.counters.amazon}`);
    check(r.counters.above >= 1 && r.hits >= 1, `above-minimum alerts fired: ${r.counters.above} items, ${r.hits} vibrations`);
    await page.screenshot({ path: OUT + 'shot-live.png' });
    await page.click('#tblPlus');
    check((await page.textContent('#tblLbl')) === 'Mesa 2', 'table counter: + moves to "Mesa 2"');
    await page.click('#tblMinus');
    await page.click('#tabs button[data-view=findView]');
    await sleep(500);
    const n = await page.locator('#list li').count();
    check(n === r.counters.above || n >= 1, `Hallazgos list shows ${n} items sorted by price`);
    const prices = await page.$$eval('#list .p', els => els.map(e => parseFloat(e.textContent.replace('$', ''))));
    check(prices.every((p, i) => i === 0 || prices[i - 1] >= p), 'list sorted by price desc');
    await page.screenshot({ path: OUT + 'shot-findings.png' });
    await page.selectOption('#sortBy', 'table');
    check(await page.locator('#list li.hdr').count() >= 1 && /Mesa 1/.test(await page.textContent('#list')), 'findings grouped by table (walking order)');
    await page.selectOption('#sortBy', 'price');
    const snaps = await page.locator('#list li .snap img').count();
    check(snaps >= Math.min(n, 1) && snaps >= n - 1, `location photos with pin saved for ${snaps}/${n} findings`);
    const snapUrl = await page.locator('#list li .snap img').first().getAttribute('src');
    if (snapUrl) fs.writeFileSync(OUT + 'pin-photo.jpg', Buffer.from(snapUrl.split(',')[1], 'base64'));
    await page.locator('#list li button.find').first().click();
    await page.waitForFunction(() => window.__binscan.finder && [...window.__binscan.tracks.keys()].includes(window.__binscan.finder), null, { timeout: 20000 }).catch(() => {});
    const found = await page.evaluate(() => [...window.__binscan.tracks.keys()].includes(window.__binscan.finder));
    check(found && await page.isVisible('#finder'), 'finder mode: target re-found on camera and highlighted');
    await sleep(200);
    await page.screenshot({ path: OUT + 'shot-finder.png' });
    await page.click('#finderStop');
    await page.click('#tabs button[data-view=findView]');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnCsv')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    check(csv.split('\n').length > r.counters.above, `CSV export (${csv.split('\n').length - 1} rows)`);
    // persistence: reload -> same session, cached prices, no re-query
    await page.reload();
    await sleep(1500);
    const after = await page.evaluate(() => ({ seen: window.__binscan.store.seen.size, cached: window.__binscan.store.codes.size, pending: window.__binscan.store.queue.length }));
    check(after.seen === r.seen || after.seen >= r.seen, `IndexedDB persistence after reload (seen ${after.seen}, cached ${after.cached}, queued ${after.pending})`);
    await browser.close();
  }

  /* ---------- C) offline queue via proxy ---------- */
  {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const page = await ctx.newPage();
    await page.addInitScript(base => localStorage.setItem('binscan.settings', JSON.stringify({ v2: true, minPrice: 30, provider: 'proxy', proxyUrl: base })), BASE);
    await page.goto(BASE + '/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now controlled by the service worker (app shell + wasm cached)
    await page.evaluate(() => navigator.serviceWorker.ready);
    await sleep(500);
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.setInputFiles('#fileTest', OUT + 'grid-12.png');
    await sleep(2500);
    const off = await page.evaluate(() => window.__binscan.store.counters());
    check(off.pending >= 10 && off.consulted === 0, `offline: ${off.pending} codes waiting in queue, 0 consulted`);
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => window.__binscan.store.counters().pending === 0, null, { timeout: 30000 }).catch(() => {});
    const on = await page.evaluate(() => window.__binscan.store.counters());
    check(on.pending === 0 && on.consulted >= 10, `back online: queue drained, ${on.consulted} consulted through proxy`);
    const health = await (await fetch(BASE + '/api/health')).json();
    check(health.stats.lookups >= 10 && health.provider === 'market', `server (eBay + UPCitemdb) did ${health.stats.lookups} lookups, cache ${health.cached}; fake eBay: ${fake.stats.token} token, ${fake.stats.search} searches`);
    check(fake.stats.token === 1, 'eBay app token fetched once and reused by the server');
    await browser.close();
  }

  /* ---------- E) eBay flow end to end: auto-detected server, "Precio eBay", box price -> conviene ---------- */
  {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
    page.on('pageerror', e => { console.log('pageerror', e.message); failures++; });
    await page.addInitScript(base => { if (!localStorage.getItem('binscan.settings')) localStorage.setItem('binscan.settings', JSON.stringify({ minPrice: 20, unitCost: '6', proxyUrl: base })); }, BASE);
    await page.goto(BASE + '/');
    await page.waitForFunction(() => window.__binscan.store.settings.provider !== 'auto', null, { timeout: 10000 });
    const prov = await page.evaluate(() => window.__binscan.store.settings.provider);
    check(prov === 'proxy', `auto-detects the BinScan server -> eBay prices (provider=${prov}), status chip "${await page.textContent('#stProv')}"`);
    check((await page.textContent('#top')).includes('Precio mínimo') && (await page.textContent('#top')).includes('Precio en caja/mesa'), 'top panel: "Precio mínimo" + "Precio en caja/mesa"');
    await page.setInputFiles('#fileTest', OUT + 'wide-24.png');
    await page.waitForFunction(() => { const c = window.__binscan.store.counters(); return c.read > 10 && c.pending === 0; }, null, { timeout: 30000 }).catch(() => {});
    await page.click('#tabs button[data-view=findView]');
    await page.check('#showAll');
    await sleep(400);
    const txt = await page.textContent('#list');
    check(/Precio de mercado/.test(txt) && /publicaci(ón nueva|ones nuevas)/.test(txt), 'findings say "Precio de mercado" with number of new listings and range');
    const amz = await page.evaluate(() => { const st = window.__binscan.store; return [...st.seen.values()].filter(x => x.kind === 'amazon').map(x => ({ code: x.code, price: st.price(x.code), v: st.verdict(x.code), snap: !!x.snap })); });
    check(amz.length >= 1 && amz.every(a => a.price == null && a.v === 'amazon'), `Amazon-sticker items get no guessed price: ${JSON.stringify(amz.slice(0, 3))}`);
    // "¿Qué es esto?": loose product by photo -> pick a match -> market price by name -> saved in Hallazgos
    await page.click('#tabs button[data-view=scanView]');
    await page.setInputFiles('#whatIn', OUT + 'grid-12.png');
    await page.waitForSelector('#whatList button[data-i]', { timeout: 15000 });
    const nMatch = await page.locator('#whatList button[data-i]').count();
    await page.locator('#whatList button[data-i]').first().click();
    await page.waitForSelector('#whatResult:not([hidden])', { timeout: 15000 });
    const wr = await page.textContent('#whatResult');
    check(nMatch >= 3 && /\$\d/.test(wr) && /publicaciones nuevas/.test(wr), `"¿Qué es esto?": ${nMatch} photo matches to pick from, then price by name: "${wr.replace(/\s+/g, ' ').trim()}"`);
    await page.screenshot({ path: OUT + 'shot-what.png' });
    await page.click('#whatClose');
    await page.click('#tabs button[data-view=findView]'); await sleep(300);
    check(/identificado por foto/.test(await page.textContent('#list')), 'the identified product is in Hallazgos as "identificado por foto"');
    const hs = await (await fetch(BASE + '/api/health')).json();
    check(hs.stats.images === 1 && hs.stats.names >= 1, `photo searches only when asked: ${hs.stats.images} photo, ${hs.stats.names} name search`);
    const firstOk = page.locator('#list li.above').first();
    const before = await firstOk.locator('.deal b').textContent();
    await firstOk.locator('input.box').fill('500');
    await firstOk.locator('input.box').press('Enter');
    await sleep(300);
    const afterTxt = await page.locator('#list li', { hasText: 'caja $500.00' }).first().locator('.deal b').textContent().catch(() => '');
    check(/Conviene ✓/.test(before) && /No conviene ✗/.test(afterTxt), `box price comparison: with table price $6 "${before}", with $500 in the box "${afterTxt}"`);
    await page.uncheck('#showAll');
    await sleep(300);
    await page.screenshot({ path: OUT + 'shot-ebay.png' });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnCsv')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    check(csv.split('\n')[0].includes('precio_mercado') && csv.includes('500'), 'CSV has eBay median, box price and verdict');
    await browser.close();
  }

  /* ---------- F) Amazon stickers: read the product name printed on them, price by that name ---------- */
  {
    if (!fs.existsSync(OUT + 'labels.json')) (await import('node:child_process')).execFileSync('node', ['test/make-labels.mjs'], { cwd: ROOT, stdio: 'inherit' });
    const lab = JSON.parse(fs.readFileSync(OUT + 'labels.json', 'utf8')).find(x => x.name === 'mid');
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
    page.on('pageerror', e => { console.log('pageerror', e.message); failures++; });
    await page.addInitScript(base => localStorage.setItem('binscan.settings', JSON.stringify({ minPrice: 20, unitCost: '6', proxyUrl: base })), BASE);
    await page.goto(BASE + '/');
    await page.waitForFunction(() => window.__binscan.store.settings.provider !== 'auto', null, { timeout: 10000 });
    const h0 = await (await fetch(BASE + '/api/health')).json();
    await page.setInputFiles('#fileTest', OUT + lab.file);
    await page.waitForFunction(() => (window.__binscan.perf.photoSeq || 0) > 0, null, { timeout: 60000 });
    await page.waitForFunction(() => { const s = [...window.__binscan.stickers.values()]; return s.length >= 6 && s.every(x => !x.busy) && !window.__binscan.store.imaging.size; }, null, { timeout: 120000 }).catch(() => {});
    const got = await page.evaluate(() => { const st = window.__binscan.store; return [...st.seen.values()].filter(s => s.kind === 'amazon').map(s => ({ code: s.code, li: st.labelInfo(s.code), price: st.price(s.code) })); });
    let ok = 0;
    for (const l of lab.labels) {
      const o = got.find(x => x.code === l.code), txt = (o && o.li ? o.li.labelText : '').toLowerCase().split(/\s+/);
      const words = l.title.toLowerCase().split(' ');
      if (o && o.price != null && words.filter(w => txt.includes(w)).length / words.length >= 0.6) ok++;
    }
    check(ok >= 5, `Amazon stickers: product name read and priced for ${ok}/${lab.labels.length} (e.g. "${(got.find(g => g.li) || { li: {} }).li.labelText}")`);
    const h1 = await (await fetch(BASE + '/api/health')).json();
    check((h1.stats.names || 0) - (h0.stats.names || 0) >= 5, `prices looked up by the name on the sticker: ${(h1.stats.names || 0) - (h0.stats.names || 0)} name searches`);
    await page.click('#tabs button[data-view=findView]'); await page.check('#showAll'); await sleep(300);
    check(/Leí en la etiqueta: «/.test(await page.textContent('#list')), 'Hallazgos shows what was read: "Leí en la etiqueta: «…»"');
    await page.screenshot({ path: OUT + 'shot-labels.png' });
    await browser.close();
  }

  /* ---------- D) real Keepa API from the browser (CORS + key error handling) ---------- */
  if (false) { // Keepa is no longer in the UI (kept as a module for a future Amazon source)
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
    await page.goto(BASE + '/');
    await page.click('#btnSettings');
    await page.selectOption('#provider', 'keepa');
    await page.fill('#keepaKey', 'not-a-real-key');
    await page.click('#btnTestKey');
    await page.waitForFunction(() => /Error|OK/.test(document.getElementById('testOut').textContent), null, { timeout: 20000 }).catch(() => {});
    const out = await page.textContent('#testOut');
    check(/key inválida/i.test(out), `browser -> api.keepa.com works (CORS) and a bad key is reported clearly: "${out}"`);
    await page.screenshot({ path: OUT + 'shot-settings.png' });
    await browser.close();
  }
} finally {
  server.kill();
  fake.server.close();
}
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
