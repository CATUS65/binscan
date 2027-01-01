// Personal assistant: greets, announces good finds (voice or silent) and answers a set of questions
// (tap a quick question or speak it). Everything runs on the phone: iOS/Android built-in voices and dictation.
const $ = id => document.getElementById(id);
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();
const pick = a => a[Math.floor(Math.random() * a.length)];
const usd = v => `${Math.round(v)} dólares`;

const FEMALE = /paulina|monica|mónica|marisol|isabela|angelica|angélica|soledad|francisca|helena|laura|lucia|lucía|elvira|sabina|dalia|elena|camila|valeria|ximena|female|mujer/i;
const MALE = /jorge|diego|juan|carlos|enrique|pablo|alvaro|álvaro|jose|josé|raul|raúl|gonzalo|tomas|tomás|male|hombre/i;
const LANG_ORDER = ['es-AR', 'es-419', 'es-US', 'es-MX', 'es-ES'];

// Luna's real recorded voice (web/audio/luna/*.mp3). A phrase is played from its recording when the text
// matches exactly and the file is listed in clips.json; anything else (products, prices, other names) uses
// the phone's built-in voice. A missing or broken file falls back to the built-in voice too.
const CLIP_TEXT = {
  'intro': '¡Holaaa, Valentina! ¡Soy Luna, tu asistente para cazar tesoros! Te cuento cómo trabajo, que está buenísimo. En una mesa de ofertas hay un montón de productos, cada uno con su código de barras. ¡Pero no hace falta ir uno por uno! Le sacás una foto a la mesa entera, o la recorrés con la cámara, y listo. Yo encuentro todos los códigos a la vez, busco el precio de mercado de reventa de cada cosa, ¡y te aviso cuáles son buenas ofertas, para que vos evalúes! Y si me decís cuánto cuesta acá, te digo cuánto podrías ganar. ¿Vamos?',
  'hola-dia-1': '¡Buen díaaa, Valentina! ¡Soy Luna y hoy salimos a cazar tesoros! Sacale una foto a la mesa y yo me encargo.',
  'hola-dia-2': '¡Buen díaaa, Valentina! ¡Hoy encontramos algo bueno, lo presiento! Mostrame la primera mesa.',
  'hola-tarde-1': '¡Buenas tardes, Valentina! ¡Soy Luna y hoy salimos a cazar tesoros! Sacale una foto a la mesa y yo me encargo.',
  'hola-tarde-2': '¡Buenas tardes, Valentina! ¡Hoy encontramos algo bueno, lo presiento! Mostrame la primera mesa.',
  'hola-noche-1': '¡Buenas noches, Valentina! ¡Soy Luna y hoy salimos a cazar tesoros! Sacale una foto a la mesa y yo me encargo.',
  'hola-noche-2': '¡Buenas noches, Valentina! ¡Hoy encontramos algo bueno, lo presiento! Mostrame la primera mesa.',
  'hola-energia': '¡Hola, Valentina! ¡Luna lista y con toda la energía! Recorré la mesa con la cámara y te aviso.',
  'hola-corto': '¡Holaaa, Valentina! ¡Soy Luna, tu asistente para cazar tesoros! ¿Qué mesa miramos?',
  'ayuda': 'Mostrame una mesa, con una foto o recorriéndola con la cámara, y te digo qué vale la pena. Después preguntame: qué conviene de esta mesa, cuánto vale lo último, qué fue lo mejor de hoy, dónde está, o decime siguiente mesa.',
  'no-entendi': 'No te entendí, Valentina. Probá con: qué conviene de esta mesa, cuánto vale lo último, o qué fue lo mejor de hoy.',
  'gracias-1': '¡De nada, Valentina! ¡Para eso estoy!',
  'gracias-2': '¡Un placer! ¡Sigamos cazando!',
  'gracias-3': '¡La genia sos vos, Valentina!',
  'silencio': '¡Ok! Modo silencio. Te aviso con un destello verde en la pantalla.',
  'vuelvo-a-hablar': '¡Buenísimo! Vuelvo a hablar, Valentina.',
  'sin-mesas': '¡Todavía no miramos ninguna mesa! ¡Vamos a la primera!',
  'evalua-vos': 'No encontré el precio de mercado de ese producto, así que esa la tenés que evaluar vos.'
};
const CLIP_BY_TEXT = Object.fromEntries(Object.entries(CLIP_TEXT).map(([k, t]) => [t, k]));
const CLIP_DIR = new URL('../audio/luna/', import.meta.url);

