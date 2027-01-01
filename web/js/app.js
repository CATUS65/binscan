import { Store } from './store.js';
import { Camera } from './camera.js';
import { createDetector } from './detector/index.js';
import { providers, rankSpeed } from './providers/index.js';
import * as loc from './locator.js';
import { createAssistant } from './assistant.js';
import { stickerCrop, readSticker, warmUp as warmUpOcr } from './labelocr.js';

const $ = id => document.getElementById(id);
const store = new Store();
const cam = new Camera($('video'));
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const VERSION = '2.9.0';

let detector = null, scanning = false, srcW = 0, srcH = 0, still = null, fit = 'cover';
const tracks = new Map(); // code -> {pts, t, kind, label}
const candidates = new Map(), confirmed = new Set();
setInterval(() => { const t = performance.now(); for (const [k, c] of candidates) if (t - c.t > 5000) candidates.delete(k); }, 5000);
const perf = { recent: [], frames: 0, last: performance.now(), fps: 0, ms: 0, count: 0, totalDetections: 0, maxPerFrame: 0 };
window.__binscan = { store, perf, tracks, get finder() { return finder.code; }, get detector() { return detector && detector.name; } };

const money = v => v == null || !isFinite(v) ? '—' : '$' + Number(v).toFixed(2);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- top fields ---------- */
function bindTop() {
  $('minPrice').value = store.settings.minPrice;
  $('unitCost').value = store.settings.unitCost;
  $('minPrice').addEventListener('input', e => store.saveSettings({ minPrice: Number(e.target.value || 0) }));
  $('unitCost').addEventListener('input', e => store.saveSettings({ unitCost: e.target.value }));
}

/* ---------- detection loop ---------- */
const INTERVAL = 200; // ~5 frames per second
async function ensureDetector() {
  if (detector && detector.mode === store.settings.detector) return detector;
  if (detector) detector.dispose();
  detector = await createDetector(store.settings.detector);
  detector.mode = store.settings.detector;
  return detector;
}

// A short symbology (EAN-8 / UPC-E) decoded on top of a longer code is almost always a partial misread.
function bbox(pts) { const xs = pts.map(p => p.x), ys = pts.map(p => p.y); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; }
function dropPartialReads(found) {
  const long = found.filter(f => !/EAN8|UPCE/i.test(f.format)).map(f => bbox(f.points));
  if (!long.length) return found;
  return found.filter(f => {
    if (!/EAN8|UPCE/i.test(f.format)) return true;
    const [x0, y0, x1, y1] = bbox(f.points); const pad = Math.max(x1 - x0, y1 - y0) * 0.5;
    return !long.some(b => x0 < b[2] + pad && x1 > b[0] - pad && y0 < b[3] + pad && y1 > b[1] - pad);
  });
}

async function scanOnce(source, w, h, opts = {}) {
  const t0 = performance.now();
  const found = dropPartialReads(opts.found || await detector.detect(source, w, h, opts));
  const now = performance.now();
  perf.ms = now - t0; perf.count = found.length; perf.totalDetections += found.length;
  perf.maxPerFrame = Math.max(perf.maxPerFrame, found.length);
  perf.frames++;
  if (now - perf.last > 1000) { perf.fps = perf.frames * 1000 / (now - perf.last); perf.frames = 0; perf.last = now; }
  for (const f of found) {
    perf.recent.push({ t: Math.round(now), text: f.text, format: f.format });
    if (perf.recent.length > 40) perf.recent.shift();
    // Consensus filter: in live video a code must be read in >= 2 frames (3 for EAN-8/UPC-E, which misread
    // more easily) before it counts, so a one-off misread never wastes an API query. Photos: 1 read.
    const need = opts.single ? 1 : (/EAN8|UPCE/i.test(f.format) ? 3 : 2);
    const k = f.text;
    const cand = candidates.get(k) || { n: 0, t: now };
    if (now - cand.t > 4000) cand.n = 0;
    cand.n++; cand.t = now;
    candidates.set(k, cand);
    if (cand.n < need && !confirmed.has(k)) continue;
    confirmed.add(k);
    const c = store.onDetected(f.text, f.format);
    if (c.kind === 'other') continue;
    if (c.kind === 'amazon') queueSticker(c.code, source, f.points, now);
    tracks.set(c.code, { pts: f.points, t: now, kind: c.kind, label: c.label });
    // Remember where it was: frame snapshot for new product codes (and for hits still missing a photo).
    if (c.kind === 'product') {
      const s = store.seen.get(c.code);
      const needsShot = !loc.hasFrame(c.code) || (s && !s.snap && store.verdict(c.code) === 'above');
      if (needsShot) loc.remember(c.code, loc.snapshot(source, w, h, now), f.points);
      if (s && !s.snap && store.verdict(c.code) === 'above') makePinPhoto(c.code);
    }
    if (c.code === finder.code) finderSeen(now);
  }
  return found;
}

async function loop() {
  if (!scanning) return;
  const t0 = performance.now();
  const v = $('video');
  if (v.readyState >= 2 && v.videoWidth && !document.hidden && $('scanView').classList.contains('active')) {
    srcW = v.videoWidth; srcH = v.videoHeight;
    try { await scanOnce(v, srcW, srcH, { maxSide: store.settings.hiRes ? 3840 : 1920 }); } catch (e) { console.warn(e); }
  }
  setTimeout(loop, Math.max(0, INTERVAL - (performance.now() - t0)));
}

