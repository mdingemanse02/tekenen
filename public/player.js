import { $, clock, connect, el } from './net.js';
import { COLORS, H, Paper, W, WHITE } from './paper.js';

// Wie ben ik? Blijft bewaard als de browser dichtgaat, zodat je vanzelf weer aanhaakt.
let me = {};
try {
  me = JSON.parse(localStorage.tekenen ?? '{}');
} catch { /* geen of kapotte opslag: gewoon opnieuw invullen */ }
function remember(change) {
  Object.assign(me, change);
  try {
    localStorage.tekenen = JSON.stringify(me);
  } catch { /* privémodus zonder opslag: terugkomen kan dan met dezelfde naam */ }
}

// QR-code van de tv gescand? Dan staat de lobbycode in het adres. Meteen eruit halen, anders wint een oude code bij verversen.
const scanned = new URLSearchParams(location.search).get('code')?.slice(0, 4).toUpperCase() ?? '';
if (scanned) history.replaceState(null, '', '/');
if (scanned && scanned !== me.code) remember({ token: undefined });

let state = null; // laatste stand van de server
let joining = false;
const paper = new Paper($('paper'));
const setTime = clock($('guesstime'), $('choosetime'), $('drawtime'));

const net = connect('/ws', {
  open() {
    synced = false;
    if (me.token) net.send({ t: 'join', ...me });
    else if (joining) submitJoin();
  },
  message(m) {
    if (m.t === 'joined') {
      joining = false;
      $('joinerror').textContent = '';
      remember({ code: m.code, token: m.token, name: m.name });
    } else if (m.t === 'state') {
      if (me.token) render(m);
    } else if (m.t === 'ops') {
      synced = true;
      pending = [];
      if (m.turn === state?.turn) return catchUp(m.ops); // terug na een hikje, zelfde beurt
      pointer = null;
      paper.set(m.ops);
    } else if (m.t === 'miss') {
      const text = m.close ? `“${m.text}” is heel dichtbij.` : `“${m.text}” is het niet.`;
      $('misses').prepend(el('li', m.close ? 'close' : '', text));
      while ($('misses').children.length > 5) $('misses').lastChild.remove();
    } else if (m.t === 'gone') {
      toJoin('Deze lobby is er niet (meer). Kijk op de tv of de code klopt.');
    } else if (m.t === 'error') {
      toJoin(m.text, joining ? $('code').value : me.code);
    }
  },
  closed(code) {
    if (code === 4000) {
      state = null; // het andere scherm tekent nu; straks telt de tekening van de server
      info('Je speelt verder op een ander scherm.', 'Toch hier spelen?', 'resume');
      return;
    }
    if (code === 4001) toJoin('Je bent uit de lobby gehaald.', me.code);
    else toJoin('De lobby is gesloten.');
    net.reconnect();
  },
});

// ---- schermen ----

