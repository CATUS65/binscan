// Native BarcodeDetector (Chrome Android, etc.). Detects many codes per frame in hardware/ML.
const WANTED = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];
const FORMAT_MAP = { ean_13: 'EAN13', ean_8: 'EAN8', upc_a: 'UPCA', upc_e: 'UPCE', code_128: 'Code128' };

export async function nativeAvailable() {
  if (!('BarcodeDetector' in globalThis)) return false;
  try {
    const sup = await BarcodeDetector.getSupportedFormats();
    return WANTED.filter(f => sup.includes(f)).length >= 3;
  } catch { return false; }
}

export function createNativeDetector() {
  let det = null;
  return {
    name: 'BarcodeDetector',
    async init() {
      const sup = await BarcodeDetector.getSupportedFormats();
      det = new BarcodeDetector({ formats: WANTED.filter(f => sup.includes(f)) });
    },
    async detect(source) {
      const res = await det.detect(source);
      return res.map(r => ({
        text: r.rawValue,
        format: FORMAT_MAP[r.format] || r.format,
        points: r.cornerPoints && r.cornerPoints.length === 4 ? r.cornerPoints
          : [{ x: r.boundingBox.x, y: r.boundingBox.y }, { x: r.boundingBox.right, y: r.boundingBox.y },
             { x: r.boundingBox.right, y: r.boundingBox.bottom }, { x: r.boundingBox.x, y: r.boundingBox.bottom }]
      }));
    },
    dispose() {}
  };
}
