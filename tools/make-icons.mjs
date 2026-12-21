// Renders the PWA icons with the preinstalled Chromium (Playwright).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { fileURLToPath } from 'node:url';
const out = fileURLToPath(new URL('../web/icons/', import.meta.url));
const svg = (pad) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#0b0f0d"/>
<g transform="translate(${pad} ${pad}) scale(${(512 - 2 * pad) / 512})">
<rect x="56" y="96" width="400" height="320" rx="40" fill="none" stroke="#19e07a" stroke-width="28"/>
${[96,130,150,190,214,250,280,300,340,364,392].map((x,i)=>`<rect x="${x}" y="156" width="${i%3?12:22}" height="200" fill="#eef3f0"/>`).join('')}
<rect x="30" y="246" width="452" height="20" fill="#19e07a"/>
<path transform="translate(380 40) scale(4.2)" d="M12 21s-7.5-4.6-9.6-9.1C1 8.6 3 5 6.5 5c2 0 3.4 1.1 4.2 2.4h2.6C14.1 6.1 15.5 5 17.5 5 21 5 23 8.6 21.6 11.9 19.5 16.4 12 21 12 21z" fill="#ff5fa2" stroke="#0b0f0d" stroke-width="1.2"/></g></svg>`;
const b = await chromium.launch();
const p = await b.newPage();
for (const [name, size, pad] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['icon-512-maskable.png', 512, 60]]) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<style>body{margin:0}</style><img style="width:${size}px;height:${size}px;display:block" src="data:image/svg+xml;base64,${Buffer.from(svg(pad)).toString('base64')}">`);
  await p.screenshot({ path: out + name });
}
await b.close();
