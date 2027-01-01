// Reads the product name printed on an Amazon FNSKU sticker (barcode, X00… code, title, "New").
// The X00 code itself has no public price, but the title is real text: read it (Tesseract, on the phone)
// and the market price is looked up by that name. Vendor files: web/vendor/tesseract/ (tesseract.js 6, eng).
const VENDOR = new URL('../vendor/tesseract/', import.meta.url).href;
let workerP = null;

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('no pude cargar el lector de texto')); document.head.appendChild(s); });
}
async function getWorker() {
  if (!workerP) workerP = (async () => {
    if (!window.Tesseract) await loadScript(VENDOR + 'tesseract.min.js');
    const w = await window.Tesseract.createWorker('eng', 1, {
      workerPath: VENDOR + 'worker.min.js', corePath: VENDOR, langPath: VENDOR, gzip: true, workerBlobURL: false, logger: () => {}
    });
    await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
    return w;
  })().catch(e => { workerP = null; throw e; });
  return workerP;
}
export const warmUp = () => getWorker().catch(() => {});

// Upright, enlarged picture of the sticker around a barcode. points = [TL, TR, BR, BL] of the barcode as
// decoded (so "down" is the reading direction's down, even if the product is upside down).
function render(source, cx, cy, theta, bw, s) {
  const W = Math.round(1.25 * bw * s), H = Math.round(1.05 * bw * s);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = 'high';
  g.scale(s, s); g.translate(0.625 * bw, 0.45 * bw); g.rotate(-theta); g.translate(-cx, -cy);
  g.drawImage(source, 0, 0);
  return c;
}
const luma = (d, i) => (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
// Skew left after using the barcode's angle (decoders report it only roughly): the angle at which the text
// below the barcode forms the sharpest rows of ink (projection profile), searched in ±14°.
function residualSkew(c) {
  const g = c.getContext('2d', { willReadFrequently: true });
  const W = c.width, H = c.height, y0 = Math.round(H * 0.5), d = g.getImageData(0, y0, W, H - y0).data, h = H - y0;
  const ink = [];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < W; x += 1) if (luma(d, (y * W + x) * 4) < 110) ink.push(x - W / 2, y);
  if (ink.length < 40) return 0;
  let best = 0, bestScore = -1;
  for (let deg = -14; deg <= 14; deg += 1) {
    const a = deg * Math.PI / 180, sn = Math.sin(a), cs = Math.cos(a);
    const rows = new Float32Array(h * 2 + W);
    for (let i = 0; i < ink.length; i += 2) rows[Math.round(ink[i + 1] * cs + ink[i] * sn + W / 2)]++;
    let sc = 0; for (const r of rows) sc += r * r;
    if (sc > bestScore) { bestScore = sc; best = a; }
  }
  return best;
}

// Upright, enlarged picture of the sticker around a barcode. points = [TL, TR, BR, BL] of the barcode as
// decoded (so "down" is the reading direction's down, even if the product is upside down).
export function stickerCrop(source, points, { scale = 1 } = {}) {
  const [tl, tr, br, bl] = points;
  const cx = (tl.x + tr.x + br.x + bl.x) / 4, cy = (tl.y + tr.y + br.y + bl.y) / 4;
  const ux = (tr.x - tl.x + br.x - bl.x) / 2, uy = (tr.y - tl.y + br.y - bl.y) / 2;
  const bw = Math.hypot(ux, uy);
  if (!(bw > 20)) return null;
  let theta = Math.atan2(uy, ux);
  theta -= residualSkew(render(source, cx, cy, theta, bw, 320 / bw));
  const c = render(source, cx, cy, theta, bw, Math.min(6, 1000 / bw) * scale); // barcode ~1000 px wide -> text ~25-30 px
  const g = c.getContext('2d', { willReadFrequently: true });
  // grayscale + stretch contrast (stickers are black on white; glare and shadows flatten it)
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < d.length; i += 16) { const v = luma(d, i); if (v < lo) lo = v; if (v > hi) hi = v; }
  const k = 255 / Math.max(40, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const v = (luma(d, i) - lo) * k; d[i] = d[i + 1] = d[i + 2] = v < 0 ? 0 : v > 255 ? 255 : v; }
  g.putImageData(img, 0, 0);
  return { canvas: c, barcodePx: bw };
}

// Title out of the OCR text: drop the X00 line, "New/Used…", barcode noise; keep the real words.
export function parseTitle(text, code = '') {
  const core = code.replace(/^X00/i, '').slice(0, 5).toUpperCase();
  const lines = String(text || '').split('\n').map(l => l.replace(/[|_~`^{}\[\]<>\\]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const good = [];
  for (const l of lines) {
    if (/X0\w{5,}|LPN\w{5,}/i.test(l) || (core && l.toUpperCase().replace(/\s/g, '').includes(core))) continue;
    if (/^(new|used|nuevo|like new|acceptable|good|very good)\b.{0,12}$/i.test(l)) continue;
    const words = l.split(' ').filter(w => /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’&-]{2,}[.,]?$/.test(w));
    const letters = (l.match(/[A-Za-zÀ-ÿ]/g) || []).length;
    if (words.length < 1 || letters / l.length < 0.6) { if (good.length) break; continue; } // noise ends the title
    good.push(l);
    if (good.length === 2) break; // Amazon prints at most two lines of title
  }
  const title = good.join(' ').replace(/\s*(\.\.\.|…)\s*$/, '').replace(/\s+(new|used)$/i, '').trim();
  const words = title.split(' ').filter(w => /[A-Za-zÀ-ÿ]{3,}/.test(w));
  return words.length >= 2 ? title : '';
}

// -> { title, confidence, raw } ('' title when nothing readable)
export async function readSticker(crop, code) {
  const w = await getWorker();
  const { data } = await w.recognize(crop.canvas);
  const title = parseTitle(data.text, code);
  return { title: data.confidence >= 50 ? title : '', confidence: Math.round(data.confidence || 0), raw: data.text };
}
