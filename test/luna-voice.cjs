const { chromium, devices } = require('playwright');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BASE = process.env.BASE || 'http://localhost:8790/'; // serve ./web first
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };
  async function open({ hour, settings, manifest }) {
    const ctx = await b.newContext({ ...devices['iPhone 14'] });
    const p = await ctx.newPage();
    if (manifest) await p.route('**/audio/luna/clips.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(manifest) }));
    const ev = []; await p.exposeFunction('__ev', e => ev.push(e));
    await p.addInitScript(([hour, st]) => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      Object.defineProperty(navigator, 'standalone', { get: () => true });
      if (hour != null) { const R = Date; const fixed = new R(); fixed.setHours(hour, 15, 0, 0); const off = fixed - R.now();
        window.Date = class extends R { constructor(...a) { super(...(a.length ? a : [R.now() + off])); } static now() { return R.now() + off; } }; }
      if (st) localStorage.setItem('binscan.settings', JSON.stringify(st));
      if (window.speechSynthesis) window.speechSynthesis.speak = u => window.__ev('tts:' + u.text.slice(0, 40));
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { window.__ev('clip:' + this.src.split('/').pop()); return play.call(this).then(() => window.__ev('played:' + this.src.split('/').pop() + ':' + this.duration.toFixed(1)), e => { window.__ev('playerr:' + e.name); throw e; }); };
    }, [hour, settings]);
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE); await sleep(1200);
    return { p, ev, errs, ctx };
  }
  const done = { v2: true, v3: true, v4: true, provider: 'mock', asst: { setup: true, name: 'Luna', gender: 'f', mode: 'voice' }, userName: 'Valentina' };

  // 1) gift -> Empecemos -> intro recording, no built-in voice
  let t = await open({ hour: 10 });
  await t.p.click('#giftGo'); await sleep(1500);
  check(t.ev.includes('clip:intro.mp3') && t.ev.some(e => e.startsWith('played:intro.mp3')) && !t.ev.some(e => e.startsWith('tts:')), `intro plays Luna's recording: ${t.ev.join(' | ')}`);
  check(!t.errs.length, 'no page errors ' + t.errs.join(';')); await t.ctx.close();

  // 2) morning greeting -> a recorded "buen día"
  t = await open({ hour: 10, settings: done });
  await t.p.mouse.click(200, 400); await sleep(1200);
  check(t.ev.some(e => /^played:hola-dia-[12]\.mp3/.test(e)) && !t.ev.some(e => e.startsWith('tts:')), `morning greeting uses recording: ${t.ev.join(' | ')}`);
  await t.ctx.close();
  // 3) afternoon -> hola-tarde-1
  t = await open({ hour: 15, settings: done });
  await t.p.mouse.click(200, 400); await sleep(1200);
  check(t.ev.some(e => e.startsWith('played:hola-tarde-1.mp3')), `afternoon greeting uses hola-tarde-1: ${t.ev.join(' | ')}`);
  await t.ctx.close();
  // 4) night -> no recording -> built-in voice, no errors
  t = await open({ hour: 21, settings: done });
  await t.p.mouse.click(200, 400); await sleep(1200);
  check(t.ev.length === 1 && t.ev[0].startsWith('tts:¡'), `night greeting falls back to iPhone voice: ${t.ev.join(' | ')}`);
  check(!t.errs.length, 'no page errors'); await t.ctx.close();
  // 5) recording listed but file missing -> iPhone voice, no errors
  t = await open({ hour: 21, settings: done, manifest: ['intro', 'hola-noche-1'] });
  await t.p.mouse.click(200, 400); await sleep(1500);
  check(t.ev.some(e => e.startsWith('tts:¡Buenas noches')), `missing file falls back to iPhone voice: ${t.ev.join(' | ')}`);
  check(!t.errs.length, 'no page errors ' + t.errs.join(';')); await t.ctx.close();
  // 6) silent mode -> nothing
  t = await open({ hour: 10, settings: { ...done, asst: { ...done.asst, mode: 'silent' } } });
  await t.p.mouse.click(200, 400); await sleep(1000);
  check(t.ev.length === 0, `silent mode stays quiet: ${t.ev.join(' | ')}`); await t.ctx.close();
  // 7) dynamic phrase (product/price) -> iPhone voice
  t = await open({ hour: 10, settings: done });
  await t.p.mouse.click(200, 400); await sleep(800); t.ev.length = 0;
  await t.p.evaluate(() => window.__binscan.assistant.say('Licuadora: en el mercado de reventa vale unos 89 dólares.'));
  await sleep(300);
  check(t.ev.length === 1 && t.ev[0].startsWith('tts:Licuadora'), `dynamic phrase uses iPhone voice: ${t.ev.join(' | ')}`);
  // 8) "¿cómo trabajás?" -> intro recording
  t.ev.length = 0; await t.p.evaluate(() => window.__binscan.assistant.ask('cómo trabajás'));
  await sleep(800);
  check(t.ev.includes('clip:intro.mp3'), `"cómo trabajás" plays intro recording: ${t.ev.join(' | ')}`);
  await t.ctx.close();
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL CLIP CHECKS PASSED');
})();