/* ---------- Amazon stickers: read the product name printed on them ---------- */
// X00/LPN codes have no public price, but the sticker prints the product title: OCR it (on the phone), then
// the price comes from that name. One sticker at a time; a few tries per code as the camera moves.
const stickers = new Map(); // code -> { tries, last, busy, small, failed }
window.__binscan.stickers = stickers;
const ocrQueue = [];
let ocrBusy = false;
function queueSticker(code, source, points, now) {
  if (store.labelInfo(code)) return;
  const st = stickers.get(code) || { tries: 0, last: -1e9, busy: false, small: false, failed: false };
  stickers.set(code, st);
  if (st.busy || st.tries >= 4 || now - st.last < 1200) return;
  st.last = now;
  const crop = stickerCrop(source, points);
  if (!crop) return;
  // the decoder can report a barcode read right-to-left: keep the 180° turned view as a second try
  const flip = stickerCrop(source, [points[2], points[3], points[0], points[1]]);
  const alt = stickerCrop(source, points, { scale: 0.7 }); // second look at another size when unsure
  st.small = crop.barcodePx < 110; // text on the sticker too small to read from here
  if (st.small && !still) return;   // live: wait until she gets closer (a photo is tried anyway)
  st.busy = true; st.tries++;
  ocrQueue.push({ code, crops: [crop, flip, alt], st });
  if (!sessionStorage.getItem('amzHint')) {
    sessionStorage.setItem('amzHint', 1);
    showBanner('Etiqueta de Amazon: leo el nombre del producto impreso en la etiqueta y busco su precio. Si no lo leo, acercate un poco.', 'warn', 7000);
  }
  pumpOcr();
}
async function pumpOcr() {
  if (ocrBusy) return;
  ocrBusy = true;
  while (ocrQueue.length) {
    const { code, crops, st } = ocrQueue.shift();
    try {
      let r = await readSticker(crops[0], code);
      if (!r.title && crops[1]) r = await readSticker(crops[1], code);
      if (crops[2] && (!r.title || r.confidence < 85)) { const r2 = await readSticker(crops[2], code); if (r2.title && r2.confidence > (r.title ? r.confidence : 0)) r = r2; }
      perf.ocr = { code, title: r.title, confidence: r.confidence, raw: r.raw.slice(0, 200) };
      st.raw = r.raw.slice(0, 300); st.conf = r.confidence;
      if (r.title) { st.busy = false; await store.labelPrice(code, r.title, r.confidence); continue; }
    } catch (e) { console.warn('ocr', e); perf.ocrError = e.message; }
    st.busy = false;
    if (window.__ocrDebug) st.cropUrl = crops.map(c => c.canvas.toDataURL('image/png'));
    if (st.tries >= 4 || still) st.failed = true;
    store.emit({ code });
  }
  ocrBusy = false;
}

/* ---------- overlay ---------- */
const title = code => { const r = store.codes.get(code); const t = r && r.result && r.result.title; return t ? (t.length > 34 ? t.slice(0, 33) + '…' : t) : ''; };
function amazonTxt(code) {
  const li = store.labelInfo(code), st = stickers.get(code);
  if (li) return `«${li.labelText.slice(0, 28)}» · sin precio`;
  if (st && st.busy) return 'Amazon · leyendo etiqueta…';
  if (st && st.small && !st.failed) return 'Amazon · acercate para leer';
  if (st && st.failed) return 'Amazon · no pude leer la etiqueta';
  return 'Etiqueta Amazon';
}
const COLORS = { above: '#19e07a', below: '#ff4d4d', pending: '#b9c2bd', noprice: '#6b7570', amazon: '#ffb020' };
function mapPt(p) {
  const cw = overlay.clientWidth, ch = overlay.clientHeight;
  const s = fit === 'cover' ? Math.max(cw / srcW, ch / srcH) : Math.min(cw / srcW, ch / srcH);
  return { x: (cw - srcW * s) / 2 + p.x * s, y: (ch - srcH * s) / 2 + p.y * s };
}
function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = overlay.clientWidth * dpr, h = overlay.clientHeight * dpr;
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, w, h);
  const now = performance.now();
  const keep = still ? Infinity : 700;
  const dense = tracks.size > 8;
  if (srcW) for (const [code, tr] of tracks) {
    if (now - tr.t > keep) { tracks.delete(code); continue; }
    const v = store.verdict(code, tr.kind);
    const col = COLORS[v];
    const pts = tr.pts.map(mapPt);
    if (finder.code && code !== finder.code) octx.globalAlpha = 0.3;
    if (code === finder.code) drawFinderRing(pts, now);
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    let x0 = Math.min(...xs) - 8, x1 = Math.max(...xs) + 8, y0 = Math.min(...ys) - 8, y1 = Math.max(...ys) + 8;
    if (y1 - y0 < 30) { const c = (y0 + y1) / 2; y0 = c - 15; y1 = c + 15; }
    octx.lineWidth = v === 'above' ? 5 : 3;
    octx.strokeStyle = col;
    octx.fillStyle = v === 'above' ? 'rgba(25,224,122,.18)' : v === 'below' ? 'rgba(0,0,0,.35)' : 'rgba(0,0,0,.12)';
    octx.beginPath(); octx.roundRect ? octx.roundRect(x0, y0, x1 - x0, y1 - y0, 8) : octx.rect(x0, y0, x1 - x0, y1 - y0);
    octx.fill(); octx.stroke();
    const p = store.price(code);
    const dl = v === 'above' || v === 'below' ? deal(code) : null;
    // Many codes on screen (table photo): short labels, and none for pending / no-price ones
    const txt = dense
      ? (v === 'amazon' ? 'Amazon' : v === 'above' || v === 'below' ? money(p) : '')
      : v === 'amazon' ? amazonTxt(code) : v === 'pending' ? (tr.kind === 'amazon' ? 'buscando por foto…' : 'consultando…') : v === 'noprice' ? (title(code) || 'sin precio de mercado') : `${money(p)}${dl ? ` · ${signed(dl.net)}` : ''}`;
    if (!txt) { octx.globalAlpha = 1; continue; }
    octx.font = `700 ${v === 'above' ? 18 : 14}px system-ui,sans-serif`;
    const tw = octx.measureText(txt).width + 12;
    const lx = Math.min(Math.max(2, x0), overlay.clientWidth - tw - 2), ly = Math.max(26, y0);
    octx.fillStyle = col;
    octx.fillRect(lx, ly - 24, tw, 24);
    octx.fillStyle = v === 'below' || v === 'noprice' ? '#fff' : '#04140b';
    octx.fillText(txt, lx + 6, ly - 6);
    octx.globalAlpha = 1;
  }
  $('fps').textContent = scanning ? `${srcW}×${srcH} · ${perf.fps.toFixed(1)} fps · ${perf.count} cód. · ${Math.round(perf.ms)} ms · ${detector ? detector.name : ''}` : '';
  requestAnimationFrame(draw);
}

