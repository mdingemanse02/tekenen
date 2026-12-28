// Echte server, echte websockets: 25 spelers en een tv spelen samen een spel uit.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { before, test } from 'node:test';
import { WebSocket } from 'ws';

process.env.ADMIN_PASSWORD = 'geheim';
process.env.PORT = 0;
const { T } = await import('../game.js');
const { lobbies, server } = await import('../server.js');
const { SETS } = await import('../words.js');
Object.assign(T, { choose: 5000, reveal: 50, grace: 50 });

let base, cookie;
before(async () => {
  if (!server.listening) await once(server, 'listening');
  base = `localhost:${server.address().port}`;
});

const login = (password, ip = '1.1.1.1') => fetch(`http://${base}/admin`, {
  method: 'POST', redirect: 'manual', body: new URLSearchParams({ password }), headers: { 'cf-connecting-ip': ip, 'x-forwarded-proto': 'https' },
});

async function client(path = '/ws', options = {}) {
  const ws = new WebSocket(`ws://${base}${path}`, options);
  ws.all = [];
  const waiting = new Set();
  ws.on('message', d => {
    const m = JSON.parse(d);
    ws.all.push(m);
    for (const w of waiting) if (w.test(m)) { waiting.delete(w); w.resolve(m); }
  });
  ws.say = m => ws.send(JSON.stringify(m));
  ws.until = test => {
    const hit = ws.all.findLast(test);
    return hit ? Promise.resolve(hit) : new Promise((resolve, reject) => {
      const w = { test, resolve };
      waiting.add(w);
      setTimeout(() => reject(new Error(`Niet gekomen: ${test}, laatste: ${JSON.stringify(ws.all.at(-1))?.slice(0, 500)}`)), 4000).unref();
    });
  };
  await once(ws, 'open');
  return ws;
}
const state = phase => m => m.t === 'state' && m.phase === phase;

test('pagina’s en beveiliging van het adminpaneel', async () => {
  for (const [path, text] of [['/', 'id="joinform"'], ['/tv/ABCD', 'id="scores"'], ['/admin', 'name="password"'], ['/paper.js', 'class Paper'], ['/qrcode.js', 'export default qrcode']]) {
    const res = await fetch(`http://${base}${path}`);
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes(text), path);
  }
  assert.equal((await fetch(`http://${base}/admin.html`, { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(`http://${base}/..%2fserver.js`, { redirect: 'manual' })).status, 302);

  assert.equal((await login('fout')).status, 401);
  const ok = await login('geheim');
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict.*Secure/);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  const admin = await fetch(`http://${base}/admin`, { headers: { cookie } });
  assert.ok((await admin.text()).includes('id="create"'));

  // Een oud script in de browser kent de woordenkeuze niet: de knop moet dan nog steeds werken.
  const old = await client('/ws/admin', { headers: { cookie } });
  old.say({ t: 'create', drawTime: 80, rounds: 3 });
  const { code: made } = (await old.until(m => m.lobbies?.length)).lobbies[0];
  assert.equal(lobbies.get(made).words, SETS.alle);
  old.say({ t: 'close', code: made });
  await old.until(m => m.lobbies?.length === 0 && !lobbies.size);

  for (let i = 0; i < 10; i++) await login('fout', '2.2.2.2');
  assert.equal((await login('geheim', '2.2.2.2')).status, 429);

  const intruder = await client('/ws/admin');
  const [code] = await once(intruder, 'close');
  assert.equal(code, 4401);
});

test('scripts hebben de versie in hun adres, zodat een cache nooit een oude bij een nieuwe pagina geeft', async () => {
  for (const [path, headers] of [['/'], ['/tv/ABCD'], ['/admin'], ['/admin', { cookie }]]) {
    const html = await (await fetch(`http://${base}${path}`, { headers })).text();
    const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
    assert.ok(urls.length > 1, path);
    for (const url of urls) {
      assert.match(url, /^\/[0-9a-f]{12}\/\w+\.\w+$/, path);
      const res = await fetch(`http://${base}${url}`, { redirect: 'manual' });
      assert.equal(res.status, 200, url);
      assert.match(res.headers.get('cache-control'), /immutable/);
      for (const [, file] of (await res.text()).matchAll(/^import .* from '(.+)';$/gm)) {
        assert.equal((await fetch(new URL(file, `http://${base}${url}`), { redirect: 'manual' })).status, 200, file);
      }
    }
  }
  assert.equal((await fetch(`http://${base}/paper.js`)).headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`http://${base}/000000000000/admin.js`, { redirect: 'manual' })).status, 302);
});

