// Fake data for testing without an API key. Deterministic per code.
import { amazonUrl } from './common.js';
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
  const current = Math.round(price * (0.8 + (h % 41) / 100) * 100) / 100;
  const rank = 1000 + (h % 600000);
  const name = NAMES[h % NAMES.length];
  const hue = h % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="hsl(${hue},55%,45%)"/><text x="48" y="58" font-size="30" font-family="sans-serif" text-anchor="middle" fill="#fff">${name[0]}</text></svg>`;
  return {
    status: 'found', price, title: `${name} (demo)`, brand: 'Demo', image: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg),
    asin: '', url: amazonUrl('', code), source: id,
    extra: { mock: true, current, avg90: price, used: Math.round(price * 0.62 * 100) / 100, usedAvg90: null, rank, category: 'Demo', monthlySold: h % 3 ? (h % 20) * 50 : null }
  };
}