const SCREENS = ['join', 'info', 'guess', 'choose', 'draw'];
function show(id) {
  for (const s of SCREENS) $(s).hidden = s !== id;
  $('rotate').hidden = id !== 'draw';
  if (id !== 'draw' && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

function info(title, text, button) {
  $('title').textContent = title;
  $('text').textContent = text;
  $('leave').hidden = button !== 'leave';
  $('resume').hidden = button !== 'resume';
  show('info');
}

function toJoin(error = '', code = '') {
  if (!joining) $('name').value = me.name ?? ''; // anders laten staan wat er net is ingetypt
  $('code').value = code;
  joining = false;
  state = null;
  remember({ token: undefined });
  $('joinerror').textContent = error;
  show('join');
}

function render(s) {
  const newTurn = s.turn !== state?.turn;
  state = s;
  setTime(s.left);
  const self = s.players.find(p => p.id === s.me);
  const drawer = s.players.find(p => p.id === s.drawer)?.name ?? 'De tekenaar';
  const mine = s.drawer === s.me;
  const gain = self.gain ? `+${self.gain} punten` : 'Geen punten deze beurt';

  if (s.phase === 'lobby') return info(`Je doet mee, ${self.name}.`, 'Kijk op de tv. We beginnen zo.', 'leave');
  if (s.phase === 'paused') return info('Even wachten.', 'We gaan verder zodra er twee spelers verbonden zijn.', 'leave');
  if (s.phase === 'ended') {
    const place = 1 + s.players.filter(p => p.score > self.score).length;
    return info(`Je bent ${place}e van de ${s.players.length}.`, `Je hebt ${self.score} punten.`, 'leave');
  }
  if (s.phase === 'reveal') {
    if (s.reason === 'left') return info(`${mine ? 'Je' : drawer} viel weg.`, 'De beurt gaat naar de volgende speler.');
    return info(`Het woord was ${s.word}.`, `${gain}. Je hebt er nu ${self.score}.`);
  }
  if (s.phase === 'choosing') {
    if (!mine) return info(`${drawer} kiest een woord.`, 'Hou de tv in de gaten.');
    if (newTurn || $('choose').hidden) {
      $('choices').replaceChildren(...s.choices.map((word, i) => {
        const b = el('button', 'dk-btn dk-btn--secondary dk-btn--block', word);
        b.onclick = () => {
          landscape();
          net.send({ t: 'choose', i });
        };
        return b;
      }));
    }
    return show('choose');
  }
  // Er wordt getekend.
  if (mine) {
    $('word').textContent = $('rotateword').textContent = s.word;
    if ($('draw').hidden) resetTools();
    return show('draw');
  }
  if (self.guessed) return info('Goed geraden.', `Het is ${s.word}. +${self.gain} punten.`);
  $('who').textContent = `${drawer} tekent`;
  $('hint').textContent = s.hint;
  if ($('guess').hidden || newTurn) {
    $('misses').replaceChildren();
    $('answer').value = '';
    show('guess');
    $('answer').focus();
  }
}

// ---- meedoen, raden, weggaan ----

function submitJoin() {
  joining = true;
  net.send({ t: 'join', code: $('code').value, name: $('name').value });
}

$('joinform').onsubmit = e => {
  e.preventDefault();
  $('joinerror').textContent = '';
  submitJoin();
};

$('guessform').onsubmit = e => {
  e.preventDefault();
  const text = $('answer').value.trim();
  if (text && net.send({ t: 'guess', text })) $('answer').value = '';
  $('answer').focus();
};

$('leave').onclick = () => {
  net.send({ t: 'leave' });
  toJoin();
};
$('resume').onclick = () => net.reconnect();

if (me.token) info('Even verbinden.', 'Je haakt vanzelf weer aan.');
else {
  toJoin('', scanned);
  if (scanned) $('name').focus();
}

// ---- liggend scherm ----

const portrait = matchMedia('(orientation: portrait) and (pointer: coarse)');

// Android kan het scherm zelf kantelen en de adresbalk weghalen; een iPhone negeert dit.
async function landscape() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await screen.orientation.lock('landscape');
  } catch { /* dan vraagt het draaischerm erom */ }
}
$('turnself').onclick = () => document.body.classList.add('turned');

// ---- gereedschap ----

const SIZES = [8, 18, 36, 70];
let color = 0, size = 0, tool = 'pen';

const swatches = COLORS.map((c, i) => {
  const b = el('button', 'color');
  b.style.setProperty('--c', c);
  b.ariaLabel = ['Zwart', 'Grijs', 'Bruin', 'Huidskleur', 'Rood', 'Oranje', 'Geel', 'Groen', 'Lichtblauw', 'Blauw', 'Paars', 'Roze', 'Wit'][i];
  b.onclick = () => pick({ color: i, tool: tool === 'eraser' ? 'pen' : tool });
  return b;
});
$('bar').append(...swatches);

function pick(change) {
  ({ color = color, size = size, tool = tool } = change);
  swatches.forEach((b, i) => { b.ariaPressed = i === color && tool !== 'eraser'; });
  for (const t of ['pen', 'bucket', 'eraser']) $(t).ariaPressed = tool === t;
  const dot = $('size').firstElementChild.style;
  dot.width = dot.height = `${[5, 10, 16, 24][size]}px`;
}
const resetTools = () => pick({ color: 0, size: 0, tool: 'pen' });
resetTools();

