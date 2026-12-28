// Verbinding die zichzelf altijd herstelt. Gedeeld door speler, tv en admin.
export function connect(path, { open, message, closed = () => {} }) {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`;
  const banner = document.getElementById('offline');
  let ws, last, retry, tries = 0, stopped = false;

  function go() {
    clearTimeout(retry);
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    }
    stopped = false;
    last = Date.now();
    ws = new WebSocket(url);
    ws.onopen = () => open();
    ws.onmessage = e => {
      last = Date.now();
      tries = 0;
      banner.hidden = true;
      const m = JSON.parse(e.data);
      if (m.t !== 'hb') message(m);
    };
    ws.onclose = e => {
      if (e.code === 4401) return location.reload(); // sessie verlopen: terug naar inloggen
      if (e.code >= 4000) {
        stopped = true; // bewust door de server gesloten
        return closed(e.code);
      }
      lost();
      retry = setTimeout(go, Math.min(3000, 250 * 2 ** tries++));
    };
  }

  function lost() {
    banner.hidden = false;
  }

  // De server laat elke 4 s iets horen. Is het langer stil, dan is de verbinding dood ook al lijkt hij open.
  const stale = ms => Date.now() - last > ms;
  setInterval(() => {
    if (stopped || !stale(10000)) return;
    lost();
    go();
  }, 1000);

  // Telefoon van slot, tabblad weer open of ander netwerk: niet wachten, meteen terug.
  const wake = () => {
    if (!stopped && !document.hidden && (ws.readyState > 1 || stale(5000))) go();
  };
  document.addEventListener('visibilitychange', wake);
  addEventListener('pageshow', wake);
  addEventListener('online', () => stopped || go());
  addEventListener('offline', lost);

  go();
  return {
    reconnect: go,
    send(m) {
      if (ws.readyState !== 1) return false;
      ws.send(JSON.stringify(m));
      return true;
    },
  };
}

// Aftelklok. Geeft een functie terug waarmee je de resterende tijd (ms) zet.
export function clock(...els) {
  let end = 0;
  const tick = () => {
    const s = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    for (const el of els) {
      el.textContent = s;
      el.classList.toggle('hurry', s <= 10);
    }
  };
  setInterval(tick, 200);
  return left => {
    end = Date.now() + left;
    tick();
  };
}

// Scherm aan houden, anders valt een telefoon halverwege weg.
let lock;
async function keepAwake() {
  if (document.hidden || (lock && !lock.released)) return;
  try {
    lock = await navigator.wakeLock?.request('screen');
  } catch { /* mag niet of kan niet: dan niet */ }
}
document.addEventListener('visibilitychange', keepAwake);
addEventListener('pointerup', keepAwake);
keepAwake();

export const $ = id => document.getElementById(id);

export function el(tag, className = '', text = '') {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

export const ranked = players => [...players].sort((a, b) => b.score - a.score);
