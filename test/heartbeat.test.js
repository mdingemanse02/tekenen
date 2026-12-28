// Wifi valt weg zonder dat de verbinding netjes sluit: de hartslag moet dat merken.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

process.env.ADMIN_PASSWORD = 'geheim';
process.env.PORT = 0;
const { Lobby, T } = await import('../game.js');
Object.assign(T, { grace: 50, beat: 300 });
const { lobbies, server } = await import('../server.js');

test('tekenaar zonder teken van leven verliest de beurt', async () => {
  if (!server.listening) await once(server, 'listening');
  const l = new Lobby('TEST', { drawTime: 60, rounds: 1 });
  lobbies.set('TEST', l);
  const join = async (name, options) => {
    const ws = new WebSocket(`ws://localhost:${server.address().port}/ws`, options);
    await once(ws, 'open');
    ws.send(JSON.stringify({ t: 'join', code: 'TEST', name }));
    await once(ws, 'message');
  };
  await join('Stil', { autoPong: false });
  await join('Bram');
  await join('Cees');
  l.start();
  assert.equal(l.players.find(p => p.id === l.drawer).name, 'Stil');
  for (let i = 0; i < 100 && l.phase === 'choosing'; i++) await sleep(100);
  assert.equal(l.reason, 'left');
  assert.deepEqual(l.players.map(p => p.online), [false, true, true]);
});