/* ---------- where is it? (pin photo + finder) ---------- */
const pinBusy = new Set();
async function makePinPhoto(code) {
  const s = store.seen.get(code);
  if (!s || s.snap || pinBusy.has(code) || !loc.hasFrame(code)) return;
  pinBusy.add(code);
  try { store.setSnap(code, await loc.composePin(code, `Mesa ${s.table || 1} · ${money(store.price(code))}`)); } catch (e) { console.warn(e); }
  pinBusy.delete(code);
}

const finder = { code: '', lastSeen: 0 };
function startFinder(code) {
  finder.code = code; finder.lastSeen = 0;
  const r = store.codes.get(code), s = store.seen.get(code);
  const title = (r && r.result && r.result.title) || code;
  $('finderTxt').textContent = `Mesa ${(s && s.table) || 1} · ${money(store.price(code))} · ${title}`;
  $('finderSnap').hidden = !(s && s.snap);
  if (s && s.snap) $('finderSnap').src = s.snap;
  $('finder').hidden = false;
  document.querySelector('#tabs button[data-view=scanView]').click();
  if (!scanning && !still) startCamera();
}
function stopFinder() { finder.code = ''; $('finder').hidden = true; }
function finderSeen(now) {
  if (now - finder.lastSeen > 1500) { // reappeared
    beep();
    if (store.settings.vibrate && navigator.vibrate) navigator.vibrate([150, 60, 150]);
  }
  finder.lastSeen = now;
}
function drawFinderRing(pts, now) {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const base = Math.max(50, (Math.max(...xs) - Math.min(...xs)) * 0.8);
  const k = (now % 1000) / 1000;
  octx.save();
  octx.strokeStyle = '#19e07a';
  for (const ph of [0, 0.5]) {
    const t = (k + ph) % 1;
    octx.globalAlpha = 1 - t; octx.lineWidth = 6;
    octx.beginPath(); octx.arc(cx, cy, base + t * 70, 0, Math.PI * 2); octx.stroke();
  }
  // Target partly off-screen: arrow on the edge pointing at it
  const W = overlay.clientWidth, H = overlay.clientHeight, m = 46;
  const ex = Math.min(W - m, Math.max(m, cx)), ey = Math.min(H - 150, Math.max(170, cy));
  if (Math.abs(ex - cx) > 20 || Math.abs(ey - cy) > 20) {
    const a = Math.atan2(cy - ey, cx - ex);
    octx.globalAlpha = 1; octx.fillStyle = '#19e07a'; octx.strokeStyle = '#04140b'; octx.lineWidth = 3;
    octx.save(); octx.translate(ex, ey); octx.rotate(a);
    octx.beginPath(); octx.moveTo(30, 0); octx.lineTo(-18, -24); octx.lineTo(-8, 0); octx.lineTo(-18, 24); octx.closePath();
    octx.fill(); octx.stroke(); octx.restore();
  }
  octx.globalAlpha = 1; octx.font = '800 20px system-ui,sans-serif'; octx.fillStyle = '#19e07a';
  const t = '¡ACÁ ESTÁ!'; const tw = octx.measureText(t).width;
  octx.fillText(t, Math.min(W - tw - 8, Math.max(8, cx - tw / 2)), Math.min(H - 140, Math.max(200, cy + base + 34)));
  octx.restore();
}
$('finderStop').addEventListener('click', e => { e.stopPropagation(); stopFinder(); });
$('finderSnap').addEventListener('click', e => { e.stopPropagation(); $('viewImg').src = $('finderSnap').src; $('viewer').showModal(); });
$('viewer').addEventListener('click', () => $('viewer').close());

