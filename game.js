import { randomBytes, randomInt } from 'node:crypto';
import { COLORS, H, W, record } from './public/paper.js';
import { SETS } from './words.js';

export const MAX_PLAYERS = 25;
// ms: tijd om een woord te kiezen, om de uitslag te tonen, hoelang iemand weg mag zijn voor hij als weggevallen telt,
// en de hartslag waarmee we dode verbindingen opmerken
export const T = { choose: 15000, reveal: 6000, grace: 5000, beat: 4000 };

export const send = (ws, m) => {
  if (ws?.readyState !== 1) return;
  if (ws.bufferedAmount > 5e6) return ws.terminate(); // leest niet mee: niet eindeloos geheugen laten vollopen
  ws.send(JSON.stringify(m));
};

// Hoofdletters, accenten, spaties, leestekens en een lidwoord vooraf tellen niet mee bij het raden.
export const norm = s => s.normalize('NFKD').replace(/^\s*(een|de|het)\s+(?=\S)/i, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export function parseWords(text) {
  const words = new Map();
  for (const part of text.split(/[\n,;]+/)) {
    const word = part.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim();
    if (word.length <= 40 && norm(word) && !words.has(norm(word))) words.set(norm(word), word);
  }
  return [...words.values()];
}

// Eén letter anders, te veel of te weinig.
export function isClose(a, b) {
  const long = Math.max(a.length, b.length), short = Math.min(a.length, b.length);
  if (a === b || short < 3 || long - short > 1) return false;
  let i = 0, j = 0;
  while (i < short && a[i] === b[i]) i++;
  while (j < short - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  return long - i - j <= 1;
}

const isLetter = ch => /[\p{L}\p{N}]/u.test(ch);

export class Lobby {
  players = [];
  tvs = new Set();
  phase = 'lobby'; // lobby, choosing, drawing, reveal, paused (te weinig spelers), ended
  round = 0;
  turn = 0;
  customText = '';
  used = new Set();
  drawn = new Set(); // wie deze ronde al aan de beurt is geweest
  shown = new Set(); // welke letters als hint zichtbaar zijn
  ops = [];
  points = 0;
  timers = [];
  endsAt = 0;
  touched = Date.now();
  #seq = 0;

  constructor(code, { drawTime, rounds, set = 'alle' }, onChange = () => {}) {
    Object.assign(this, { code, drawTime, rounds, set, onChange, words: SETS[set] });
  }

  // ---- spelers ----

  // Geeft de speler terug, of een foutmelding als tekst.
  join(ws, { token, name }) {
    name = [...String(name ?? '').normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, 16).join('').trim();
    let p = this.players.find(q => q.token === token);
    if (!p) {
      if (!name) return 'Vul je naam in.';
      // Zelfde naam terwijl die speler geen verbinding heeft: dat is dezelfde speler op een andere browser.
      p = this.players.find(q => q.name.toLowerCase() === name.toLowerCase());
      if (p?.ws && p.ws !== ws) return 'Die naam is al bezet. Kies een andere.';
    }
    if (!p) {
      if (this.players.length >= MAX_PLAYERS) return `Deze lobby zit vol (${MAX_PLAYERS} spelers).`;
      p = { id: ++this.#seq, token: randomBytes(16).toString('hex'), name, score: 0, gain: 0, guessed: false };
      this.players.push(p);
    }
    const old = p.ws;
    p.ws = ws;
    p.online = true;
    clearTimeout(p.grace);
    if (old && old !== ws) old.close(4000, 'replaced');
    send(ws, { t: 'joined', code: this.code, token: p.token, name: p.name });
    if (p.id === this.drawer) send(ws, { t: 'ops', turn: this.turn, ops: this.ops });
    if (this.phase === 'paused' && this.online().length > 1) this.nextTurn();
    else this.sync();
    return p;
  }

  online() {
    return this.players.filter(p => p.online);
  }

  // Verbinding weg. Even wachten voor we iemand als weggevallen zien: verversen of een wifi-hikje kost dan geen beurt.
  drop(p, ws) {
    if (p.ws !== ws) return;
    p.ws = null;
    p.grace = setTimeout(() => this.away(p), T.grace);
  }

  away(p) {
    clearTimeout(p.grace);
    p.online = false;
    if (p.id === this.drawer && ['choosing', 'drawing'].includes(this.phase)) return this.endTurn('left');
    this.sync();
    this.checkAllGuessed();
  }

  // Bewust weggaan. Voor het spel begint verdwijnt de speler, daarna blijft de score staan.
  leave(p) {
    p.ws = null;
    if (this.phase === 'lobby') return this.remove(p);
    this.away(p);
  }

  remove(p) {
    p.ws?.close(4001, 'kicked');
    p.ws = null;
    this.players = this.players.filter(q => q !== p);
    this.away(p);
  }

  // ---- verloop van het spel ----

  setWords(text) {
    if (!['lobby', 'ended'].includes(this.phase) || text === this.customText) return;
    const words = parseWords(text);
    this.customText = text;
    this.words = words.length ? words : SETS[this.set];
    this.used.clear();
    this.sync();
  }

  start() {
    if (!['lobby', 'ended'].includes(this.phase) || this.online().length < 2) return;
    this.players = this.players.filter(p => p.online); // wie weg is houdt geen plek bezet; terugkomen kan altijd
    for (const p of this.players) p.score = 0;
    this.round = 1;
    this.drawn.clear();
    this.nextTurn();
  }

  // Er loopt altijd maar één fase tegelijk; een nieuwe fase ruimt de timers van de vorige op.
  enter(phase, ms = 0, done) {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.phase = phase;
    this.total = ms;
    this.endsAt = Date.now() + ms;
    if (done) this.after(ms, done);
  }

  after(ms, fn) {
    this.timers.push(setTimeout(fn, ms));
  }

  nextTurn() {
    this.ops = [];
    this.points = 0;
    this.word = this.drawer = this.reason = null;
    this.shown.clear();
    for (const p of this.players) Object.assign(p, { gain: 0, guessed: false });
    for (const tv of this.tvs) send(tv, { t: 'ops', ops: [] });

    const last = this.round >= this.rounds;
    if (last && this.players.every(p => this.drawn.has(p.id))) return this.finish();
    if (this.online().length < 2) {
      this.enter('paused');
      return this.sync();
    }
    let next = this.online().find(p => !this.drawn.has(p.id));
    if (!next) {
      if (last) return this.finish();
      this.round++;
      this.drawn.clear();
      next = this.online()[0];
    }
    this.turn++;
    this.drawn.add(next.id);
    this.drawer = next.id;
    this.choices = this.pickWords();
    send(next.ws, { t: 'ops', turn: this.turn, ops: [] });
    this.enter('choosing', T.choose, () => this.choose(next, randomInt(this.choices.length)));
    this.sync();
  }

  pickWords() {
    let free = this.words.filter(w => !this.used.has(w));
    if (!free.length) { // pas opnieuw beginnen als echt alles is geweest; daarvoor desnoods minder keus
      this.used.clear();
      free = [...this.words];
    }
    return Array.from({ length: Math.min(3, free.length) }, () => free.splice(randomInt(free.length), 1)[0]);
  }

  choose(p, i) {
    if (this.phase !== 'choosing' || p.id !== this.drawer || !Number.isInteger(i) || !this.choices[i]) return;
    this.word = this.choices[i];
    this.used.add(this.word);
    const ms = this.drawTime * 1000;
    this.enter('drawing', ms, () => this.endTurn('time'));
    // Hints: één letter per drie, hooguit drie, verspreid over de tweede helft van de tijd.
    const letters = [...this.word].flatMap((ch, k) => isLetter(ch) ? [k] : []);
    const hints = Math.min(3, Math.floor(letters.length / 3));
    for (let h = 0; h < hints; h++) {
      const k = letters.splice(randomInt(letters.length), 1)[0];
      this.after(ms * (0.4 + 0.5 * h / hints), () => {
        this.shown.add(k);
        this.sync();
      });
    }
    this.sync();
  }

  guess(p, text) {
    const g = norm(String(text ?? '').slice(0, 60)), w = this.word && norm(this.word);
    if (this.phase !== 'drawing' || p.id === this.drawer || p.guessed || !g) return;
    if (g !== w) {
      text = String(text).slice(0, 60).trim();
      const close = isClose(g, w);
      send(p.ws, { t: 'miss', text, close });
      // De tv verklapt het niet: een bijna goed antwoord, of een waar het woord in zit, komt er niet op.
      return g.includes(w) ? undefined : this.feed(close ? { name: p.name, close } : { name: p.name, text });
    }
    p.guessed = true;
    p.gain = Math.round(50 + 450 * Math.max(0, this.endsAt - Date.now()) / this.total);
    p.score += p.gain;
    this.feed({ name: p.name });
    this.sync();
    this.checkAllGuessed();
  }

  feed(m) {
    for (const tv of this.tvs) send(tv, { t: 'guess', ...m });
  }

  checkAllGuessed() {
    if (this.phase !== 'drawing') return;
    const guessers = this.online().filter(p => p.id !== this.drawer);
    if (guessers.length && guessers.every(p => p.guessed)) this.endTurn('all');
  }

  // De tekenaar krijgt het gemiddelde van wat de raders verdienden; wie het niet raadde telt als nul.
  endTurn(reason) {
    const drawer = this.players.find(p => p.id === this.drawer);
    const guessers = this.players.filter(p => p !== drawer && (p.online || p.guessed));
    if (drawer && guessers.length) {
      drawer.gain = Math.round(guessers.reduce((sum, p) => sum + p.gain, 0) / guessers.length);
      drawer.score += drawer.gain;
    }
    this.reason = reason;
    this.enter('reveal', reason === 'left' ? T.reveal / 2 : T.reveal, () => this.nextTurn());
    this.sync();
  }

  finish() {
    if (['lobby', 'ended'].includes(this.phase)) return;
    this.drawer = this.word = null;
    this.enter('ended');
    this.sync();
  }

  close() {
    this.enter('closed');
    for (const p of this.players) {
      clearTimeout(p.grace);
      p.ws?.close(4002, 'closed');
      p.ws = null;
    }
    for (const tv of this.tvs) tv.close(4002, 'closed');
  }

  // ---- tekenen ----

  draw(p, m) {
    if (this.phase !== 'drawing' || p.id !== this.drawer) return;
    const out = { o: m.o };
    if (['s', 'm', 'f'].includes(m.o)) {
      if (!Array.isArray(m.p) || !m.p.length || m.p.length % 2 || m.p.length > 2000 || !m.p.every(Number.isFinite)) return;
      this.points += m.p.length;
      if (this.points > 200000) return; // ruim tien keer een volle tekening; beschermt het geheugen
      const edge = m.o === 'f' ? 0 : 100; // een streek mag een stukje van het vel af lopen
      out.p = m.p.map((v, i) => Math.round(Math.min(Math.max(v, 0 - edge), (i % 2 ? H - 1 : W - 1) + edge)));
      if (m.o === 'f') out.p.length = 2;
      if (m.o !== 'm') {
        if (!Number.isInteger(m.c) || !COLORS[m.c]) return;
        out.c = m.c;
      }
      if (m.o === 's') out.w = Math.min(Math.max(Number(m.w) || 8, 2), 200);
    } else if (!['e', 'x', 'u'].includes(m.o)) return;
    if (this.ops.length >= 5000 && m.o !== 'u') return;
    record(this.ops, out);
    for (const tv of this.tvs) send(tv, { t: 'd', ...out });
  }

  // ---- wat iedereen te zien krijgt ----

  watch(ws) {
    this.tvs.add(ws);
    send(ws, { t: 'ops', ops: this.ops });
    send(ws, this.view());
  }

  // Het woord gaat alleen naar de tekenaar en wie het al raadde, nooit naar de tv of het adminpaneel.
  view(p) {
    const drawing = this.phase === 'drawing', mine = p && p.id === this.drawer;
    return {
      t: 'state',
      me: p?.id,
      code: this.code,
      phase: this.phase,
      round: this.round,
      rounds: this.rounds,
      turn: this.turn,
      left: Math.max(0, this.endsAt - Date.now()),
      drawer: this.drawer,
      reason: this.reason,
      hint: drawing ? [...this.word].map((ch, i) => isLetter(ch) && !this.shown.has(i) ? '_' : ch).join('') : undefined,
      word: this.phase === 'reveal' || drawing && (mine || p?.guessed) ? this.word : undefined,
      choices: this.phase === 'choosing' && mine ? this.choices : undefined,
      players: this.players.map(({ id, name, score, gain, guessed, online }) => ({ id, name, score, gain, guessed, online })),
    };
  }

  sync() {
    this.touched = Date.now();
    for (const p of this.players) send(p.ws, this.view(p));
    for (const tv of this.tvs) send(tv, this.view());
    this.onChange();
  }
}
