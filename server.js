import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { extname } from 'node:path';
import { WebSocketServer } from 'ws';
import { Lobby, send, T } from './game.js';
import { SETS } from './words.js';

const { ADMIN_PASSWORD, PORT = 8080 } = process.env;
if (!ADMIN_PASSWORD) {
  console.error('ADMIN_PASSWORD ontbreekt. Zet die als environment variable.');
  process.exit(1);
}

// Alle lobby's leven in het geheugen: één onverwachte fout mag niet elk lopend spel meenemen.
process.on('uncaughtException', err => console.error(err));

export const lobbies = new Map();

// ---- pagina's ----

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const dir = new URL('./public/', import.meta.url);
const files = new Map(readdirSync(dir).map(name => [`/${name}`, readFileSync(new URL(name, dir))]));
files.set('/qrcode.js', readFileSync(new URL(import.meta.resolve('qrcode-generator'))));

// Cloudflare laat browsers scripts uren bewaren, wat we ook meesturen. Daarom staat de versie in het adres:
// zo krijgt een nieuwe pagina nooit een oud script. De imports (./net.js) gaan vanzelf mee.
const VERSION = createHash('sha256').update(Buffer.concat([...files.values()])).digest('hex').slice(0, 12);
for (const [name, body] of files) {
  if (name.endsWith('.html')) files.set(name, body.toString().replace(/(src|href)="\/(?=\w+\.\w+")/g, `$1="/${VERSION}/`));
}

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'",
};

function page(res, name, status = 200, change = s => s, keep = name.endsWith('.woff2')) {
  const type = TYPES[extname(name)];
  const body = files.get(name);
  res.writeHead(status, {
    ...HEADERS,
    'Content-Type': type,
    'Cache-Control': keep ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(type.startsWith('text/html') ? change(body) : body);
}

export const server = http.createServer((req, res) => {
  // Cloudflare vertelt hoe de bezoeker binnenkwam. Zonder https gaat het wachtwoord leesbaar over de lijn en blijft het scherm niet aan.
  if (req.headers['x-forwarded-proto'] === 'http') return res.writeHead(302, { Location: `https://${req.headers.host}${req.url}` }).end();
  const path = req.url.split('?')[0].replace(/(.)\/$/, '$1');
  if (path === '/admin' && req.method === 'POST') return login(req, res);
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
  if (path === '/') return page(res, '/index.html');
  if (path === '/admin') return page(res, isAdmin(req) ? '/admin.html' : '/login.html');
  if (/^\/tv\/\w+$/.test(path)) return page(res, '/tv.html');
  const name = path.replace(`/${VERSION}/`, '/');
  if (files.has(name) && !name.endsWith('.html')) return page(res, name, 200, undefined, name !== path || undefined);
  res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }).end();
});

// ---- inloggen voor het adminpaneel ----

const SESSION_MS = 7 * 24 * 3600e3;
const sessions = new Map(); // token -> verloopt op
const attempts = new Map(); // ip -> mislukte pogingen, elk kwartier leeg

// Bij IPv6 tellen alleen de eerste vier groepen: daarbinnen heeft een aansluiting onbeperkt adressen.
const address = req => (req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress).split(':').slice(0, 4).join(':');

const sha = s => createHash('sha256').update(s).digest();
const isAdmin = req => sessions.get(/(?:^|; )admin=(\w+)/.exec(req.headers.cookie)?.[1]) > Date.now();

async function login(req, res) {
  const ip = address(req);
  const fail = (status, text) => page(res, '/login.html', status, html => html.replace('<!--fout-->', text));
  let body = '';
  try {
    for await (const chunk of req) if ((body += chunk).length > 2000) return req.destroy();
  } catch {
    return; // verbinding halverwege verbroken
  }
  if ((attempts.get(ip) ?? 0) >= 10) return fail(429, 'Te vaak geprobeerd. Wacht een kwartier.');
  if (!timingSafeEqual(sha(new URLSearchParams(body).get('password') ?? ''), sha(ADMIN_PASSWORD))) {
    attempts.set(ip, (attempts.get(ip) ?? 0) + 1);
    return fail(401, 'Dat wachtwoord klopt niet.');
  }
  attempts.delete(ip);
  const token = randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_MS);
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.writeHead(303, {
    Location: '/admin',
    'Set-Cookie': `admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`,
  }).end();
}