/* ---------- alerts ---------- */
let actx = null;
function beep() {
  if (!store.settings.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = 'square'; o.frequency.value = 1320;
    g.gain.setValueAtTime(0.0001, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, actx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.16);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.17);
  } catch {}
}
store.addEventListener('hit', e => {
  makePinPhoto(e.detail.code);
  // the assistant announces it (voice, or flash + vibration in silent mode); the beep only when it talks
  if (!(store.settings.asst && store.settings.asst.mode === 'silent')) beep();
});

/* ---------- camera start ---------- */
async function startCamera() {
  $('camMsg').hidden = true;
  still = null; fit = 'cover'; $('video').style.display = '';
  if ($('stillImg')) $('stillImg').hidden = true;
  $('btnLive').hidden = true; $('btnPhoto').hidden = false; tracks.clear();
  try {
    if (actx && actx.state === 'suspended') actx.resume();
    else if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
    const [info] = await Promise.all([cam.start({ hiRes: store.settings.hiRes }), ensureDetector()]);
    srcW = info.width; srcH = info.height;
    $('btnTorch').hidden = !info.torch;
    if (info.zoom) {
      const z = $('zoom');
      z.min = info.zoom.min; z.max = Math.min(info.zoom.max, 10); z.step = info.zoom.step; z.value = info.zoom.value;
      $('zoomVal').textContent = Number(z.value).toFixed(1) + '×';
      $('zoomBox').hidden = false;
    }
    $('about').textContent = `SuperValeBins ${VERSION} · cámara ${info.width}×${info.height} · detector ${detector.name}`;
    wakeLock();
    if (!scanning) { scanning = true; loop(); }
  } catch (e) {
    $('camMsg').hidden = false;
    showBanner(e && e.name === 'NotAllowedError' ? 'Permiso de cámara denegado. Habilitalo en los ajustes del navegador para este sitio.' : `No se pudo abrir la cámara: ${e.message || e}`, '', 60000);
  }
}

let lock = null;
async function wakeLock() {
  try { if ('wakeLock' in navigator && !lock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && scanning) wakeLock(); });

$('btnStart').addEventListener('click', startCamera);
$('btnTorch').addEventListener('click', async () => {
  const ok = await cam.setTorch(!cam.torchOn);
  if (ok) $('btnTorch').classList.toggle('on', cam.torchOn);
});
$('zoom').addEventListener('input', e => { $('zoomVal').textContent = Number(e.target.value).toFixed(1) + '×'; cam.setZoom(Number(e.target.value)); });
$('scanView').addEventListener('click', e => {
  if (!scanning || still || e.target.closest('#camCtl,#camMsg')) return;
  const r = overlay.getBoundingClientRect();
  const cx = e.clientX - r.left, cy = e.clientY - r.top;
  const s = Math.max(r.width / srcW, r.height / srcH);
  const x = (cx - (r.width - srcW * s) / 2) / s / srcW, y = (cy - (r.height - srcH * s) / 2) / s / srcH;
  cam.focusAt(Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)));
  const ring = $('focusRing');
  ring.style.left = cx + 'px'; ring.style.top = cy + 'px';
  ring.classList.add('show'); setTimeout(() => ring.classList.remove('show'), 900);
});

