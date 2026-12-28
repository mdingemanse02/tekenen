import { $, connect, el } from './net.js';

const cards = new Map(); // code -> kaart
const net = connect('/ws/admin', {
  open: () => {},
  message: m => m.t === 'lobbies' && render(m.lobbies),
});

$('create').onsubmit = e => {
  e.preventDefault();
  net.send({ t: 'create', drawTime: $('drawTime').valueAsNumber, rounds: $('rounds').valueAsNumber, set: $('set').value });
};

const WORDS = { alle: 'alle standaardwoorden', gewoon: 'de gewone woorden', lastig: 'de iets lastigere woorden' };
const STATUS = { lobby: 'Wacht op spelers', choosing: 'Bezig', drawing: 'Bezig', reveal: 'Bezig', paused: 'Pauze, te weinig spelers', ended: 'Afgelopen' };

function render(lobbies) {
  for (const [code, card] of cards) {
    if (lobbies.some(l => l.code === code)) continue;
    card.remove();
    cards.delete(code);
  }
  for (const l of lobbies) update(cards.get(l.code) ?? create(l), l);
}

function create({ code }) {
  const card = $('card').content.firstElementChild.cloneNode(true), q = s => card.querySelector(s);
  cards.set(code, card);
  $('lobbies').prepend(card);
  q('.code').textContent = code;
  q('.tv').href = `/tv/${code}`;

  // Woorden worden vanzelf bewaard; starten stuurt eerst nog wat hier getypt en niet bevestigd is.
  let timer;
  card.save = () => {
    clearTimeout(timer);
    if (card.dirty) net.send({ t: 'words', code, text: q('textarea').value });
  };
  q('textarea').oninput = () => {
    card.dirty = true;
    clearTimeout(timer);
    timer = setTimeout(card.save, 400);
  };
  q('.start').onclick = () => {
    card.save();
    net.send({ t: 'start', code });
  };
  q('.stop').onclick = () => confirm('Spel stoppen en de eindstand tonen?') && net.send({ t: 'stop', code });
  q('.close').onclick = () => confirm(`Lobby ${code} sluiten? Alle spelers gaan eruit.`) && net.send({ t: 'close', code });
  return card;
}

function update(card, l) {
  const q = s => card.querySelector(s), idle = ['lobby', 'ended'].includes(l.phase);
  const online = l.players.filter(p => p.online).length;
  q('.status').textContent = STATUS[l.phase] + (idle ? '' : `, ronde ${l.round}`);
  q('.settings').textContent = `${l.drawTime} seconden per beurt, ${l.rounds} ${l.rounds === 1 ? 'ronde' : 'rondes'}`;
  q('.count').textContent = `${l.players.length} van 25 spelers`;
  q('.players').replaceChildren(...l.players.map(p => {
    const li = el('li', p.online ? '' : 'off', p.online ? p.name : `${p.name} (weg)`);
    const kick = el('button');
    kick.innerHTML = '<svg viewBox="0 0 256 256"><path d="M208.49,191.51a12,12,0,0,1-17,17L128,145,64.49,208.49a12,12,0,0,1-17-17L111,128,47.51,64.49a12,12,0,0,1,17-17L128,111l63.51-63.52a12,12,0,0,1,17,17L145,128Z"/></svg>';
    kick.ariaLabel = `${p.name} verwijderen`;
    kick.onclick = () => confirm(`${p.name} uit de lobby halen?`) && net.send({ t: 'kick', code: l.code, id: p.id });
    li.append(kick);
    return li;
  }));
  // De server heeft het laatste woord, ook als de lijst op een ander scherm is ingetypt.
  const text = q('textarea');
  if (text.value === l.customText) card.dirty = false;
  else if (!card.dirty) text.value = l.customText;
  else if (idle) card.save();
  q('.words').hidden = !idle;
  q('.wordcount').textContent = l.words
    ? `Het spel gebruikt alleen ${l.words === 1 ? 'dit ene woord' : `deze ${l.words} woorden`}.`
    : 'Eén woord per regel, of met komma’s ertussen. Het spel gebruikt nu ' + WORDS[l.set] + '.';
  q('.start').hidden = !idle;
  q('.start').disabled = online < 2;
  q('.start').textContent = online < 2 ? 'Wacht op twee spelers' : l.phase === 'ended' ? 'Nog een keer spelen' : 'Spel starten';
  q('.stop').hidden = idle;
}
