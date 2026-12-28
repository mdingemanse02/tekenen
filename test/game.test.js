import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isClose, Lobby, MAX_PLAYERS, norm, parseWords, T } from '../game.js';
import { SETS } from '../words.js';

Object.assign(T, { choose: 10000, reveal: 40, grace: 20 });

const socket = () => ({
  readyState: 1,
  sent: [],
  send(s) { this.sent.push(JSON.parse(s)); },
  close(code) { this.code = code; },
  last(t) { return this.sent.findLast(m => m.t === t); },
});

function game(n, { rounds = 1, drawTime = 80 } = {}) {
  const l = new Lobby('TEST', { drawTime, rounds });
  const ps = Array.from({ length: n }, (_, i) => l.join(socket(), { name: `Speler ${i + 1}` }));
  return { l, ps, stop: () => l.close() };
}
const drawerOf = l => l.players.find(p => p.id === l.drawer);

test('raden kijkt niet naar hoofdletters, accenten en leestekens', () => {
  assert.equal(norm(' Pinguïn '), norm('PINGUIN'));
  assert.equal(norm('T-shirt'), norm('t shirt'));
  assert.equal(norm('een Vlinder'), 'vlinder');
  assert.equal(norm('De Efteling'), norm('efteling'));
  assert.equal(norm('deken'), 'deken');
  assert.ok(isClose('kasteel', 'kastel') && isClose('kat', 'kar') && isClose('aap', 'aaap'));
  assert.ok(!isClose('kat', 'kat') && !isClose('kat', 'hond') && !isClose('ei', 'ui') && !isClose('huis', 'muur'));
});

test('eigen woordenlijst: regels en komma’s, zonder dubbele of lege', () => {
  assert.deepEqual(parseWords('kat, Hond\n\n kat ;\r\nrode  auto,!!!'), ['kat', 'Hond', 'rode auto']);
  assert.equal(new Set(SETS.alle.map(norm)).size, SETS.alle.length);
  assert.equal(SETS.lastig.length, 300);
});

test('eigen lijst vervangt de standaardwoorden volledig', () => {
  const { l, stop } = game(3, { rounds: 10 });
  l.setWords('aaa,bbb,ccc,ddd');
  l.start();
  let seen;
  for (let i = 0; i < 20; i++) {
    if (i % 4 === 0) seen = new Set();
    assert.equal(l.choices.length, Math.min(3, 4 - i % 4));
    for (const w of l.choices) assert.ok(['aaa', 'bbb', 'ccc', 'ddd'].includes(w));
    l.choose(drawerOf(l), 0);
    assert.ok(!seen.has(l.word), 'geen herhaling zolang er nieuwe woorden zijn');
    seen.add(l.word);
    l.nextTurn();
  }
  stop();
});

test('volledig spel: iedereen tekent elke ronde één keer, punten kloppen', async () => {
  const { l, ps, stop } = game(3, { rounds: 2 });
  l.start();
  const order = [];
  while (l.phase !== 'ended') {
    const d = drawerOf(l);
    order.push(d.name);
    l.choose(d, 0);
    const word = l.word;
    for (const p of ps) {
      l.guess(p, 'zomaar iets');
      if (p === d) assert.equal(p.ws.last('state').word, word);
      else assert.ok(!JSON.stringify(p.ws.last('state')).includes(word));
      l.guess(p, word.toUpperCase());
    }
    assert.equal(l.phase, 'reveal');
    assert.equal(l.reason, 'all');
    assert.ok(d.gain > 400 && d.gain <= 500);
    await sleep(60);
  }
  assert.deepEqual(order, ['Speler 1', 'Speler 2', 'Speler 3', 'Speler 1', 'Speler 2', 'Speler 3']);
  assert.ok(ps.every(p => p.score > 2400));
  stop();
});

test('tekenaar valt weg: beurt gaat door, terugkomen behoudt naam en score', async () => {
  const { l, ps, stop } = game(4, { rounds: 2 });
  l.start();
  const d = ps[0];
  l.choose(d, 0);
  l.guess(ps[1], l.word);
  const { score, token } = ps[1];
  assert.ok(score > 0);

  l.drop(d, d.ws);
  await sleep(10);
  assert.equal(l.phase, 'drawing', 'een hikje kost geen beurt');
  await sleep(20);
  assert.equal(l.phase, 'reveal');
  assert.equal(l.reason, 'left');
  await sleep(40);
  assert.equal(l.drawer, ps[1].id);

  // Terug met token, en terug met alleen dezelfde naam.
  l.drop(ps[1], ps[1].ws);
  assert.equal(l.join(socket(), { token }), ps[1]);
  assert.equal(ps[1].score, score);
  assert.equal(l.join(socket(), { name: 'speler 1' }), d);
  assert.equal(l.players.length, 4);
  stop();
});