/* ---------- table photo: full-resolution still, decoded in overlapping tiles ---------- */
// A phone photo (12-48 MP, no motion blur, better processing) holds far more detail than a video frame,
// so one photo can cover a much larger part of a table. Tiles keep every canvas small (iOS memory limits).
async function detectTiled(bmp, onProgress) {
  const W = bmp.width, H = bmp.height, T = 2048, OV = 640, step = T - OV;
  const tiles = [];
  for (let y = 0; ; y += step) { for (let x = 0; ; x += step) { tiles.push([x, y, Math.min(T, W - x), Math.min(T, H - y)]); if (x + T >= W) break; } if (y + T >= H) break; }
  const out = new Map(), reads = new Map();
  const add = r => { const k = r.text; reads.set(k, (reads.get(k) || 0) + 1); if (!out.has(k)) out.set(k, r); };
  // one downscaled pass for big codes, then the tiles at full resolution for the small/far ones
  (await detector.detect(bmp, W, H, { maxSide: 2048 })).forEach(add);
  for (let i = 0; i < tiles.length; i++) {
    const [x, y, w, h] = tiles[i];
    onProgress && onProgress(i + 1, tiles.length);
    if (w < 64 || h < 64) continue;
    const tile = await createImageBitmap(bmp, x, y, w, h);
    const res = await detector.detect(tile, w, h, { maxSide: T });
    tile.close && tile.close();
    for (const r of res) add({ ...r, points: r.points.map(p => ({ x: p.x + x, y: p.y + y })) });
  }
  // A photo gives one look at each code, and a smudged barcode can decode as a DIFFERENT valid code (a real,
  // unrelated product). Codes read only once are re-read from a crop around them, at two sizes; a misread
  // rarely repeats, so only codes that read the same again are kept.
  const keep = [];
  for (const [k, r] of out) {
    if (reads.get(k) >= 2) { keep.push(r); continue; }
    if (await confirmRead(bmp, r)) keep.push(r);
    else perf.dropped = (perf.dropped || 0) + 1;
  }
  return keep;
}
async function confirmRead(bmp, r) {
  const xs = r.points.map(p => p.x), ys = r.points.map(p => p.y);
  const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
  const pad = Math.max(48, 0.4 * Math.max(bw, bh));
  const x = Math.max(0, Math.floor(Math.min(...xs) - pad)), y = Math.max(0, Math.floor(Math.min(...ys) - pad));
  const w = Math.min(bmp.width - x, Math.ceil(bw + 2 * pad)), h = Math.min(bmp.height - y, Math.ceil(bh + 2 * pad));
  if (w < 16 || h < 16) return false;
  try {
    const crop = await createImageBitmap(bmp, x, y, w, h);
    for (const maxSide of [Math.max(w, h), Math.round(Math.max(w, h) * 0.75)]) {
      const res = await detector.detect(crop, w, h, { maxSide });
      if (res.some(q => q.text === r.text)) { crop.close && crop.close(); return true; }
    }
    crop.close && crop.close();
  } catch (e) { console.warn('confirm', e); }
  return false;
}
async function analyzePhoto(file) {
  if (!file) return;
  scanning = false; cam.stop();
  await ensureDetector();
  $('camMsg').hidden = true;
  const v = $('video'); v.srcObject = null; v.style.display = 'none';
  let img = $('stillImg');
  if (!img) { img = document.createElement('img'); img.id = 'stillImg'; img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000'; $('scanView').insertBefore(img, overlay); }
  img.hidden = false;
  if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
  img.dataset.url = URL.createObjectURL(file); img.src = img.dataset.url;
  const bmp = await createImageBitmap(file);
  if (still && still.close) still.close();
  still = bmp; fit = 'contain'; srcW = bmp.width; srcH = bmp.height; tracks.clear();
  $('btnLive').hidden = false; $('btnPhoto').hidden = false;
  showBanner(`Analizando foto ${bmp.width}×${bmp.height}…`, 'warn');
  const t0 = performance.now();
  const res = await detectTiled(bmp, (i, n) => showBanner(`Analizando foto ${bmp.width}×${bmp.height}… ${Math.round(i / n * 100)}%`, 'warn'));
  const found = await scanOnce(bmp, bmp.width, bmp.height, { single: true, found: res });
  perf.photoSeq = (perf.photoSeq || 0) + 1;
  perf.lastPhoto = { w: bmp.width, h: bmp.height, codes: found.length, ms: Math.round(performance.now() - t0) };
  showBanner(found.length ? `Foto: ${found.length} código(s) encontrados. Tocá + para pasar a la mesa siguiente.` : 'Foto: no encontré códigos. Acercate un poco más o sacá la foto más de frente.', 'warn', 6000);
}
$('fileTest').addEventListener('change', e => analyzePhoto(e.target.files[0]));
$('photoIn').addEventListener('change', e => { analyzePhoto(e.target.files[0]); e.target.value = ''; });
$('btnLive').addEventListener('click', () => startCamera());

/* ---------- tabs ---------- */
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === b.dataset.view));
  if (b.dataset.view === 'findView') renderFindings();
}));

