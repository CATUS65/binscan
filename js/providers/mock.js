// Fake data for testing without an API key. Deterministic per code.
export const id = 'mock';

const NAMES = ['Auriculares Bluetooth', 'Licuadora 600W', 'Juego de sábanas Queen', 'Cargador USB-C 65W', 'Lámpara LED de escritorio',
  'Set de cuchillos', 'Mochila para laptop', 'Smartwatch deportivo', 'Freidora de aire 5L', 'Teclado mecánico', 'Taza térmica',
  'Cámara de seguridad WiFi', 'Aspiradora de mano', 'Parlante portátil', 'Organizador de cocina'];

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

export async function lookup(code, { delayMs = 250 } = {}) {
  const h = hash(code);
  await new Promise(r => setTimeout(r, delayMs + (h % 400)));
  if (h % 11 === 0) return { status: 'notfound', price: null, title: '', brand: '', image: '', asin: '', url: '', source: id };
  const price = Math.round(((h % 9000) / 100 + 3) * 100) / 100; // 3.00 .. 93.00 (90-day average)
  const rank = 1000 + (h % 600000);
  const name = NAMES[h % NAMES.length];
  const hue = h % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="hsl(${hue},55%,45%)"/><text x="48" y="58" font-size="30" font-family="sans-serif" text-anchor="middle" fill="#fff">${name[0]}</text></svg>`;
  const n = 3 + (h % 30), lo = Math.round(price * 0.7 * 100) / 100, hi = Math.round(price * 1.45 * 100) / 100;
  return {
    status: 'found', price, title: `${name} (demo)`, brand: 'Demo', image: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg),
    asin: '', url: `https://www.ebay.com/sch/i.html?_nkw=${code}&LH_BIN=1&LH_ItemCondition=1000`, source: id,
    extra: { mock: true, ebay: { median: price, count: n, total: n, min: lo, max: hi } }
  };
}

// Demo answer for a photo search (Amazon-sticker items)
export async function byImage(code) {
  await new Promise(r => setTimeout(r, 300));
  let h = 0; for (const c of String(code)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const price = Math.round((15 + (h % 9000) / 100) * 100) / 100;
  return { status: 'found', price, title: `Producto parecido (demo) ${String(code).slice(-4)}`, brand: '', image: '', asin: '', url: '', source: 'mock-image',
    extra: { byImage: true, ebay: { median: price, count: 12, total: 40, min: Math.round(price * 0.6), max: Math.round(price * 1.5), condition: 'new' },
      matches: ['Adorno navideño esfera de vidrio (demo)', 'Set de 6 bolas para árbol (demo)', 'Figura decorativa (demo)', 'Lámpara de mesa (demo)'].map((t, i) => ({ title: t, price: Math.round(price * (1 - i * 0.15)), image: '', url: '' })) } };
}
export async function byName(q) {
  await new Promise(r => setTimeout(r, 200));
  let h = 0; for (const c of String(q)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const price = Math.round((12 + (h % 6000) / 100) * 100) / 100;
  return { status: 'found', price, title: q, image: '', url: '', source: 'mock-name', extra: { byName: true, query: q, ebay: { median: price, count: 20, total: 60, min: Math.round(price * 0.7), max: Math.round(price * 1.4), condition: 'new' } } };
}
