// Swappable detection module. Every detector implements:
//   { name, init(): Promise, detect(source, width, height): Promise<[{text, format, points:[4 x {x,y}]}]>, dispose() }
// To migrate to Capacitor + ML Kit later, add a detector here (e.g. ./mlkit.js) with the same interface.
import { createZxingDetector } from './zxing.js';
import { createNativeDetector, nativeAvailable } from './native.js';

export async function createDetector(mode = 'auto') {
  if ((mode === 'auto' || mode === 'native') && await nativeAvailable()) {
    const d = createNativeDetector();
    try { await d.init(); return d; } catch (e) { console.warn('BarcodeDetector failed, falling back', e); }
  }
  const z = createZxingDetector();
  await z.init();
  return z;
}