for (const t of ['pen', 'bucket', 'eraser']) $(t).onclick = () => pick({ tool: t });
$('size').onclick = () => pick({ size: (size + 1) % SIZES.length });
$('undo').onclick = () => {
  lift();
  if (paper.ops.length) act({ o: 'u' });
};
$('clear').onclick = () => {
  lift();
  if (paper.ops.length && !paper.ops.at(-1).x) act({ o: 'x' });
};

// ---- tekenen ----

let pointer = null, waiting = null, box, pending = [], timer;
let synced = false; // pas versturen als de server heeft laten weten wat hij al heeft
const post = m => synced && net.send({ t: 'd', ...m });

// Eerst hier tekenen, dan pas versturen: de lijn wacht nooit op het netwerk.
function act(m) {
  paper.apply(m);
  post(m);
}

// Na een hikje is deze telefoon de baas: haal bij de server weg wat afwijkt en stuur vanaf daar alles opnieuw.
function catchUp(theirs) {
  const ours = paper.ops, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let i = 0;
  while (i < theirs.length && same(ours[i], theirs[i])) i++;
  for (let k = i; k < theirs.length; k++) post({ o: 'u' });
  for (const op of ours.slice(i)) {
    if (op.x) post({ o: 'x' });
    else if (op.f) post({ o: 'f', c: op.c, p: op.f });
    else {
      post({ o: 's', c: op.c, w: op.w, p: op.p.slice(0, 2) });
      for (let k = 2; k < op.p.length; k += 1000) post({ o: 'm', p: op.p.slice(k, k + 1000) });
      if (pointer === null || op !== ours.at(-1)) post({ o: 'e' });
    }
  }
}

function spot(e) {
  let x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height;
  if (portrait.matches) [x, y] = [y, 1 - x]; // zelf gedraaid scherm
  const cap = (v, max) => Math.round(Math.min(Math.max(v * max, -100), max + 99)); // zelfde marge als de server
  return [cap(x, W), cap(y, H)];
}

function flush() {
  clearTimeout(timer);
  timer = null;
  if (pending.length) post({ o: 'm', p: pending });
  pending = [];
}

function lift() {
  if (pointer === null) return;
  pointer = null;
  flush();
  act({ o: 'e' });
}

$('stage').onpointerdown = e => {
  e.preventDefault();
  if (pointer !== null || e.button > 0) return; // tweede vinger of handpalm telt niet
  box = $('paper').getBoundingClientRect();
  const [x, y] = spot(e);
  // Een duim die naast het papier rust houdt niets tegen; schuift hij het papier op, dan tekent hij alsnog.
  waiting = x < 0 || y < 0 || x >= W || y >= H ? e.pointerId : null;
  if (waiting !== null) return;
  if (tool === 'bucket') {
    if (!paper.isColor(x, y, color)) act({ o: 'f', c: color, p: [x, y] });
    return;
  }
  pointer = e.pointerId;
  $('stage').setPointerCapture(pointer);
  const eraser = tool === 'eraser';
  act({ o: 's', c: eraser ? WHITE : color, w: SIZES[size] * (eraser ? 2 : 1), p: [x, y] });
};

$('stage').onpointermove = e => {
  if (pointer === null && e.buttons && e.pointerId === waiting) return $('stage').onpointerdown(e);
  if (e.pointerId !== pointer) return;
  const events = e.getCoalescedEvents?.() ?? [];
  const points = [];
  let last = paper.ops.at(-1).p.slice(-2);
  for (const c of events.length ? events : [e]) {
    const p = spot(c);
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 3) continue; // trilling van de vinger
    points.push(...p);
    last = p;
  }
  if (!points.length) return;
  paper.apply({ o: 'm', p: points });
  pending.push(...points);
  timer ??= setTimeout(flush, 30);
};

$('stage').onpointerup = $('stage').onpointercancel = e => {
  if (e.pointerId === pointer) lift();
};
addEventListener('resize', lift); // scherm gedraaid of adresbalk weg: het papier ligt nu ergens anders

// iPhone: geen vergrootglas, selectie of terugveeg-gebaar tijdens het tekenen.
for (const type of ['touchstart', 'touchmove']) {
  $('draw').addEventListener(type, e => {
    if (!e.target.closest('button')) e.preventDefault();
  }, { passive: false });
}
$('draw').oncontextmenu = e => e.preventDefault();
