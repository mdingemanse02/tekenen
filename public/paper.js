// Het tekenvel. Telefoon en tv tekenen met dezelfde code op hetzelfde formaat;
// de server gebruikt alleen de constanten en record().
export const W = 1600, H = 900;
export const COLORS = [
  '#1a1a1a', '#8a8a8a', '#7a4a21', '#f2b98a', '#e0261b', '#f7700f',
  '#ffd21f', '#2a9d3f', '#3fb8f0', '#1f4fd1', '#8e3bc4', '#f56fb0',
  '#ffffff', // ook voor de gum
];
export const WHITE = 12;
// Zonder willReadFrequently wisselt Chrome na de eerste vulling van renderer en krijgen telefoon en tv net andere lijnranden.
const CTX = { alpha: false, willReadFrequently: true };
// Een kleur zoals hij in de beeldgegevens staat (ABGR in één getal).
const pack = hex => {
  const n = parseInt(hex.slice(1), 16);
  return (255 << 24 | (n & 255) << 16 | (n >> 8 & 255) << 8 | n >> 16) >>> 0;
};
const SOLID = COLORS.map(pack);
// Volle kleur, met een kleine marge: de browser rondt lijnen soms een tint anders af (#191919 voor #1a1a1a).
const solid = v => SOLID.some(s => [0, 8, 16].every(k => Math.abs((v >> k & 255) - (s >> k & 255)) < 4));
const UNDO = 8; // zoveel tussenbeelden (6 MB per stuk); verder terug tekent alles opnieuw

// Houdt de lijst met tekenacties bij. Berichten (m.o):
// s = streek begint, m = meer punten, e = streek klaar, f = vullen, x = alles wissen, u = ongedaan maken
export function record(ops, m) {
  if (m.o === 's') ops.push({ c: m.c, w: m.w, p: [...m.p] });
  else if (m.o === 'm') ops.at(-1)?.p?.push(...m.p);
  else if (m.o === 'f') ops.push({ c: m.c, f: m.p });
  else if (m.o === 'x') ops.push({ x: 1 });
  else if (m.o === 'u') ops.pop();
}

export class Paper {
  shots = [];

  constructor(canvas) {
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext('2d', CTX);
    this.ctx.lineCap = this.ctx.lineJoin = 'round';
    this.set([]);
  }

  set(ops) {
    this.ops = ops;
    this.redraw();
  }

  apply(m) {
    const from = m.o === 'm' ? this.ops.at(-1)?.p?.length : 0;
    if (['s', 'f', 'x'].includes(m.o)) this.save(this.ops.length);
    record(this.ops, m);
    const op = this.ops.at(-1);
    if (m.o === 'u') this.back();
    else if (m.o === 'e') this.tail(op);
    else if (op?.p) for (let i = from; i < op.p.length; i += 2) this.segment(op, i);
    else this.paint(op);
  }

  // Het beeld van vlak voor de laatste acties blijft bewaard, zodat ongedaan maken meteen gaat.
  save(i) {
    const shot = this.shots[i % UNDO] ??= { canvas: Object.assign(document.createElement('canvas'), { width: W, height: H }) };
    shot.i = i;
    shot.canvas.getContext('2d', CTX).drawImage(this.ctx.canvas, 0, 0);
  }

  back() {
    const n = this.ops.length, shot = this.shots[n % UNDO];
    if (shot?.i === n) this.ctx.drawImage(shot.canvas, 0, 0);
    else this.redraw();
  }

  redraw() {
    for (const shot of this.shots) if (shot) shot.i = -1;
    this.wipe();
    const start = this.ops.findLastIndex(o => o.x) + 1; // alles voor de laatste 'wissen' is toch weg
    for (let i = start; i < this.ops.length; i++) {
      if (i >= this.ops.length - UNDO) this.save(i);
      this.paint(this.ops[i]);
    }
  }