test('verversen binnen de marge: tekenaar houdt beurt en tekening', async () => {
  const { l, ps, stop } = game(2);
  l.start();
  l.choose(ps[0], 0);
  l.draw(ps[0], { o: 's', c: 0, w: 8, p: [10, 10] });
  l.drop(ps[0], ps[0].ws);
  const ws = socket();
  l.join(ws, { token: ps[0].token });
  await sleep(40);
  assert.equal(l.phase, 'drawing');
  assert.deepEqual(ws.last('ops').ops, [{ c: 0, w: 8, p: [10, 10] }]);
  stop();
});

test('iedereen offline: spel pauzeert en gaat verder in plaats van af te lopen', async () => {
  const { l, ps, stop } = game(3, { rounds: 2 });
  l.start();
  l.choose(ps[0], 0);
  for (const p of ps) l.drop(p, p.ws);
  await sleep(100);
  assert.equal(l.phase, 'paused');
  l.join(socket(), { token: ps[1].token });
  assert.equal(l.phase, 'paused');
  l.join(socket(), { token: ps[2].token });
  assert.equal(l.phase, 'choosing');
  assert.equal(l.drawer, ps[1].id);
  assert.equal(l.round, 1);
  stop();
});

test('laatste rader die nog niets had valt weg: beurt is klaar', async () => {
  const { l, ps, stop } = game(3);
  l.start();
  l.choose(ps[0], 0);
  l.guess(ps[1], l.word);
  l.remove(ps[2]);
  assert.equal(l.phase, 'reveal');
  stop();
});

test('vol bij 25, naam moet vrij zijn', () => {
  const { l, ps, stop } = game(MAX_PLAYERS);
  assert.equal(MAX_PLAYERS, 25);
  assert.match(l.join(socket(), { name: 'Nog een' }), /vol/);
  assert.match(l.join(socket(), { name: 'SPELER 3' }), /bezet/);
  assert.match(l.join(socket(), { name: '  ' }), /naam/);
  l.remove(ps[4]);
  assert.equal(typeof l.join(socket(), { name: 'Nog een' }), 'object');
  stop();
});

test('dubbel tikken op Meedoen is één speler; wie weg is houdt bij een nieuw spel geen plek bezet', () => {
  const { l, ps, stop } = game(3);
  assert.equal(l.join(ps[0].ws, { name: 'Speler 1' }), ps[0]);
  l.start();
  l.finish();
  l.leave(ps[2]);
  l.start();
  assert.deepEqual(l.players, [ps[0], ps[1]]);
  stop();
});

test('de tv verklapt het woord niet via foute antwoorden', () => {
  const { l, ps, stop } = game(2);
  const tv = socket();
  l.watch(tv);
  l.setWords('vlinder');
  l.start();
  l.choose(ps[0], 0);
  for (const t of ['vlinde', 'vlinders', 'vlinder denk ik', 'olifant']) l.guess(ps[1], t);
  assert.deepEqual(tv.sent.filter(m => m.t === 'guess'), [
    { t: 'guess', name: 'Speler 2', close: true }, { t: 'guess', name: 'Speler 2', text: 'olifant' }]);
  l.guess(ps[1], 'een vlinder');
  assert.equal(l.reason, 'all');
  stop();
});

test('hints verschijnen, maar nooit het hele woord', async () => {
  const { l, ps, stop } = game(2, { drawTime: 0.2 });
  l.setWords('pannenkoek');
  l.start();
  l.choose(ps[0], 0);
  assert.equal(ps[1].ws.last('state').hint, '__________');
  await sleep(180);
  assert.equal(ps[1].ws.last('state').hint.replaceAll('_', '').length, 3);
  stop();
});

test('alleen de tekenaar tekent, en onzin komt er niet door', () => {
  const { l, ps, stop } = game(2);
  const tv = socket();
  l.watch(tv);
  l.start();
  l.choose(ps[0], 0);
  l.draw(ps[1], { o: 's', c: 0, w: 8, p: [1, 1] });
  for (const m of [{ o: '' }, { o: 'sm' }, { o: 's', c: 'length', w: 8, p: [1, 1] }, { o: 's', c: 99, p: [1, 1] },
    { o: 's', c: 0, p: [1] }, { o: 's', c: 0, p: ['a', 1] }, { o: 'm', p: null }, { o: 'f', c: 1, p: [] }]) l.draw(ps[0], m);
  assert.deepEqual(l.ops, []);
  assert.equal(tv.last('d'), undefined);
  l.draw(ps[0], { o: 's', c: 0, w: 8, p: [1.4, 99999] });
  l.draw(ps[0], { o: 'm', p: [5, 5] });
  l.draw(ps[0], { o: 'f', c: 2, p: [-5, 5000] });
  assert.deepEqual(l.ops, [{ c: 0, w: 8, p: [1, 999, 5, 5] }, { c: 2, f: [0, 899] }]);
  l.draw(ps[0], { o: 'x' });
  l.draw(ps[0], { o: 'u' });
  l.draw(ps[0], { o: 'u' });
  assert.equal(l.ops.length, 1);
  assert.equal(tv.sent.filter(m => m.t === 'd').length, 6);
  stop();
});
