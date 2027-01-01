// Synthetic Amazon FNSKU stickers (barcode + X00 code + product title + "New") on product boxes, at a few
// distances and angles, to test reading the product name printed on the sticker. Output: test/out/labels-*.png
// + labels.json. Usage: node test/make-labels.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/full';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = fileURLToPath(new URL('./out/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });
prepareZXingModule({ overrides: { wasmBinary: (await readFile(require.resolve('zxing-wasm/full/zxing_full.wasm'))).buffer } });

export const TITLES = [
  'Shatterproof Christmas Ball Ornaments 24 Pack Red',
  'Wireless Earbuds Bluetooth 5.3 Headphones with Charging Case',
  'Stainless Steel Insulated Water Bottle 32 oz',
  'LED Strip Lights 50ft Color Changing with Remote',
  'Silicone Baking Mat Set of 3 Non Stick',
  'Portable Tire Inflator Air Compressor 150 PSI'
];
let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const alnum = n => Array.from({ length: n }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'[Math.floor(rnd() * 34)]).join('');
const fix = svg => svg.replace(/^[\s\S]*?<svg width="(\d+)" height="(\d+)"/, (m, w, h) => `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"`);

const labels = [];
for (const title of TITLES) {
  const code = 'X00' + alnum(7);
  labels.push({ code, title, svg: fix((await writeBarcode(code, { format: 'Code128', withHRT: false, withQuietZones: true, scale: 2 })).svg) });
}
const colors = ['#b5523b', '#2f6db3', '#d9b43a', '#6a3fa0', '#3d8a5a', '#c7743a'];
// One sticker: 2.6" x 1" (the common 30-up FNSKU label), title truncated to 2 lines like Amazon prints it
const sticker = (l, wpx) => `<div class="st" style="width:${wpx}px;height:${wpx / 2.6}px;font-size:${wpx / 24}px">
  <div class="bc">${l.svg}</div><div class="fn">${l.code}</div><div class="tt">${l.title}</div><div class="nw">New</div></div>`;

async function scene(name, { w, h, cols, stickerW, rot = 0, blur = 0 }) {
  const rows = Math.ceil(labels.length / cols);
  const boxW = w / cols, boxH = h / rows;
  const html = `<html><body style="margin:0;width:${w}px;height:${h}px;background:#5a3b22;overflow:hidden;font-family:Arial,Helvetica,sans-serif">
  <style>.box{position:absolute;border-radius:6px;box-shadow:0 6px 14px rgba(0,0,0,.5)}
  .st{position:absolute;background:#fff;color:#000;padding:2% 4%;box-sizing:border-box;display:flex;flex-direction:column;align-items:center}
  .bc{width:92%;height:44%}.bc svg{width:100%;height:100%}.fn{font-size:1em;margin-top:1%}
  .tt{font-size:1em;line-height:1.15;text-align:center;max-height:2.3em;overflow:hidden;margin-top:1%}.nw{font-size:.95em;margin-top:1%}</style>
  ${labels.map((l, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    const x = c * boxW + boxW * 0.08, y = r * boxH + boxH * 0.08, bw = boxW * 0.84, bh = boxH * 0.84;
    const a = rot ? (i % 2 ? rot : -rot) : 0;
    return `<div class="box" style="left:${x}px;top:${y}px;width:${bw}px;height:${bh}px;background:${colors[i % colors.length]};transform:rotate(${a / 3}deg)">
      <div style="position:absolute;left:${(bw - stickerW) / 2}px;top:${(bh - stickerW / 2.6) / 2}px;transform:rotate(${a}deg)">${sticker(l, stickerW)}</div></div>`;
  }).join('')}
  </body></html>`;
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.setContent(html);
  if (blur) await p.addStyleTag({ content: `body{filter:blur(${blur}px)}` });
  await p.screenshot({ path: OUT + `labels-${name}.png` });
  await b.close();
  return { name, file: `labels-${name}.png`, stickerW, labels: labels.map(({ code, title }) => ({ code, title })) };
}

const scenes = [
  await scene('close', { w: 1920, h: 1440, cols: 3, stickerW: 480 }),
  await scene('mid', { w: 3000, h: 2000, cols: 3, stickerW: 420, rot: 6 }),
  await scene('far', { w: 4000, h: 3000, cols: 3, stickerW: 330, rot: 4, blur: 0.6 })
];
fs.writeFileSync(OUT + 'labels.json', JSON.stringify(scenes, null, 1));
console.log(scenes.map(s => `${s.name}: ${s.labels.length} stickers, ${s.stickerW}px wide`).join('\n'));