/* ---------- findings ---------- */
// "Conviene?": eBay median minus eBay fees minus what you pay (box/table price). Shipping not included.
function deal(code) {
  const s = store.seen.get(code);
  const price = store.price(code);
  const paid = s && s.boxPrice != null && s.boxPrice !== '' ? Number(s.boxPrice) : parseFloat(store.settings.unitCost);
  if (price == null || !isFinite(paid)) return null;
  const fee = price * (Number(store.settings.feePct) || 0) / 100 + (Number(store.settings.feeFixed) || 0);
  const net = Math.round((price - fee - paid) * 100) / 100;
  return { paid, fee: Math.round(fee * 100) / 100, net, ok: net >= (Number(store.settings.minProfit) || 0), pct: paid > 0 ? Math.round(net / paid * 100) : null };
}
const signed = v => (v >= 0 ? '+' : '−') + money(Math.abs(v));
function renderFindings() {
  // don't rebuild the list while you are typing a box price in it
  if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#list')) return;
  const all = $('showAll').checked;
  const items = store.findings({ all });
  const byTable = store.settings.sortBy === 'table';
  let lastTable = null;
  $('list').innerHTML = items.map(({ sighting: s, rec, verdict }) => {
    const tb = s.table || 1;
    const hdr = byTable && tb !== lastTable ? `<li class="hdr">Mesa ${tb}</li>` : '';
    lastTable = tb;
    const r = (rec && rec.result) || {};
    const t = new Date(s.firstSeen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const x = r.extra || {}, eb = x.ebay || null;
    const price = store.price(s.code);
    const d = deal(s.code);
    const byImg = !!x.byPhoto, byLbl = !!x.byLabel;
    const ebLine = eb ? (eb.count ? `${eb.count} publicaci${eb.count === 1 ? 'ón nueva' : 'ones nuevas'} · ${money(eb.min)}–${money(eb.max)}${eb.count < 3 ? ' · pocos datos' : ''}`
      : `sin publicaciones nuevas${eb.otherMedian != null ? ` · otros estados ${money(eb.otherMedian)} (${eb.otherCount})` : ''}`) : '';
    const sp = rankSpeed(x.rank);
    const rankTxt = x.rank ? `<span class="rk ${sp.cls}">#${Number(x.rank).toLocaleString('es')}${x.category ? ' en ' + esc(x.category) : ''} · ${sp.label}</span>` : '';
    const img = r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<img alt="">';
    const ebayUrl = (r.url && r.url.includes('ebay.com')) ? r.url : `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(s.code)}&LH_BIN=1&LH_ItemCondition=1000`;
    return `${hdr}<li class="${verdict}${s.dismissed ? ' dis' : ''}">${img}
      <div><div class="lbl">Precio de mercado <small>${byImg ? '(identificado por foto)' : byLbl ? '(por el nombre de la etiqueta)' : '(reventa, nuevos)'}</small></div>
      <div class="p">${verdict === 'pending' ? '…' : money(price)}</div><div class="t">${byLbl ? `Leí en la etiqueta: «${esc(x.labelText)}»` : esc(r.title || (s.kind === 'amazon' ? 'Etiqueta de Amazon (no pude leer el nombre)' : 'Sin datos'))}</div>
      ${ebLine ? `<div class="m">${esc(ebLine)}</div>` : ''}${rankTxt ? `<div class="m">${rankTxt}</div>` : ''}
      <div class="m"><span class="tb">Mesa ${tb}</span>${esc(s.label)} ${esc(s.code)} · ${t}</div></div>
      <div class="a">${s.kind === 'photo' ? '' : `<button class="find" data-code="${esc(s.code)}">Buscar</button>`}<a href="${esc(ebayUrl)}" target="_blank" rel="noopener">eBay ↗</a>
      <a href="https://www.amazon.com/s?k=${encodeURIComponent(s.code)}" target="_blank" rel="noopener">Amazon ↗</a>
      <button class="x" data-code="${esc(s.code)}">${s.dismissed ? 'Restaurar' : 'Descartar'}</button></div>
      <div class="cmp"><label>Precio en caja/mesa <span class="money sm"><b>$</b><input class="box" data-code="${esc(s.code)}" type="number" inputmode="decimal" min="0" step="0.25" value="${s.boxPrice ?? ''}" placeholder="${esc(store.settings.unitCost || '—')}"></span></label>
      ${d ? `<div class="deal ${d.ok ? 'ok' : 'no'}"><b>${d.ok ? 'Conviene ✓' : 'No conviene ✗'}</b> ganancia est. ${signed(d.net)}${d.pct != null ? ` (${d.pct}%)` : ''}<small>mercado ${money(price)} − comisión ${money(d.fee)} − caja ${money(d.paid)} · sin envío</small></div>`
        : `<div class="deal"><small>${price == null ? 'Sin precio de mercado para comparar' : 'Poné el precio de la caja/mesa para ver si conviene'}</small></div>`}</div>
      ${s.snap ? `<button class="snap" data-code="${esc(s.code)}" aria-label="Ver foto del lugar"><img src="${s.snap}" alt="Foto de la mesa con el producto marcado"></button>` : ''}</li>`;
  }).join('');
  $('empty').hidden = items.length > 0;
}
$('list').addEventListener('change', e => {
  const inp = e.target.closest('input.box');
  if (!inp) return;
  store.setBoxPrice(inp.dataset.code, inp.value);
  inp.blur();
  renderFindings();
});
$('list').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.closest('input.box')) e.target.blur(); });
$('list').addEventListener('click', e => {
  const sn = e.target.closest('button.snap');
  if (sn) { const s = store.seen.get(sn.dataset.code); if (s && s.snap) { $('viewImg').src = s.snap; $('viewer').showModal(); } return; }
  const fb = e.target.closest('button.find');
  if (fb) { startFinder(fb.dataset.code); return; }
  const b = e.target.closest('button.x');
  if (!b) return;
  const s = store.seen.get(b.dataset.code);
  store.dismiss(b.dataset.code, !(s && s.dismissed));
});
// "¿Qué es esto?": loose product without box or barcode -> photo -> similar listings -> she picks -> price by name
async function photoToJpeg(file, max = 800) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
  return c.toDataURL('image/jpeg', 0.85);
}
let whatSnap = '';
$('whatIn').addEventListener('change', async () => {
  const file = $('whatIn').files[0]; $('whatIn').value = '';
  if (!file) return;
  const dlg = $('whatDlg');
  $('whatList').innerHTML = ''; $('whatResult').hidden = true; $('whatClose').hidden = true; $('whatNone').hidden = false; $('whatNone').textContent = 'Ninguno es';
  $('whatMsg').textContent = 'Buscando productos parecidos…';
  try { whatSnap = await photoToJpeg(file); } catch { showBanner('No pude leer esa foto', 'err', 4000); return; }
  $('whatImg').src = whatSnap;
  dlg.showModal();
  let matches = [];
  try { matches = await store.identifyByPhoto(whatSnap); } catch (e) { $('whatMsg').textContent = `No pude buscar: ${e.message}`; return; }
  if (!matches.length) { $('whatMsg').textContent = 'No encontré nada parecido. Probá con otra foto: el producto solo, de frente y con buena luz.'; $('whatNone').textContent = 'Cerrar'; return; }
  $('whatMsg').textContent = 'Por la foto no es exacto: tocá el que sea igual al tuyo.';
  $('whatList').innerHTML = matches.map((m, i) => `<li><button type="button" data-i="${i}"><img src="${esc(m.image || '')}" alt="" referrerpolicy="no-referrer"><div><div class="tt">${esc(m.title)}</div><div class="pp">${money(m.price)}</div></div></button></li>`).join('');
  $('whatList').onclick = async e => {
    const b = e.target.closest('button[data-i]'); if (!b) return;
    const m = matches[Number(b.dataset.i)];
    $('whatList').innerHTML = ''; $('whatNone').hidden = true;
    $('whatMsg').textContent = `Buscando el precio de mercado de «${m.title}»…`;
    let result = null;
    try { result = await store.priceByName(m.title); } catch (err) { console.warn(err); }
    if (!result || result.status !== 'found') result = { status: 'found', price: m.price, image: m.image, url: m.url, extra: { ebay: { median: m.price, count: 1, min: m.price, max: m.price } } };
    const code = store.addPhotoFinding({ title: m.title, result: { ...result, image: m.image || result.image }, snap: whatSnap });
    const eb = (result.extra && result.extra.ebay) || {};
    $('whatMsg').textContent = m.title;
    $('whatResult').innerHTML = `Precio de mercado aprox.<b>${money(store.price(code))}</b><small>${eb.count > 1 ? `${eb.count} publicaciones nuevas parecidas · ${money(eb.min)}–${money(eb.max)}` : 'precio de esa publicación'} · guardado en Hallazgos</small>`;
    $('whatResult').hidden = false; $('whatClose').hidden = false;
    assistant.announce(code);
  };
});
$('whatNone').addEventListener('click', () => $('whatDlg').close());
$('whatClose').addEventListener('click', () => $('whatDlg').close());
$('showAll').addEventListener('change', renderFindings);
$('sortBy').value = store.settings.sortBy || 'price';
$('sortBy').addEventListener('change', e => { store.saveSettings({ sortBy: e.target.value }); renderFindings(); });

