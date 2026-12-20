/* Web Worker: multi-barcode detection with ZXing-C++ (zxing-wasm), off the main thread. */
importScripts('../../vendor/zxing/zxing-reader.iife.js');

const WASM_URL = new URL('../../vendor/zxing/zxing_reader.wasm', self.location.href).href;
ZXingWASM.prepareZXingModule({
  overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? WASM_URL : prefix + path) }
});

const OPTIONS = {
  formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 32,
  eanAddOnSymbol: 'Ignore',
  textMode: 'Plain'
};

self.onmessage = async (ev) => {
  const { id, type } = ev.data;
  try {
    if (type === 'init') {
      await ZXingWASM.prepareZXingModule({
        overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? WASM_URL : prefix + path) },
        fireImmediately: true
      });
      self.postMessage({ id, ok: true });
      return;
    }
    const { buffer, width, height } = ev.data;
    const img = new ImageData(new Uint8ClampedArray(buffer), width, height);
    const t0 = performance.now();
    const res = await ZXingWASM.readBarcodes(img, OPTIONS);
    const out = res.filter(r => r.isValid && r.text).map(r => ({
      text: r.text,
      format: r.format,
      points: [r.position.topLeft, r.position.topRight, r.position.bottomRight, r.position.bottomLeft]
    }));
    self.postMessage({ id, ok: true, results: out, ms: performance.now() - t0 });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e && e.message || e) });
  }
};
