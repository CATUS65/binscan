// "Where was it?": keeps small frame snapshots and turns them into a photo of the table with a map-style pin
// on the product, plus a finder mode that highlights one code when it comes back into view.
const MAX_FRAMES = 60, SNAP_SIDE = 1024;
const frames = new Map();    // frameId -> {url, w, h, scale}
const codeFrame = new Map(); // code -> {fid, pts}
let seq = 0, lastShot = { t: 0, fid: 0 };

// Grab the current frame (once per frame, shared by all new codes in it).
export function snapshot(source, sw, sh, now) {
  if (now - lastShot.t < 250 && frames.has(lastShot.fid)) return lastShot.fid;
  const scale = Math.min(1, SNAP_SIDE / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  const fid = ++seq;
  frames.set(fid, { url: c.toDataURL('image/jpeg', 0.72), w: c.width, h: c.height, scale });
  while (frames.size > MAX_FRAMES) frames.delete(frames.keys().next().value);
  lastShot = { t: now, fid };
  return fid;
}

export function remember(code, fid, pts) { codeFrame.set(code, { fid, pts }); }
export function hasFrame(code) { const r = codeFrame.get(code); return !!(r && frames.has(r.fid)); }

function loadImg(url) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; }); }

// Photo of the table, dimmed, with the product spotlighted and a pin + price above it.
export async function composePin(code, label) {
  const r = codeFrame.get(code);
  const f = r && frames.get(r.fid);
  if (!f) return null;
  const img = await loadImg(f.url);
  const c = document.createElement('canvas'); c.width = f.w; c.height = f.h;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const pts = r.pts.map(p => ({ x: p.x * f.scale, y: p.y * f.scale }));
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const rad = Math.max(40, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.75);
  // dim everything except a circle around the product
  g.save(); g.fillStyle = 'rgba(0,0,0,.55)';
  g.beginPath(); g.rect(0, 0, c.width, c.height); g.arc(cx, cy, rad, 0, Math.PI * 2, true); g.fill('evenodd'); g.restore();
  g.lineWidth = Math.max(4, c.width / 160); g.strokeStyle = '#19e07a';
  g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); g.stroke();
  // pin
  const ph = Math.max(46, c.width / 14), pr = ph * 0.38;
  const px = cx, py = Math.max(ph + 4, cy - rad);
  g.fillStyle = '#19e07a'; g.strokeStyle = '#04140b'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(px, py);
  g.arc(px, py - ph + pr, pr, Math.PI * 0.8, Math.PI * 0.2); g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#04140b'; g.beginPath(); g.arc(px, py - ph + pr, pr * 0.38, 0, Math.PI * 2); g.fill();
  if (label) {
    g.font = `800 ${Math.round(ph * 0.5)}px system-ui,sans-serif`;
    const tw = g.measureText(label).width + 16, th = ph * 0.62;
    // label beside the pin, on whichever side has room (never over the pin)
    let lx = px + pr + 8;
    if (lx + tw > c.width - 4) lx = px - pr - 8 - tw;
    lx = Math.max(4, lx);
    const ly = Math.max(4, py - ph);
    g.fillStyle = '#19e07a'; g.fillRect(lx, ly, tw, th);
    g.fillStyle = '#04140b'; g.fillText(label, lx + 8, ly + th * 0.78);
  }
  return c.toDataURL('image/jpeg', 0.75);
}