setInterval(() => {
  attempts.clear();
  for (const [token, end] of sessions) if (end < Date.now()) sessions.delete(token);
  for (const [code, l] of lobbies) if (Date.now() - l.touched > SESSION_MS) closeLobby(code);
}, 15 * 60e3).unref();

// ---- websockets ----

const players = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
const admins = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  const wss = { '/ws': players, '/ws/admin': admins }[req.url];
  if (!wss) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    ws.alive = true;
    ws.count = 0;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    if (wss === players) onPlayer(ws, `code ${address(req)}`);
    else if (isAdmin(req)) onAdmin(ws);
    else ws.close(4401, 'login');
  });
});

// Hartslag: wie niet antwoordt is weg. Het tekstbericht laat de browser hetzelfde over ons merken.
setInterval(() => {
  for (const ws of [...players.clients, ...admins.clients]) {
    if (!ws.alive) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.count = 0;
    ws.ping();
    send(ws, { t: 'hb' });
  }
}, T.beat).unref();

function listen(ws, handle) {
  ws.on('message', data => {
    if (++ws.count > 1000) return ws.terminate(); // normaal tekenen is zo'n 150 berichten per hartslag
    try {
      const m = JSON.parse(data);
      if (m && typeof m === 'object') handle(m);
    } catch (err) {
      if (!(err instanceof SyntaxError)) console.error(err);
    }
  });
}

function onPlayer(ws, key) {
  let lobby, player;
  listen(ws, m => {
    if (m.t === 'join' || m.t === 'watch') {
      // Codes raden heeft geen zin: na 200 missers (de hele kamer deelt één adres) bestaat er even niets meer.
      const misses = attempts.get(key) ?? 0;
      const found = misses < 200 && lobbies.get(String(m.code ?? '').trim().toUpperCase());
      if (!found) {
        attempts.set(key, misses + 1);
        return send(ws, { t: 'gone' });
      }
      if (m.t === 'watch') {
        if (player) return;
        lobby?.tvs.delete(ws);
        lobby = found;
        return lobby.watch(ws);
      }
      const p = found.join(ws, m);
      if (typeof p === 'string') return send(ws, { t: 'error', text: p });
      if (player && player !== p) lobby.leave(player);
      lobby?.tvs.delete(ws);
      [lobby, player] = [found, p];
    } else if (player?.ws === ws) {
      if (m.t === 'guess') lobby.guess(player, m.text);
      else if (m.t === 'choose') lobby.choose(player, m.i);
      else if (m.t === 'd') lobby.draw(player, m);
      else if (m.t === 'leave') {
        lobby.leave(player);
        player = null;
      }
    }
  });
  ws.on('close', () => {
    lobby?.tvs.delete(ws);
    if (player) lobby.drop(player, ws);
  });
}

// ---- adminpaneel ----

function overview() {
  return {
    t: 'lobbies',
    lobbies: [...lobbies.values()].map(l => {
      const { code, phase, round, rounds, players } = l.view();
      return { code, phase, round, rounds, players, drawTime: l.drawTime, set: l.set, customText: l.customText, words: l.words === SETS[l.set] ? 0 : l.words.length };
    }),
  };
}

function syncAdmins() {
  for (const ws of admins.clients) send(ws, overview());
}

function closeLobby(code) {
  lobbies.get(code)?.close();
  lobbies.delete(code);
  syncAdmins();
}

function newCode() {
  // Geen klinkers (geen toevallige woorden) en geen tekens die op elkaar lijken.
  const code = Array.from({ length: 4 }, () => 'BCDFGHJKLMNPRSTVWXZ'[randomInt(19)]).join('');
  return lobbies.has(code) ? newCode() : code;
}

const within = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function onAdmin(ws) {
  send(ws, overview());
  listen(ws, m => {
    if (m.t === 'create') {
      if (!within(m.drawTime, 15, 300) || !within(m.rounds, 1, 10)) return;
      if (!Object.hasOwn(SETS, m.set)) m.set = 'alle';
      const code = newCode();
      lobbies.set(code, new Lobby(code, m, syncAdmins));
      return syncAdmins();
    }
    const l = lobbies.get(m.code);
    if (!l) return;
    if (m.t === 'words') l.setWords(String(m.text ?? ''));
    else if (m.t === 'start') l.start();
    else if (m.t === 'stop') l.finish();
    else if (m.t === 'close') closeLobby(m.code);
    else if (m.t === 'kick') {
      const p = l.players.find(q => q.id === m.id);
      if (p) l.remove(p);
    }
  });
}

server.listen(PORT, () => console.log(`Tekenen draait op poort ${server.address().port}`));
