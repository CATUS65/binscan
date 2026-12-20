// Generates synthetic "Super Bins" table photos: many product boxes, each with a UPC/EAN/ISBN label,
// plus Amazon FNSKU (X00…) and LPN stickers. Output: test/out/*.png + expected.json + a pan video (MJPEG).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/full';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });

const wasmPath = require.resolve('zxing-wasm/full/zxing_full.wasm');
prepareZXingModule({ overrides: { wasmBinary: (await readFile(wasmPath)).buffer } });

let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const digits = n => Array.from({ length: n }, () => Math.floor(rnd() * 10)).join('');
function withCheck(body) {
  const a = body.split('').map(Number).reverse();
  const s = a.reduce((t, d, i) => t + d * (i % 2 === 0 ? 3 : 1), 0);
  return body + ((10 - (s % 10)) % 10);
}
const alnum = n => Array.from({ length: n }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'[Math.floor(rnd() * 34)]).join('');

function makeItems(n) {
  const items = [];
  for (let i = 0; i < n; i++) {
    const k = i % 10;
    if (k <= 4) items.push({ format: 'UPC-A', text: withCheck('0' + digits(10)), expect: null });
    else if (k <= 6) items.push({ format: 'EAN-13', text: withCheck('4' + digits(11)) });
    else if (k === 7) items.push({ format: 'EAN-13', text: withCheck('978' + digits(9)) }); // ISBN
    else if (k === 8) items.push({ format: 'EAN-8', text: withCheck(digits(7)) });
    else items.push({ format: 'UPC-E', text: '0' + withCheck(digits(6)).slice(0, 6) + '0' }); // fixed below
  }
  return items;
}

function fixSvg(svg) {
  // add a viewBox so the symbol scales instead of being clipped
  return svg.replace(/^[\s\S]*?<svg width="(\d+)" height="(\d+)"/, (m, w, h) => `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet"`);
}
async function svgFor(item) {
  let r = await writeBarcode(item.text, { format: item.format, withHRT: true, withQuietZones: true, scale: 3 });
  if (r.error && item.format === 'UPC-E') {
    // let the writer compute a valid UPC-E check digit by trying all 10
    for (let c = 0; c < 10 && r.error; c++) { item.text = item.text.slice(0, 7) + c; r = await writeBarcode(item.text, { format: 'UPC-E', withHRT: true, withQuietZones: true, scale: 3 }); }
  }
  if (r.error) throw new Error(`${item.format} ${item.text}: ${r.error}`);
  return fixSvg(r.svg);
}

async function buildScene(name, { w, h, cols, rows, amazon = 3, lpn = 1, blur = 0, tilt = 0 }) {
  const items = makeItems(cols * rows);
  for (const it of items) it.svg = await svgFor(it);
  const amz = [];
  for (let i = 0; i < amazon; i++) { const t = 'X00' + alnum(7); amz.push({ format: 'Code128', text: t, svg: fixSvg((await writeBarcode(t, { format: 'Code128', withHRT: true, scale: 2 })).svg) }); }
  for (let i = 0; i < lpn; i++) { const t = 'LPN' + alnum(10); amz.push({ format: 'Code128', text: t, svg: fixSvg((await writeBarcode(t, { format: 'Code128', withHRT: true, scale: 2 })).svg) }); }
  const colors = ['#c8a06a', '#b9895a', '#3d6fb6', '#d84b3a', '#2d8a5b', '#e0c84a', '#7c4fb0', '#e67e22', '#5a6b7a', '#a0522d'];
  const cw = w / cols, ch = h / rows;
  const boxes = items.map((it, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    const rot = (rnd() - 0.5) * 36;
    const bw = cw * (0.72 + rnd() * 0.2), bh = ch * (0.72 + rnd() * 0.2);
    const lw = Math.min(bw * 0.8, 150 + rnd() * 60);
    const a = amz[i] && i < amz.length ? amz[i] : null;
    return `<div class="box" style="left:${c * cw + (cw - bw) / 2}px;top:${r * ch + (ch - bh) / 2}px;width:${bw}px;height:${bh}px;background:${colors[i % colors.length]};transform:rotate(${rot}deg)">
      <div class="brand">${['ACME', 'Nimbus', 'Kora', 'Volt', 'Hearth'][i % 5]}</div>
      <div class="lbl" style="width:${lw}px">${it.svg}</div>
      ${a ? `<div class="amz" style="width:${Math.min(bw * 0.8, 300)}px">${a.svg}</div>` : ''}</div>`;
  }).join('');
  const html = `<!doctype html><style>
    body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:repeating-linear-gradient(90deg,#6b4f36 0 60px,#5d432c 60px 120px);perspective:1800px}
    .table{position:absolute;inset:0;transform:rotateX(${tilt}deg);transform-origin:50% 100%;filter:blur(${blur}px)}
    .box{position:absolute;border-radius:6px;box-shadow:0 8px 16px rgba(0,0,0,.5);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px}
    .brand{font:900 26px sans-serif;color:rgba(255,255,255,.75)}
    .lbl{background:#fff;padding:6px}.lbl svg,.amz svg{width:100%;height:auto;display:block}
    .amz{position:absolute;right:5%;bottom:3%;background:#fff;padding:3px;transform:rotate(${(rnd() - .5) * 10}deg)}
    .box{justify-content:flex-start;padding-top:4%}
  </style><div class="table">${boxes}</div>`;
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.setContent(html);
  await p.screenshot({ path: OUT + name + '.png' });
  await b.close();
  const amzUsed = amz.slice(0, Math.min(amz.length, items.length));
  return { name, file: name + '.png', products: items.map(({ format, text }) => ({ format, text })), amazon: amzUsed.map(({ text }) => text) };
}

const scenes = [
  await buildScene('grid-12', { w: 1920, h: 1080, cols: 4, rows: 3 }),
  await buildScene('grid-20-tilt', { w: 1920, h: 1080, cols: 5, rows: 4, tilt: 18, blur: 0.4, amazon: 2, lpn: 1 }),
  await buildScene('wide-24', { w: 2880, h: 1620, cols: 6, rows: 4, amazon: 3, lpn: 1 })
];
fs.writeFileSync(OUT + 'expected.json', JSON.stringify(scenes, null, 1));

// Pan video over the wide scene for the fake camera (MJPEG, 1920x1080, 15 fps, 8 s, back and forth)
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', OUT + 'wide-24.png', '-t', '8', '-r', '15',
  '-vf', "crop=1920:1080:'(iw-1920)/2*(1+sin(t*0.8))':'(ih-1080)/2*(1+cos(t*0.6))',format=yuvj420p", '-q:v', '3', OUT + 'pan.mjpeg']);
console.log(scenes.map(s => `${s.name}: ${s.products.length} product + ${s.amazon.length} amazon`).join('\n'));