export function createAssistant({ store, deal, startFinder, setTable, showBanner, titleOf, startCamera }) {
  const st = () => store.settings.asst || {};
  const save = patch => store.saveSettings({ asst: { ...st(), ...patch } });
  const g = (f, m) => (st().gender === 'm' ? m : f);
  const user = () => store.settings.userName || 'Valentina';
  const name = () => st().name || 'Luna';
  const log = [];

  /* ---------- voice ---------- */
  const synth = window.speechSynthesis;
  let voices = [];
  const loadVoices = () => { try { voices = synth ? synth.getVoices().filter(v => /^es/i.test(v.lang)) : []; } catch { voices = []; } };
  loadVoices();
  if (synth && 'onvoiceschanged' in synth) synth.onvoiceschanged = loadVoices;
  function chooseVoice() {
    if (!voices.length) loadVoices();
    const want = st().gender === 'm' ? MALE : FEMALE, avoid = st().gender === 'm' ? FEMALE : MALE;
    // better voices first (iOS "Mejorada"/"Premium" downloads), then Latin American Spanish
    const rank = v => { const i = LANG_ORDER.findIndex(l => v.lang.replace('_', '-').startsWith(l)); return (/premium|enhanced|mejorada|neural|natural/i.test(v.name) ? 0 : 10) + (i < 0 ? 9 : i); };
    const sorted = [...voices].sort((a, b) => rank(a) - rank(b));
    return sorted.find(v => want.test(v.name)) || sorted.find(v => !avoid.test(v.name)) || sorted[0] || null;
  }
  const clips = new Map(); // key -> HTMLAudioElement (preloaded)
  let nowPlaying = null;
  const clipsReady = fetch(new URL('clips.json', CLIP_DIR)).then(r => (r.ok ? r.json() : [])).then(list => {
    for (const k of Array.isArray(list) ? list : []) {
      if (!CLIP_TEXT[k]) continue;
      const a = new Audio(); a.preload = 'auto'; a.src = new URL(`${k}.mp3`, CLIP_DIR).href;
      a.addEventListener('error', () => clips.delete(k)); // broken/missing file -> built-in voice from now on
      clips.set(k, a);
    }
  }).catch(() => {});
  const hasClip = k => clips.has(k);
  function stopVoice() {
    try { synth && synth.cancel(); } catch {}
    if (nowPlaying) { try { nowPlaying.pause(); } catch {} nowPlaying = null; }
  }
  function speak(text, { force = false } = {}) {
    if (!force && st().mode === 'silent') return;
    const a = clips.get(CLIP_BY_TEXT[text]);
    if (a) {
      stopVoice();
      let fell = false;
      const fallback = () => { if (!fell) { fell = true; nowPlaying = null; ttsSpeak(text); } };
      try {
        a.currentTime = 0; nowPlaying = a;
        a.onerror = fallback;
        const p = a.play(); // called right inside the tap, so the iPhone allows it
        if (p && p.catch) p.catch(fallback);
        return;
      } catch { fallback(); return; }
    }
    ttsSpeak(text);
  }
  function ttsSpeak(text) {
    if (!synth) return;
    try {
      const u = new SpeechSynthesisUtterance(text.replace(/\$(\d+(?:\.\d+)?)/g, (m, n) => usd(Number(n))));
      const v = chooseVoice();
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'es-AR';
      // without a matching voice, nudge the pitch so the gender choice is still noticeable
      // young and upbeat: a bit faster and brighter than the default
      const matched = v && (st().gender === 'm' ? MALE : FEMALE).test(v.name);
      u.pitch = st().gender === 'm' ? (matched ? 1.05 : 0.85) : (matched ? 1.15 : 1.25);
      u.rate = 1.12;
      synth.speak(u);
    } catch {}
  }
  // iPhone web pages cannot vibrate; toggling an iOS 18 "switch" checkbox gives a light haptic tap where supported.
  const hapticLabel = (() => {
    const l = document.createElement('label'); l.style.cssText = 'position:fixed;left:-99px;top:-99px;opacity:0';
    const i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); l.appendChild(i);
    document.body.appendChild(l); return l;
  })();
  function buzz(pattern = [80, 40, 80]) {
    if (navigator.vibrate) { try { navigator.vibrate(pattern); return; } catch {} }
    try { hapticLabel.click(); setTimeout(() => hapticLabel.click(), 140); } catch {}
  }
  function flash() { const f = $('asstFlash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on'); }

  /* ---------- bubble + chat log ---------- */
  let bubbleTimer = 0;
  function say(text, { voice = true, ms = 7000 } = {}) {
    log.push({ who: 'a', text }); if (log.length > 30) log.shift();
    renderLog();
    const b = $('asstBubble');
    $('asstBubbleTxt').textContent = text;
    b.classList.toggle('long', text.length > 160); b.scrollTop = 0;
    b.hidden = false; clearTimeout(bubbleTimer); bubbleTimer = setTimeout(() => { b.hidden = true; }, ms);
    if (voice) speak(text);
  }
  function renderLog() {
    const el = $('asstLog'); if (!el) return;
    el.innerHTML = '';
    for (const m of log.slice(-12)) { const p = document.createElement('p'); p.className = m.who === 'a' ? 'a' : 'u'; p.textContent = m.text; el.appendChild(p); }
    el.scrollTop = el.scrollHeight;
  }
  function renderAvatar() {
    const n = name();
    for (const id of ['asstBtn', 'asstAvatar', 'asstSetupAvatar']) { const el = $(id); if (el) { el.textContent = n[0].toUpperCase(); el.dataset.g = st().gender || 'f'; } }
    if ($('asstTitle')) $('asstTitle').textContent = n;
    if ($('asstMode')) $('asstMode').textContent = st().mode === 'silent' ? '🔕 En silencio' : '🔊 Hablando';
  }

  /* ---------- data helpers ---------- */
  const shortName = code => { const t = (titleOf(code) || '').replace(/[,(].*$/, '').split(/\s+/).slice(0, 5).join(' '); return t || 'ese producto'; };
  const good = list => list.filter(x => x.verdict === 'above' && !x.sighting.dismissed);
  const scoreOf = code => { const d = deal(code); return d ? d.net : (store.price(code) || 0); };
  const byScore = list => [...list].sort((a, b) => scoreOf(b.sighting.code) - scoreOf(a.sighting.code));
  const table = () => store.settings.table || 1;
  function describe(code, { withTable = false } = {}) {
    const p = store.price(code), d = deal(code), s = store.seen.get(code);
    const rr = store.codes.get(code), byImg = rr && rr.result && rr.result.extra && rr.result.extra.byPhoto;
    const byLbl = rr && rr.result && rr.result.extra && rr.result.extra.byLabel;
    let t = `${byImg ? 'Por la foto, parece ' : byLbl ? 'La etiqueta dice ' : ''}${shortName(code)}${withTable && s ? `, en la mesa ${s.table || 1}` : ''}: en el mercado de reventa vale unos ${usd(p)}`;
    if (d) t += d.ok ? ` y te dejaría unos ${usd(d.net)} de ganancia` : `, pero con lo que cuesta acá no es buena oferta`;
    return t;
  }

  /* ---------- announcements (batched: a table photo can bring many hits at once) ---------- */
  let pending = [], hitTimer = 0;
  function onHit(code) {
    pending.push(code);
    if (st().mode === 'silent') { flash(); buzz(); } else buzz([60]);
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => {
      const codes = [...new Set(pending)]; pending = [];
      const best = codes.sort((a, b) => scoreOf(b) - scoreOf(a))[0];
      const s = store.seen.get(best);
      const mesa = s ? `la mesa ${s.table || 1}` : 'esta mesa';
      if (codes.length === 1) say(`${pick(['¡Bingo', '¡Atención', '¡Joyita a la vista', '¡Mirá esto'])}, ${user()}! En ${mesa}: ${describe(best)}.`);
      else say(`¡Uuuh, ${user()}! ¡${codes.length} tesoros en ${mesa}! El mejor: ${describe(best)}.`);
    }, 1400);
  }
  store.addEventListener('hit', e => onHit(e.detail.code));
  let lastProduct = '';
  store.addEventListener('change', e => { const c = e.detail && e.detail.newCode; if (c && store.seen.get(c) && ['product', 'photo'].includes(store.seen.get(c).kind)) lastProduct = c; });

  /* ---------- questions ---------- */
  const INTENTS = [
    { id: 'table', re: /(que|algo).*(conviene|vale la pena|bueno|sirve).*(mesa|aca|aqui)|esta mesa|en la mesa/ },
    { id: 'best', re: /lo mejor|mejor hallazgo|mejor de hoy|resumen|como (me|nos) fue|cuantos|que encontr/ },
    { id: 'where', re: /donde (esta|lo|la|queda)|como lo encuentro|llevame|buscalo|encontralo/ },
    { id: 'last', re: /cuanto (vale|sale|cuesta)|esto|este|lo ultimo|ultimo/ },
    { id: 'next', re: /siguiente mesa|proxima mesa|otra mesa|cambi.* mesa|mesa siguiente/ },
    { id: 'silent', re: /silencio|callate|no hables|sin voz|modo silencioso/ },
    { id: 'voice', re: /habla|con voz|en voz alta|activa la voz/ },
    { id: 'how', re: /como (trabajas|funcionas|haces)|que sos|para que servis|explicame/ },
    { id: 'help', re: /ayuda|que (podes|sabes) hacer|como funciona|que haces/ },
    { id: 'hello', re: /^(hola|buen(as|os)|como estas|quien sos|como te llamas)/ },
    { id: 'thanks', re: /gracias|genia|genio|grosa|groso|te quiero/ }
  ];
  function answer(intent) {
    const all = store.findings({ all: true });
    switch (intent) {
      case 'table': {
        const here = all.filter(x => (x.sighting.table || 1) === table());
        const g2 = byScore(good(here));
        if (!here.length) return `Todavía no vi nada en la mesa ${table()}. Sacale una foto y te digo.`;
        if (!g2.length) return `En la mesa ${table()} vi ${here.length} ${here.length === 1 ? 'producto' : 'productos'}, pero ninguno supera tu precio mínimo. ¡Vamos a la siguiente, que ahí seguro hay algo!`;
        return `En la mesa ${table()} ${g2.length === 1 ? 'hay 1 cosa que vale la pena' : `hay ${g2.length} cosas que valen la pena`}. La mejor: ${describe(g2[0].sighting.code)}.` +
          (g2[1] ? ` Después: ${shortName(g2[1].sighting.code)}, a unos ${usd(store.price(g2[1].sighting.code))}.` : '');
      }
      case 'best': {
        const c = store.counters(), g2 = byScore(good(all));
        if (!c.read) return '¡Todavía no miramos ninguna mesa! ¡Vamos a la primera!';
        let t = `¡Hoy leí ${c.read} códigos y ${g2.length === 1 ? 'encontré 1 tesoro' : `encontré ${g2.length} tesoros`}!`;
        if (g2.length) {
          t += ` El mejor: ${describe(g2[0].sighting.code, { withTable: true })}.`;
          const sum = g2.reduce((a, x) => { const d = deal(x.sighting.code); return a + (d && d.ok ? d.net : 0); }, 0);
          if (sum > 0) t += ` ¡En total podrías ganar unos ${usd(sum)}!`;
        }
        return t;
      }
      case 'where': {
        const g2 = byScore(good(all.filter(x => (x.sighting.table || 1) === table())));
        const target = (g2[0] || byScore(good(all))[0]);
        if (!target) return 'Todavía no hay ningún tesoro para buscar.';
        startFinder(target.sighting.code);
        return `Vamos a buscar ${shortName(target.sighting.code)}. Apuntá la cámara a la mesa ${target.sighting.table || 1}: cuando lo vea te aviso con un círculo verde.`;
      }
      case 'last': {
        if (!lastProduct) return 'Todavía no leí ningún producto. Apuntá la cámara al código de barras.';
        const v = store.verdict(lastProduct);
        if (v === 'pending') return `Estoy consultando el precio de ${shortName(lastProduct)}. Dame un segundo.`;
        if (v === 'noprice') return `No encontré el precio de mercado de ${shortName(lastProduct)}, así que esa la tenés que evaluar vos.`;
        return `${describe(lastProduct)}.` + (v === 'above' ? ' ¡Vale la pena, llevalo!' : ' Está por debajo de tu precio mínimo, seguimos buscando.');
      }
      case 'next': setTable(table() + 1); return `¡Dale! ¡Mesa ${table()}, a ver qué hay!`;
      case 'silent': save({ mode: 'silent' }); renderAvatar(); return '¡Ok! Modo silencio. Te aviso con un destello verde en la pantalla.';
      case 'voice': save({ mode: 'voice' }); renderAvatar(); return `¡Buenísimo! Vuelvo a hablar, ${user()}.`;
      case 'how': return intro();
      case 'help': return `Mostrame una mesa, con una foto o recorriéndola con la cámara, y te digo qué vale la pena. Después preguntame: qué conviene de esta mesa, cuánto vale lo último, qué fue lo mejor de hoy, dónde está, o decime siguiente mesa.`;
      case 'hello': return `¡Holaaa, ${user()}! ¡Soy ${name()}, tu asistente para cazar tesoros! ¿Qué mesa miramos?`;
      case 'thanks': return pick([`¡De nada, ${user()}! ¡Para eso estoy!`, '¡Un placer! ¡Sigamos cazando!', `¡La genia sos vos, ${user()}!`]);
    }
    return `No te entendí, ${user()}. Probá con: qué conviene de esta mesa, cuánto vale lo último, o qué fue lo mejor de hoy.`;
  }
  function ask(text, intent) {
    if (text) { log.push({ who: 'u', text }); renderLog(); }
    const n = norm(text);
    const id = intent || (INTENTS.find(i => i.re.test(n)) || {}).id;
    say(answer(id), { voice: true, ms: 10000 });
  }

  /* ---------- dictation ---------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  function listen() {
    if (!SR) { say('Tu teléfono no me deja escucharte acá. Tocá una de las preguntas.', { voice: false }); return; }
    if (rec) { try { rec.stop(); } catch {} rec = null; return; }
    stopVoice();
    rec = new SR(); rec.lang = 'es-AR'; rec.interimResults = false; rec.maxAlternatives = 1;
    $('asstMic').classList.add('on');
    rec.onresult = e => ask(e.results[0][0].transcript);
    rec.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') say('Necesito permiso para usar el micrófono. Revisalo en Ajustes del iPhone > Safari > Micrófono.', { voice: false }); };
    rec.onend = () => { $('asstMic').classList.remove('on'); rec = null; };
    try { rec.start(); } catch { $('asstMic').classList.remove('on'); rec = null; }
  }

  /* ---------- greeting (voice needs a first touch on iPhone) ---------- */
  // First presentation: who I am + how I work (not one label at a time: a whole table at once, compared with the resale market price)
  function intro() {
    return `¡Holaaa, ${user()}! ¡Soy ${name()}, tu asistente para cazar tesoros! Te cuento cómo trabajo, que está buenísimo. ` +
      `En una mesa de ofertas hay un montón de productos, cada uno con su código de barras. ¡Pero no hace falta ir uno por uno! ` +
      `Le sacás una foto a la mesa entera, o la recorrés con la cámara, y listo. ` +
      `Yo encuentro todos los códigos a la vez, busco el precio de mercado de reventa de cada cosa, ` +
      `¡y te aviso cuáles son buenas ofertas, para que vos evalúes! ` +
      `Y si me decís cuánto cuesta acá, te digo cuánto podrías ganar. ¿Vamos?`;
  }
  function greeting() {
    const h = new Date().getHours();
    const hi = h < 12 ? '¡Buen díaaa' : h < 20 ? '¡Buenas tardes' : '¡Buenas noches';
    const all = [
      `${hi}, ${user()}! ¡Soy ${name()} y hoy salimos a cazar tesoros! Sacale una foto a la mesa y yo me encargo.`,
      `¡Hola, ${user()}! ¡${name()} ${g('lista', 'listo')} y con toda la energía! Recorré la mesa con la cámara y te aviso.`,
      `${hi}, ${user()}! ¡Hoy encontramos algo bueno, lo presiento! Mostrame la primera mesa.`
    ];
    const recorded = all.filter(t => hasClip(CLIP_BY_TEXT[t])); // her real voice whenever there is one
    return pick(recorded.length ? recorded : all);
  }
  async function greetOnFirstTouch() {
    await Promise.race([clipsReady, new Promise(r => setTimeout(r, 1500))]);
    const text = greeting();
    $('asstBubbleTxt').textContent = text; $('asstBubble').hidden = false;
    log.push({ who: 'a', text }); renderLog();
    const go = () => { speak(text); bubbleTimer = setTimeout(() => { $('asstBubble').hidden = true; }, 6000); };
    window.addEventListener('pointerdown', go, { once: true, capture: true });
  }

  /* ---------- setup (first run, or from the panel / settings) ---------- */
  function openSetup() {
    const s = st();
    $('asstUser').value = user();
    $('asstName').value = s.name || 'Luna';
    setSeg('asstGender', s.gender || 'f'); setSeg('asstModeSel', s.mode || 'voice');
    updateSetupIntro();
    $('asstSetup').showModal();
  }
  function setSeg(id, v) { $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); $(id).dataset.v = v; }
  function updateSetupIntro() {
    const gnd = $('asstGender').dataset.v || 'f';
    const n = $('asstName').value.trim() || 'tu asistente';
    $('asstSetupAvatar').textContent = (n[0] || '?').toUpperCase(); $('asstSetupAvatar').dataset.g = gnd;
    $('asstSetupHi').textContent = `Acá podés cambiar mi nombre, mi voz y cómo te aviso en la tienda.`;
  }
  function bindSetup() {
    for (const id of ['asstGender', 'asstModeSel']) $(id).addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) { setSeg(id, b.dataset.v); updateSetupIntro(); } });
    $('asstNameChips').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { $('asstName').value = b.textContent; updateSetupIntro(); } });
    $('asstName').addEventListener('input', updateSetupIntro);
    $('asstUser').addEventListener('input', updateSetupIntro);
    $('asstTry').addEventListener('click', () => {
      const prev = { ...st() };
      store.settings.asst = { ...prev, gender: $('asstGender').dataset.v || 'f', name: $('asstName').value.trim() || 'Luna' };
      const u = store.settings.userName; store.settings.userName = $('asstUser').value.trim() || 'Valentina';
      stopVoice();
      speak(`¡Holaaa, ${user()}! ¡Soy ${name()}, tu asistente para cazar tesoros! ¿Vamos?`, { force: true });
      store.settings.asst = prev; store.settings.userName = u;
    });
    $('asstSave').addEventListener('click', e => {
      e.preventDefault();
      store.saveSettings({ userName: $('asstUser').value.trim() || 'Valentina' });
      save({ setup: true, name: $('asstName').value.trim() || 'Luna', gender: $('asstGender').dataset.v || 'f', mode: $('asstModeSel').dataset.v || 'voice' });
      $('asstSetup').close();
      renderAvatar();
      stopVoice();
      say(`¡Listo, ${user()}! Ahora soy ${name()}. ¡Sigamos cazando tesoros!`, { ms: 8000 });
    });
  }

  /* ---------- panel ---------- */
  function bindPanel() {
    $('asstBtn').addEventListener('click', e => { e.stopPropagation(); renderLog(); $('asstPanel').showModal(); });
    $('asstBubble').addEventListener('click', e => { e.stopPropagation(); $('asstBubble').hidden = true; });
    $('asstClose').addEventListener('click', () => $('asstPanel').close());
    $('asstChips').addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) ask(b.textContent, b.dataset.i); });
    $('asstMic').addEventListener('click', listen);
    $('asstMic').hidden = !SR;
    $('asstMode').addEventListener('click', () => ask('', st().mode === 'silent' ? 'voice' : 'silent'));
    $('asstEdit').addEventListener('click', () => { $('asstPanel').close(); openSetup(); });
    $('btnAsstSettings').addEventListener('click', () => { $('settings').close(); openSetup(); });
  }

  bindSetup(); bindPanel(); renderAvatar();
  // First run = opening the gift: Luna (female voice, talking) is already set; changes live in Settings.
  // On an iPhone in Safari, first explain how to add it to the home screen (the installed app starts fresh).
  function showGift() {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    $('giftInstall').hidden = !(ios && !standalone); $('giftStart').hidden = ios && !standalone;
    $('gift').hidden = false;
  }
  $('giftHere').addEventListener('click', () => { $('giftInstall').hidden = true; $('giftStart').hidden = false; });
  $('giftGo').addEventListener('click', () => {
    save({ setup: true, name: st().name || 'Luna', gender: st().gender || 'f', mode: st().mode || 'voice' });
    $('gift').hidden = true;
    renderAvatar();
    stopVoice();
    say(intro(), { ms: 30000 }); // the tap on "¡Empecemos!" lets the iPhone speak
    if (startCamera) startCamera(); // and asks for the camera while she listens
  });
  if (!st().setup) { if (!navigator.webdriver) showGift(); } else greetOnFirstTouch(); // automated tests skip the welcome
  // a product she identified by photo: always say it (above or below her minimum)
  function announce(code) { say(`${pick(['¡Listo', '¡Identificado', '¡Ahí va'])}, ${user()}! ${describe(code)}.`); }
  return { say, ask, openSetup, speak, announce, clipsReady, hasClip: k => hasClip(k) };
}
