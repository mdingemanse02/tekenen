import { $, clock, connect, el, ranked } from './net.js';
import { Paper } from './paper.js';
import qrcode from './qrcode.js';

const code = location.pathname.split('/')[2].toUpperCase();
const paper = new Paper($('paper'));
const setTime = clock($('time'));
let turn;

for (const e of document.querySelectorAll('.code')) e.textContent = code;
document.querySelector('.host').textContent = location.host;
const qr = qrcode(0, 'M');
qr.addData(`${location.origin}/?code=${code}`);
qr.make();
$('qr').innerHTML = qr.createSvgTag({ cellSize: 1, margin: 4, scalable: true });

const net = connect('/ws', {
  open: () => net.send({ t: 'watch', code }),
  message(m) {
    if (m.t === 'state') render(m);
    else if (m.t === 'ops') paper.set(m.ops);
    else if (m.t === 'd') paper.apply(m);
    else if (m.t === 'guess') {
      const text = m.text ? `${m.name}: ${m.text}` : m.close ? `${m.name} is er bijna` : `${m.name} heeft het geraden`;
      $('feed').prepend(el('li', m.text || m.close ? '' : 'ok', text));
      while ($('feed').children.length > 12) $('feed').lastChild.remove();
    } else if (m.t === 'gone') gone();
  },
  closed: gone,
});

function gone() {
  cover('Deze lobby is gesloten', 'Open de tv-weergave opnieuw vanuit het adminpaneel.');
}

function cover(title, text, join = false) {
  $('covertitle').firstChild.data = title;
  $('covertext').textContent = text;
  $('covercode').hidden = $('qr').hidden = !join;
  $('names').replaceChildren();
  $('names').className = '';
  $('cover').hidden = false;
}

function note(title, text) {
  $('notetitle').textContent = title;
  $('notetext').textContent = text;
  $('note').hidden = false;
}

function render(s) {
  const players = ranked(s.players);
  const drawer = s.players.find(p => p.id === s.drawer)?.name ?? 'De tekenaar';
  $('cover').hidden = $('note').hidden = true;
  setTime(s.left);
  if (s.turn !== turn) $('feed').replaceChildren();
  turn = s.turn;

  if (s.phase === 'lobby') {
    cover('Doe mee', `Scan de QR-code, of ga naar ${location.host} en vul deze code in.`, true);
    return $('names').append(...s.players.map(p => el('li', p.online ? '' : 'off', p.name)));
  }
  if (s.phase === 'ended') {
    const best = players[0]?.score;
    const winners = players.filter(p => p.score === best).map(p => p.name);
    cover(winners.length > 3 ? 'Gelijkspel' : `${winners.join(' en ')} ${winners.length > 1 ? 'winnen' : 'wint'}`, `Meedoen met het volgende spel? Ga naar ${location.host}, code ${code}.`);
    $('names').className = 'final';
    $('names').style.setProperty('--rows', Math.ceil(players.length / Math.ceil(players.length / 9)));
    return $('names').append(...players.map(p => {
      const li = el('li', p.score === best ? 'win' : '');
      li.append(el('span', '', `${place(p, players)}. ${p.name}`), el('b', '', p.score));
      return li;
    }));
  }

  $('round').replaceChildren(`Ronde ${s.round} van ${s.rounds}`, el('b', '', s.phase === 'paused' ? '' : drawer));
  $('time').style.visibility = ['choosing', 'drawing'].includes(s.phase) ? '' : 'hidden';
  renderWord(s);
  renderScores(s, players);

  if (s.phase === 'paused') note('Even wachten', 'We gaan verder zodra er twee spelers verbonden zijn.');
  else if (s.phase === 'choosing') note(`${drawer} kiest een woord`, `Ronde ${s.round} van ${s.rounds}`);
  else if (s.reason === 'left') note(`${drawer} viel weg`, 'De beurt gaat naar de volgende speler.');
}

const place = (p, players) => 1 + players.filter(q => q.score > p.score).length;

function renderWord(s) {
  const reveal = s.phase === 'reveal' && s.word;
  const text = reveal ? s.word : s.hint ?? '';
  $('word').classList.toggle('plain', !!reveal);
  $('word').replaceChildren(...(reveal ? ['Het was ', el('b', '', text)] : [text]));
  $('word').style.setProperty('--fit', `${Math.min(3.4, 62 / Math.max(text.length, 1))}rem`);
}

function renderScores(s, players) {
  $('scores').style.fontSize = players.length > 18 ? '1.1rem' : '1.35rem';
  $('scores').replaceChildren(...players.map(p => {
    const li = el('li', [p.id === s.drawer && 'drawer', p.guessed && 'guessed', !p.online && 'off'].filter(Boolean).join(' '));
    li.append(el('span', 'rank', place(p, players)), el('span', 'name', p.name));
    if (p.gain) li.append(el('span', 'gain', `+${p.gain}`));
    li.append(el('b', '', p.score));
    return li;
  }));
}

// ---- volledig scherm ----

$('full').onclick = () => document.documentElement.requestFullscreen().catch(() => {});
$('full').hidden = !document.fullscreenEnabled;
document.onfullscreenchange = () => { $('full').hidden = !!document.fullscreenElement; };
