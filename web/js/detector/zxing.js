// ZXing (WASM, in a Worker) detector. Works on every browser with WebAssembly.
export function createZxingDetector({ maxSide = 1920 } = {}) {
  const worker = new Worker(new URL('./zxing-worker.js', import.meta.url));
  let seq = 0;
  const pending = new Map();
  worker.onmessage = (ev) => {
    const p = pending.get(ev.data.id);
    if (!p) return;
    pending.delete(ev.data.id);
    ev.data.ok ? p.resolve(ev.data) : p.reject(new Error(ev.data.error));
  };
  const call = (msg, transfer) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer || []);
  });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  return {
    name: 'zxing-wasm',
    async init() { await call({ type: 'init' }); },
    // source: video / image / canvas; sw, sh: its intrinsic size. Returns points in source coordinates.
    async detect(source, sw, sh, opts = {}) {
      const scale = Math.min(1, (opts.maxSide || maxSide) / Math.max(sw, sh));
      const w = Math.round(sw * scale), h = Math.round(sh * scale);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.drawImage(source, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      const r = await call({ type: 'detect', buffer: data.data.buffer, width: w, height: h }, [data.data.buffer]);
      const inv = 1 / scale;
      return r.results.map(x => ({ ...x, points: x.points.map(p => ({ x: p.x * inv, y: p.y * inv })) }));
    },
    dispose() { worker.terminate(); }
  };
}