/* ---------- table counter (tables have no numbers: count them in walking order) ---------- */
function renderTable() { $('tblLbl').textContent = `Mesa ${store.settings.table || 1}`; }
function setTable(n, e) {
  e.stopPropagation();
  store.saveSettings({ table: Math.max(1, n) });
  renderTable();
  const el = $('tableCtl'); el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  if (navigator.vibrate && store.settings.vibrate) navigator.vibrate(30);
}
$('tblPlus').addEventListener('click', e => setTable((store.settings.table || 1) + 1, e));
$('tblMinus').addEventListener('click', e => setTable((store.settings.table || 1) - 1, e));
$('tableCtl').addEventListener('click', e => e.stopPropagation());
renderTable();

$('btnCsv').addEventListener('click', () => {
  const rows = [['mesa', 'codigo', 'tipo', 'titulo', 'precio_mercado', 'publicaciones_nuevas', 'precio_min', 'precio_max', 'otros_estados_mediana',
    'precio_caja', 'comision_ebay', 'ganancia_estimada', 'conviene', 'estado', 'descartado', 'hora', 'link_ebay', 'fuente']];
  for (const { sighting: s, rec, verdict } of store.findings({ all: true })) {
    const r = (rec && rec.result) || {};
    const eb = (r.extra && r.extra.ebay) || {}, price = store.price(s.code), d = deal(s.code);
    rows.push([s.table || 1, s.code, s.label, r.title || '', price ?? '', eb.count ?? '', eb.min ?? '', eb.max ?? '', eb.otherMedian ?? '',
      d ? d.paid : '', d ? d.fee : '', d ? d.net : '', d ? (d.ok ? 'si' : 'no') : '',
      verdict === 'above' ? 'sobre_minimo' : verdict === 'below' ? 'bajo_minimo' : verdict, s.dismissed ? 'si' : 'no',
      new Date(s.firstSeen).toLocaleString(), r.url || '', r.source || '']);
  }
  const csv = '\ufeff' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `binscan-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

/* ---------- status ---------- */
let bannerTimer = null;
function showBanner(msg, cls = '', ms = 0) {
  const b = $('banner');
  b.textContent = msg; b.className = cls; b.hidden = !msg;
  clearTimeout(bannerTimer);
  bannerTimer = ms ? setTimeout(() => { b.hidden = true; bannerTimer = null; }, ms) : null;
}
const PROV_NAMES = { mock: 'Demo', keepa: 'Keepa', upcitemdb: 'UPCitemdb', proxy: 'Mercado', auto: '…' };
let renderQueued = false;
function renderStatus() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const c = store.counters();
    $('stRead').textContent = `${c.read} leídos`;
    $('stAbove').textContent = `${c.above} sobre mín.`;
    $('stQueue').textContent = `${c.pending} en cola`;
    $('stNoPrice').textContent = `${c.noPrice} sin precio`;
    $('stProv').textContent = (store.namesOnly ? 'Nombres' : PROV_NAMES[store.settings.provider]) + (navigator.onLine === false ? ' · offline' : '');
    $('cRead').textContent = c.read; $('cDone').textContent = c.consulted; $('cAbove').textContent = c.above; $('cNo').textContent = c.noPrice;
    $('badge').textContent = c.above;
    if (store.blocked) showBanner(`${store.blocked} — tocá ⚙︎ Ajustes para corregirlo.`);
    else if (store.namesOnly && !sessionStorage.getItem('namesWarned')) { sessionStorage.setItem('namesWarned', 1); showBanner('Nombres y fotos reales. Los precios de mercado aparecen en cuanto el servidor esté listo.', 'warn', 7000); }
    else if (store.settings.provider === 'mock' && !sessionStorage.getItem('mockWarned')) { sessionStorage.setItem('mockWarned', 1); showBanner(`Modo Demo (precios de prueba)${store.demoReason ? ': ' + store.demoReason : ''}. Igual podés escanear.`, 'warn', 7000); }
    else if (store.lastError && c.pending) showBanner(store.lastError, 'warn');
    else if (!bannerTimer) showBanner('');
    if ($('findView').classList.contains('active')) renderFindings();
  });
}
store.addEventListener('change', renderStatus);
window.addEventListener('online', renderStatus);
window.addEventListener('offline', () => { store.lastError = 'Sin conexión: los códigos quedan en cola'; renderStatus(); });
setInterval(renderStatus, 2000);

/* ---------- settings ---------- */
const dlg = $('settings');
const SET_IDS = ['provider', 'proxyUrl', 'proxyToken', 'feePct', 'feeFixed', 'minProfit', 'detector', 'hiRes', 'sound', 'vibrate', 'cacheDays'];
function syncProviderBlocks() {
  dlg.querySelectorAll('[data-p]').forEach(d => { d.hidden = !d.dataset.p.split(' ').includes($('provider').value); });
}
$('btnSettings').addEventListener('click', () => {
  for (const id of SET_IDS) { const el = $(id); if (el.type === 'checkbox') el.checked = !!store.settings[id]; else el.value = store.settings[id] ?? ''; }
  if (store.settings.autoFallback) $('provider').value = 'auto';
  syncProviderBlocks(); $('testOut').textContent = '';
  dlg.showModal();
});
$('provider').addEventListener('change', syncProviderBlocks);
function readSettings() {
  const patch = {};
  for (const id of SET_IDS) { const el = $(id); patch[id] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value || 0) : el.value.trim(); }
  if (!patch.cacheDays) patch.cacheDays = 14;
  return patch;
}
dlg.addEventListener('close', async () => {
  const before = { ...store.settings };
  store.saveSettings(readSettings());
  if (scanning && (before.hiRes !== store.settings.hiRes || before.detector !== store.settings.detector)) { scanning = false; await startCamera(); }
  if (!store.blocked) showBanner('');
});
$('btnTestKey').addEventListener('click', async () => {
  const out = $('testOut');
  store.saveSettings(readSettings());
  out.textContent = 'Probando…';
  try {
    const pv = store.settings.provider === 'auto' ? 'proxy' : store.settings.provider;
    const r = await providers[pv].lookup('885909950805', store.providerOpts(pv)); // Apple TV remote UPC
    out.textContent = r.status === 'found' ? `OK ✓ (${r.title.slice(0, 40)} · ${money(r.price)})` : 'Conecta OK ✓ (código de prueba sin resultados)';
  } catch (e) { out.textContent = `Error: ${e.message}`; }
});
$('btnNewSession').addEventListener('click', async () => { await store.newSession(); renderTable(); tracks.clear(); renderFindings(); $('testOut').textContent = 'Nueva sesión iniciada.'; });
$('btnClearCache').addEventListener('click', async () => { await store.clearCache(); $('testOut').textContent = 'Caché borrada.'; });

/* ---------- diagnostics ---------- */
function diagnostics() {
  return JSON.stringify({
    app: VERSION, when: new Date().toString(), ua: navigator.userAgent,
    screen: [screen.width, screen.height, devicePixelRatio], standalone: matchMedia('(display-mode: standalone)').matches,
    detector: detector ? detector.name : null, nativeBarcodeDetector: 'BarcodeDetector' in window,
    camera: (() => { try { return cam.diag(); } catch { return null; } })(),
    perf: { fps: +perf.fps.toFixed(2), lastMs: Math.round(perf.ms), lastCount: perf.count, maxPerFrame: perf.maxPerFrame, totalDetections: perf.totalDetections, lastPhoto: perf.lastPhoto || null },
    recentReads: perf.recent.slice(-25),
    provider: store.settings.provider, server: store.settings.proxyUrl || null, blocked: store.blocked || null, lastError: store.lastError || null,
    counters: store.counters(), online: navigator.onLine
  }, null, 1);
}
$('btnDiag').addEventListener('click', () => { $('diagOut').value = diagnostics(); $('diagBox').hidden = false; });
$('btnDiagCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('diagOut').value); $('btnDiagCopy').textContent = 'Copiado ✓'; }
  catch { $('diagOut').select(); document.execCommand('copy'); $('btnDiagCopy').textContent = 'Copiado ✓'; }
});

/* ---------- boot ---------- */
bindTop();
requestAnimationFrame(draw);
store.load().then(renderStatus);
const assistant = createAssistant({
  store, deal, startFinder, showBanner, startCamera,
  setTable: n => setTable(n, { stopPropagation() {} }),
  titleOf: code => { const r = store.codes.get(code); return r && r.result && r.result.title; }
});
window.__binscan.assistant = assistant;
$('about').textContent = `SuperValeBins ${VERSION}`;
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
// If camera permission was already granted, start right away.
(async () => {
  try {
    const p = navigator.permissions && await navigator.permissions.query({ name: 'camera' });
    if (p && p.state === 'granted') startCamera();
  } catch {}
})();