test('spel met 25 spelers en een tv', async () => {
  const admin = await client('/ws/admin', { headers: { cookie } });
  admin.say({ t: 'create', drawTime: 60, rounds: 1, set: 'lastig' });
  const { code } = (await admin.until(m => m.lobbies?.length)).lobbies[0];
  assert.equal(lobbies.get(code).words.length, 300);
  assert.match(code, /^[A-Z]{4}$/);
  admin.say({ t: 'words', code, text: Array.from({ length: 80 }, (_, i) => `geheimwoord${i}`).join('\n') });

  const tv = await client();
  tv.say({ t: 'watch', code });
  const players = await Promise.all(Array.from({ length: 25 }, async (_, i) => {
    const ws = await client();
    ws.say({ t: 'join', code: code.toLowerCase(), name: `S${i}` });
    Object.assign(ws, await ws.until(m => m.t === 'joined'));
    return ws;
  }));
  const late = await client();
  late.say({ t: 'join', code, name: 'Te laat' });
  assert.match((await late.until(m => m.t === 'error')).text, /vol/);
  late.say({ t: 'join', code: 'ZZZZ', name: 'X' });
  await late.until(m => m.t === 'gone');

  admin.say({ t: 'start', code });
  const drawers = new Set();
  let refreshed = false;
  for (let turn = 1; turn <= 25; turn++) {
    const d = await Promise.any(players.map(async p => {
      await p.until(m => m.turn === turn && m.choices);
      return p;
    }));
    drawers.add(d.name);
    d.say({ t: 'choose', i: 1 });
    const { word } = await d.until(m => m.turn === turn && m.phase === 'drawing');
    d.say({ t: 'd', o: 's', c: 1, w: 8, p: [turn, turn] });
    d.say({ t: 'd', o: 'm', p: [50, 50, 60, 60] });
    d.say({ t: 'd', o: 'e' });
    await tv.until(m => m.t === 'd' && m.o === 's' && m.p[0] === turn);

    // Halverwege: een speler sluit de browser en komt terug met zijn token.
    if (turn === 5) {
      const i = players.findIndex(p => p !== d), old = players[i];
      const before = lobbies.get(code).players.find(p => p.name === old.name).score;
      assert.ok(before > 0);
      old.terminate();
      const back = await client();
      back.say({ t: 'join', code, token: old.token });
      Object.assign(back, await back.until(m => m.t === 'joined'));
      const s = await back.until(state('drawing'));
      assert.equal(back.name, old.name);
      assert.equal(s.players.find(p => p.id === s.me).score, before);
      players[i] = back;
      refreshed = true;
    }
    for (const p of players) if (p !== d) p.say({ t: 'guess', text: word });
    await tv.until(m => m.turn === turn && m.phase === 'reveal' && m.word === word);
  }
  assert.ok(refreshed);
  assert.equal(drawers.size, 25);
  const end = await tv.until(state('ended'));
  assert.ok(end.players.every(p => p.score > 0));

  // De tv en het adminpaneel kregen het woord nooit te zien voor de uitslag.
  for (const m of tv.all) if (m.phase !== 'reveal') assert.ok(!JSON.stringify(m).includes('geheimwoord'), JSON.stringify(m));
  for (const m of admin.all) for (const l of m.lobbies ?? []) assert.ok(!JSON.stringify({ ...l, customText: '' }).includes('geheimwoord'));

  admin.say({ t: 'close', code });
  const [closed] = await once(tv, 'close');
  assert.equal(closed, 4002);
});