  paint(op) {
    if (!op) return;
    if (op.x) this.wipe();
    else if (op.f) this.fill(op.f[0], op.f[1], COLORS[op.c]);
    else {
      for (let i = 0; i < op.p.length; i += 2) this.segment(op, i);
      this.tail(op);
    }
  }

  wipe() {
    this.ctx.fillStyle = '#fff';
    this.ctx.fillRect(0, 0, W, H);
  }

  // Vloeiende lijn: krommes van midden naar midden, met de echte punten als stuurpunt.
  segment({ p, c, w }, i) {
    const { ctx } = this, x = p[i], y = p[i + 1];
    ctx.beginPath();
    if (i === 0) {
      ctx.fillStyle = COLORS[c];
      ctx.arc(x, y, w / 2, 0, 7);
      return ctx.fill();
    }
    const px = p[i - 2], py = p[i - 1];
    if (i === 2) ctx.moveTo(px, py);
    else ctx.moveTo((p[i - 4] + px) / 2, (p[i - 3] + py) / 2);
    ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    this.stroke(c, w);
  }

  // Het laatste halve stukje, van het laatste midden tot waar de vinger losliet.
  tail(op) {
    const p = op?.p, n = p?.length;
    if (!(n > 2)) return;
    this.ctx.beginPath();
    this.ctx.moveTo((p[n - 4] + p[n - 2]) / 2, (p[n - 3] + p[n - 1]) / 2);
    this.ctx.lineTo(p[n - 2], p[n - 1]);
    this.stroke(op.c, op.w);
  }

  stroke(c, w) {
    this.ctx.strokeStyle = COLORS[c];
    this.ctx.lineWidth = w;
    this.ctx.stroke();
  }

  // Staat op dit punt al precies deze kleur? Dan doet vullen niets.
  isColor(x, y, c) {
    return new Uint32Array(this.ctx.getImageData(x, y, 1, 1).data.buffer)[0] === pack(COLORS[c]);
  }

  // ponytail: randen kunnen per browser een haar verschillen, dus een kier van minder dan een pixel
  // kan op de tv net wel lekken en op de telefoon niet; vulmasker meesturen als dat ooit opvalt
  fill(x, y, color) {
    const { ctx } = this, img = ctx.getImageData(0, 0, W, H);
    const px = new Uint32Array(img.data.buffer), size = W * H;
    const from = px[y * W + x], r = from & 255, g = from >> 8 & 255, b = from >> 16 & 255, tol = 48;
    const to = pack(color);

    const area = new Uint8Array(size); // 1 = lijkt op het startpunt, 2 = hoort bij het vlak
    for (let i = 0; i < size; i++) {
      const v = px[i];
      if (v === from || Math.abs((v & 255) - r) < tol && Math.abs((v >> 8 & 255) - g) < tol && Math.abs((v >> 16 & 255) - b) < tol) area[i] = 1;
    }
    const stack = [y * W + x];
    while (stack.length) {
      const i = stack.pop();
      if (area[i] !== 1) continue;
      const row = i - i % W, end = row + W - 1;
      let a = i, z = i;
      while (a > row && area[a - 1] === 1) a--;
      while (z < end && area[z + 1] === 1) z++;
      area.fill(2, a, z + 1);
      px.fill(to, a, z + 1);
      // Ook de vage pixel langs een lijn kleuren, anders blijft er een lichte rand staan. Volle kleur blijft
      // met rust: anders wordt de lijn bij elke nieuwe vulling een pixel dunner.
      if (a > row && !solid(px[a - 1])) px[a - 1] = to;
      if (z < end && !solid(px[z + 1])) px[z + 1] = to;
      for (const next of [a - W, a + W]) {
        if (next < 0 || next >= size) continue;
        for (let j = next, inside = false; j <= next + z - a; j++) {
          if (area[j] === 1 && !inside) stack.push(j);
          else if (!area[j] && !solid(px[j])) px[j] = to;
          inside = area[j] === 1;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }
}
