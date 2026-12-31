// The Flux beam from our Bliss plugin (FluxBeam.java), redone for the browser, plus the intro.
//
// It works like it does on the server: 20 ticks a second, and distances are in blocks.
// B is how many pixels one block is. Particle positions are page pixels, so dust stays put when you scroll.

const root = document.documentElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
// Hide the page so the intro can drop it in. If the images never load, show it anyway after 4 seconds.
const playIntro = !calm && scrollY < 100 && !location.hash;
if (playIntro) {
  root.classList.add('intro');
  setTimeout(() => {
    if (!intro) root.classList.remove('intro');
  }, 4000);
}

const CYAN = [94, 215, 255];
const WHITE = [255, 255, 255];
const CREAM = [242, 222, 201];
const INK = [6, 16, 28];
const BOOM = [215, 252, 255];
const BOOM_END = [40, 165, 205];
const GLARE = '#e2f9ff';
// Same as a player: 10 hearts. Holding the mouse for 30 ticks (1.5s) is a full charge.
const MAX_PARTICLES = 5000;
const HEARTS = 10;
const CHARGE_TICKS = 30;
// FALL speeds up until it hits the ground, SETTLE is for things sliding back into place
const FALL = 'cubic-bezier(.6,0,1,.7)';
const SETTLE = 'cubic-bezier(.22,1,.36,1)';

// Weird flag for a canvas we never read from, but it keeps the canvas off the GPU.
// With thousands of 8px sprites, drawing got about twice as fast.
const CPU = { willReadFrequently: true };
const canvas = document.getElementById('fx');
const ctx = canvas.getContext('2d', CPU);
const main = document.querySelector('main');
const hero = document.querySelector('header');
const letters = [...document.querySelectorAll('h1 i')];
const gem = document.getElementById('gem');
const toggle = document.getElementById('fx-toggle');
const targets = [...document.querySelectorAll('.card, .stat')];
const rand = (a, b) => a + Math.random() * (b - a);
const cos = (d) => Math.cos((d * Math.PI) / 180);
const sin = (d) => Math.sin((d * Math.PI) / 180);

let on = false;
let intro = null;
let B = 24;
let particles = [];
let jobs = [];
let texts = [];
let shards = [];
let solids = [];
const pointer = { cx: 0, cy: 0, near: false };
const hearts = new Map();

// ---- Sprites ----
// Frames sit side by side and play backwards, last one first, same as dust.json in the pack.

function makeSheet(cell, frames = 8) {
  const c = document.createElement('canvas');
  c.width = cell * frames;
  c.height = cell;
  return c;
}

// Our dust textures from the Serenity pack
const DUST = makeSheet(8);
const loaded = Promise.all(
  [0, 1, 2, 3, 4, 5, 6, 7].map(async (i) => {
    const img = new Image();
    img.src = `particle/soul_dust_${i}.png`;
    await img.decode();
    DUST.getContext('2d', CPU).drawImage(img, i * 8, 0);
  }),
);

// End rod, our own drawing: a chunky sparkle that flips between + and x while it shrinks.
// These are only the bottom right quarter of each frame, starting at the middle pixel. The rest is mirrored.
// # is solid, + is see-through.
const ROD = makeSheet(7);
[
  '#... .... .... ....',
  '#+.. +... .... ....',
  '##.. #+.. .... ....',
  '#+.. +#.. ..+. ....',
  '##+. ##.. +... ....',
  '##.. ##+. .+#. ....',
  '###+ ##.. #... +...',
  '#### ##+. #+.. #...',
].forEach((frame, n) => {
  const g = ROD.getContext('2d', CPU);
  const rows = frame.split(' ');
  for (let y = -3; y <= 3; y++)
    for (let x = -3; x <= 3; x++) {
      const pixel = rows[Math.abs(y)][Math.abs(x)];
      if (pixel === '.') continue;
      g.fillStyle = pixel === '#' ? '#fff' : 'rgba(255,255,255,.55)';
      g.fillRect(n * 7 + 3 + x, 3 + y, 1, 1);
    }
});

// Sonic boom, also our own: a small burst that opens into a thick ring, then the ring breaks into bits.
// Every chunk of the ring has its own moment to disappear, so the gaps stay in place while it grows.
// The golden ratio spreads those moments out evenly. With random ones a whole side could vanish at once.
const SONIC = makeSheet(32, 16);
const chunks = Array.from({ length: 44 }, (_, i) => (i * 0.618) % 1);
for (let n = 0; n < 16; n++) {
  const g = SONIC.getContext('2d', CPU);
  const open = (15 - n) / 15;
  const outer = 4 + Math.sqrt(open) * 11.5;
  const thick = open < 0.2 ? 9 : 7 - open * 3;
  const broken = (open - 0.35) * 1.3;
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const d = outer - Math.hypot(x - 15.5, y - 15.5);
      const turn = Math.atan2(y - 15.5, x - 15.5) / Math.PI / 2 + 0.5;
      const inside = d > thick / 2;
      const chunk = chunks[(Math.floor(turn * 22) % 22) + (inside ? 22 : 0)];
      if (d < 0 || d > thick || chunk < broken) continue;
      g.fillStyle = inside ? 'rgba(255,255,255,.45)' : '#fff';
      g.fillRect(n * 32 + x, y, 1, 1);
    }
}

// The sprites are white, so color them here. Dust fades from one color to another while it lives,
// and 4 steps is enough to look smooth at this size. Cached, because doing it every frame was slow.
const tints = new Map([
  [DUST, new Map()],
  [ROD, new Map()],
  [SONIC, new Map()],
]);
function tint(sheet, from, to) {
  const cache = tints.get(sheet);
  const key = from + '>' + to;
  if (!cache.has(key))
    cache.set(
      key,
      [0, 1, 2, 3].map((step) => {
        const c = makeSheet(sheet.height, sheet.width / sheet.height);
        const g = c.getContext('2d', CPU);
        g.drawImage(sheet, 0, 0);
        g.globalCompositeOperation = 'multiply';
        g.fillStyle = `rgb(${from.map((v, i) => Math.round(v + ((to[i] - v) * step) / 3))})`;
        g.fillRect(0, 0, c.width, c.height);
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(sheet, 0, 0);
        return c;
      }),
    );
  return cache.get(key);
}

// free = the cursor can push it around
function spawn(sheet, x, y, from, to, size, life, { vx = 0, vy = 0, gravity = 0, free = false } = {}) {
  if (particles.length < MAX_PARTICLES)
    particles.push({
      x,
      y,
      sheets: tint(sheet, from, to),
      cell: sheet.height,
      frames: sheet.width / sheet.height,
      size,
      life,
      vx,
      vy,
      gravity,
      free,
      age: 0,
    });
}
const dust = (x, y, from, to = from, o = {}) =>
  spawn(DUST, x, y, from, to, 11 * (o.size ?? 1) * rand(0.7, 1.2), o.life ?? rand(8, 18), o);
const rod = (x, y, o = {}) =>
  spawn(ROD, x, y, WHITE, CREAM, 14 * (o.size ?? 1) * rand(0.8, 1.2), o.life ?? rand(12, 22), o);
const sonic = (x, y, size = 3.4 * B, life = 14) => spawn(SONIC, x, y, BOOM, BOOM_END, size, life);

// ---- Flux beam ----

// Phases are straight from FluxBeam.java: [rings, step, points, twist, spacing, grow].
// count is lower than in the plugin, it was way too much dust for a web page.
const ROD_SMALL = { radius: 0.3, offset: 0.1, draw: rod, count: 1, phases: [[20, 45, 8, 5, 0.4, 0.07]] };
const ROD_DENSE = { radius: 0.3, offset: 0, draw: rod, count: 1, phases: [[25, 30, 12, 5, 0.4, 0.07]] };
const cyan = (size) => (x, y) => dust(x, y, CYAN, WHITE, { size });
const BURST_SMALL = {
  radius: 0.3,
  offset: 0.3,
  draw: cyan(1),
  count: 1,
  phases: [
    [2, 15, 24, 5, 0.8, 0.1],
    [3, 15, 24, 5, 0.8, 0.4],
    [6, 15, 24, 5, 0.8, 0.15],
  ],
};
const CYAN_PULSE = {
  radius: 0.3,
  offset: 0.3,
  draw: cyan(1.5),
  count: 2,
  phases: [
    [6, 45, 8, 5, 0.8, 0.1],
    [6, 45, 8, 5, 0.8, -0.03],
    [6, 45, 8, 5, 0.8, 0.1],
    [6, 45, 8, 5, 0.8, -0.1],
    [6, 45, 8, 5, 0.8, 0.1],
    [6, 45, 8, 5, 0.8, -0.03],
    [6, 45, 8, 5, 0.8, 0.15],
    [6, 45, 8, 5, 0.8, -0.01],
  ],
};
const SWELL = [
  -0.06, -0.07, -0.08, -0.09, -0.1, -0.11, -0.12, -0.13, -0.1, -0.08, -0.06, -0.04, -0.03, 0.05, 0.06, 0.07, 0.08, 0.09,
  0.1, 0.11, 0.12, 0.1, 0.08, 0.06, 0.04, 0.02,
];
const PAUSE = [9, 13, 15, 19, 21, 25];
const WAVE_RINGS = [3, 3, 3, 2, 3, 3, 3, 2];
const WAVE_SWELL = [-0.1, -0.2, -0.3, -0.2, 0.1, 0.2, 0.3, 0.2];
const DAMAGE_STEPS = [5, 11, 20, 41, 56, 65, 76, 85, 200];
// k is the charge, 0 to 100. Same hearts as the plugin: 3 for a tap, 7.5 when fully charged.
const damage = (k) => (k <= 0 ? 3 : 3.5 + DAMAGE_STEPS.filter((s) => k >= s).length * 0.5);

// One point on a circle around the beam. The page is flat, so the part that would go into the screen
// gets squashed and shifted along the beam. That's what makes it look like a tube.
function ring(beam, along, radius, deg) {
  const across = cos(deg) * radius * B;
  const forward = (along + sin(deg) * radius * 0.35) * B;
  return [beam.x + beam.dx * forward - beam.dy * across, beam.y + beam.dy * forward + beam.dx * across];
}

// Runs one phase per tick and starts over until the beam gets there. A job returns true when it's done.
function tube(beam, t, onArrive) {
  let phase = 0;
  let along = 1;
  let radius = t.radius;
  let twist = rand(1, 60);
  jobs.push(() => {
    const [rings, step, points, turn, spacing, grow] = t.phases[phase];
    for (let i = 0; i < rings; i++) {
      if (along * B >= beam.length) {
        onArrive?.();
        return true;
      }
      twist += turn;
      for (let k = 1; k <= points; k++) {
        const [x, y] = ring(beam, along, radius, k * step + twist);
        for (let n = 0; n < t.count; n++) t.draw(x + rand(-t.offset, t.offset) * B, y + rand(-t.offset, t.offset) * B);
      }
      along += spacing;
      radius += grow;
    }
    if (++phase === t.phases.length) {
      phase = 0;
      radius = t.radius;
    }
  });
}

// The two strands that wrap around a big shot
function spiral(beam, offset) {
  let n = 0;
  let along = 1;
  let radius = 2.5;
  jobs.push(() => {
    do {
      if (along * B >= beam.length) return true;
      for (let k = 1; k <= 2; k++) rod(...ring(beam, along, radius, k * 220 + offset), { life: 16 });
      along += 0.3;
      radius += SWELL[n];
      n = (n + 1) % 26;
    } while (!PAUSE.includes(n) && n !== 0);
  });
}

// Sonic booms down the middle of the beam, four per tick
function boom(beam) {
  let along = 1;
  jobs.push(() => {
    for (let i = 0; i < 4; i++) {
      if (along * B >= beam.length) return true;
      sonic(...ring(beam, along, 0, 0));
      along += 0.9;
    }
  });
}

// Eight small booms in a circle that keeps closing in and opening up again
function wave(beam) {
  let part = 0;
  let along = 1;
  let radius = 5;
  jobs.push(() => {
    if (along * B >= beam.length) return true;
    for (let k = 1; k <= 8; k++) sonic(...ring(beam, along, radius, k * 45 + 30), 1.8 * B, 10);
    along += 0.5 * WAVE_RINGS[part];
    radius += WAVE_RINGS[part] * WAVE_SWELL[part];
    part = (part + 1) % 8;
  });
}

// Three end rod slashes flying out of whatever got hit
function slashes(x, y, dx, dy) {
  let t = 0;
  jobs.push(() => {
    const progress = ++t / 18;
    const width = 0.2 + progress * 3.6;
    const reach = 0.35 + progress * 6.4;
    const bulge = 0.18 + progress * 0.82;
    for (const [f, r] of [
      [0.35, 0.85],
      [0.35, -0.85],
      [-0.8, 0.28],
    ])
      for (let i = 0; i < 25; i++) {
        const across = i / 12 - 1;
        const forward = (reach + (1 - across * across) * bulge + f * across * width) * B;
        const side = r * across * width * B;
        rod(x + dx * forward - dy * side, y + dy * forward + dx * side, { life: 5 });
      }
    return t >= 18;
  });
}

function gemCenter() {
  const r = gem.getBoundingClientRect();
  return [r.left + r.width / 2 + scrollX, r.top + r.height / 2 + scrollY];
}

function fire(tx, ty, k) {
  let [x, y] = gemCenter();
  // If the gem is scrolled off screen, start the beam at the top edge, on the same line
  const edge = scrollY - 40;
  if (y < edge && ty > edge) {
    x += ((tx - x) * (edge - y)) / (ty - y);
    y = edge;
  }
  const length = Math.hypot(tx - x, ty - y) || 1;
  const beam = { x, y, dx: (tx - x) / length, dy: (ty - y) / length, length };
  const strong = k >= 41;
  sonic(x, y, 8 * B);
  tube(beam, strong ? ROD_DENSE : ROD_SMALL);
  tube(beam, strong ? CYAN_PULSE : BURST_SMALL, () => impact(tx, ty, beam, k));
  if (strong) boom(beam);
  if (k >= 76) {
    spiral(beam, 120);
    spiral(beam, 300);
    wave(beam);
  }
  rush = 1 + k / 25;
  gem.firstElementChild.animate([{ translate: `${-beam.dx * 40}px ${-beam.dy * 40}px` }, { translate: '0 0' }], {
    duration: 400,
    easing: SETTLE,
  });
}

// Each block sets its color as --c in the CSS, so its debris can match. Anything else breaks into white.
function colorOf(el) {
  const c = getComputedStyle(el).getPropertyValue('--c').trim();
  return /^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : WHITE;
}

function impact(x, y, beam, k) {
  const power = 0.6 + k / 100;
  const el = document.elementFromPoint(x - scrollX, y - scrollY)?.closest('.card, .stat, h1 i, .pitch p');
  const color = el ? colorOf(el) : CYAN;
  sonic(x, y, 7 * B * power, 12);
  if (k >= 41) {
    slashes(x, y, beam.dx, beam.dy);
    shake(3 * power);
  }
  for (let i = 0; i < 36; i++) rod(x, y, { vx: cos(i * 10) * 11 * power, vy: sin(i * 10) * 11 * power, life: 12 });
  for (let i = 0; i < 50 * power; i++) {
    dust(x, y, i % 3 ? color : CYAN, color, {
      size: 1.5,
      vx: rand(-8, 8) - beam.dx * 4,
      vy: rand(-13, 1),
      life: rand(40, 80),
      gravity: 0.8,
      free: true,
    });
  }
  if (!el) return;
  const push = 26 * power;
  el.animate(
    [
      {
        transform: `translate(${beam.dx * push}px, ${beam.dy * push}px) rotate(${(beam.dx * power * 900) / Math.max(el.offsetWidth, 200)}deg)`,
      },
      { transform: 'none' },
    ],
    { duration: 500, easing: SETTLE },
  );
  // Letters and the text box only get knocked around, they have no health
  if (!targets.includes(el)) return;
  const dealt = damage(k);
  const left = (hearts.get(el) ?? HEARTS) - dealt;
  texts.push({ x, y: y - 24, text: `-${dealt}`, age: 0 });
  hearts.set(el, left > 0 ? left : HEARTS);
  if (left <= 0) shatter(el, color);
}

// Break a block, then drop a new one in. It's only see-through while it's gone, so its links still work.
function shatter(el, color) {
  const r = el.getBoundingClientRect();
  for (let i = 0; i < 360; i++) {
    dust(rand(r.left, r.right) + scrollX, rand(r.top, r.bottom) + scrollY, i % 5 ? color : INK, color, {
      vx: rand(-6, 6),
      vy: rand(-12, 2),
      size: 2,
      life: rand(40, 90),
      gravity: 0.8,
      free: true,
    });
  }
  shake(4);
  el.animate([{ opacity: 0 }, { opacity: 0 }], 1100).onfinish = () => {
    if (on) drop(el);
  };
}

// ---- Falling and slamming ----

function shake(px, ms = 380) {
  if (!on) return;
  const steps = Array.from({ length: 8 }, (_, i) => ({
    translate: `${rand(-px, px) * (1 - i / 8)}px ${rand(-px, px) * (1 - i / 8)}px`,
  }));
  main.animate([...steps, { translate: '0 0' }], ms);
}

// Falls in at a random angle, then squashes a little on landing
function drop(el, delay = 0, from = '-80vh') {
  el.classList.remove('await');
  el.animate(
    [
      { translate: `0 ${from}`, rotate: `${rand(-14, 14)}deg`, zIndex: 5 },
      { translate: '0 0', rotate: '0deg', zIndex: 5 },
    ],
    { duration: 360, delay, easing: FALL, fill: 'backwards' },
  ).onfinish = () => {
    if (!on) return;
    const r = el.getBoundingClientRect();
    if (r.bottom > -50 && r.top < innerHeight + 50) shake(2, 260);
    el.animate([{ scale: '1.03 .94' }, { scale: '1 1' }], { duration: 220, easing: SETTLE });
  };
}

// Blocks further down wait with .await until you scroll to them
const reveal = new IntersectionObserver(
  (entries) => {
    let n = 0;
    for (const { isIntersecting, target } of entries)
      if (isIntersecting && target.matches('.await')) drop(target, n++ * 110);
  },
  { rootMargin: '0px 0px -12% 0px' },
);
// Someone tabbing through links would end up on an invisible block, so show it right away
addEventListener('focusin', (e) => e.target.closest('.await')?.classList.remove('await'));

// ---- Intro ----
// The gem charges, fires at you, the screen cracks and the page comes crashing down.
// Times in ms: AIM is when it fires, HIT is when the screen is all white, BREAK is when it shatters.

const AIM = 1000;
const HIT = 1700;
const BREAK = 2050;

function startIntro() {
  root.classList.add('intro');
  scrollTo({ top: 0, behavior: 'instant' });
  particles = [];
  jobs = [];
  shards = [];
  texts = [];
  // Cracks go from the middle to past the corners. crash() turns the gaps between them into the shards.
  const reach = Math.hypot(innerWidth, innerHeight) * 0.6;
  const spokes = 16;
  const rings = [0, 0.16, 0.38, 0.68, 1.1];
  const points = Array.from({ length: spokes }, (_, s) =>
    rings.map((r, i) => {
      const a = ((s + (i ? rand(-0.3, 0.3) : 0)) * 360) / spokes;
      const d = r * reach * (i ? rand(0.85, 1.15) : 0);
      return [innerWidth / 2 + cos(a) * d, innerHeight / 2 + sin(a) * d];
    }),
  );
  intro = { t: 0, points, broken: false };
}

function endIntro() {
  intro = null;
  shards = [];
  root.classList.remove('intro');
}

// Turn the cracks into flying pieces and drop the page: background first, then the name letter by letter,
// then the gem and the buttons
function crash() {
  root.classList.remove('intro');
  const { points } = intro;
  const cx = innerWidth / 2;
  const cy = innerHeight / 2;
  points.forEach((spoke, s) => {
    const next = points[(s + 1) % points.length];
    for (let i = 0; i < spoke.length - 1; i++) {
      const poly = [spoke[i], spoke[i + 1], next[i + 1], next[i]];
      const x = poly.reduce((a, p) => a + p[0], 0) / 4;
      const y = poly.reduce((a, p) => a + p[1], 0) / 4;
      shards.push({
        x,
        y,
        poly: poly.map((p) => [p[0] - x, p[1] - y]),
        vx: (x - cx) * 0.05 + rand(-4, 4),
        vy: (y - cy) * 0.04 - rand(4, 14),
        spin: rand(-0.12, 0.12),
        turn: 0,
      });
    }
  });
  main.animate([{ translate: '0 -105vh' }, { translate: '0 0' }], { duration: 420, easing: FALL }).onfinish = () => {
    if (!on) return;
    shake(12, 450);
    measure();
  };
  letters.forEach((el, i) => drop(el, 380 + i * 65, '-120vh'));
  drop(gem, 1100, '-120vh');
  document.querySelectorAll('.pitch > *, .controls').forEach((el, i) => drop(el, 1200 + i * 90, '-120vh'));
}

// While charging, dust and end rods get sucked into the gem, more and more of them
function introTick() {
  const { t } = intro;
  const cx = innerWidth / 2 + scrollX;
  const cy = innerHeight / 2 + scrollY;
  if (t < AIM) {
    const p = t / AIM;
    for (let i = 0; i < 6 + 22 * p; i++) {
      const a = rand(0, 360);
      const d = rand(240, 460);
      const life = 12;
      const o = { vx: (-cos(a) * d) / 9, vy: (-sin(a) * d) / 9, life };
      i % 3
        ? dust(cx + cos(a) * d, cy + sin(a) * d, CYAN, WHITE, { ...o, size: 1.3 })
        : rod(cx + cos(a) * d, cy + sin(a) * d, o);
    }
    if (ticks % 5 === 0) sonic(cx, cy, 360 + 240 * p, 10);
  }
}

// Same beam, but you're standing in front of it
function introDraw(ms) {
  intro.t += ms;
  const { t, points } = intro;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  if (t < HIT) {
    const p = Math.min(1, t / AIM);
    const jitter = p * p * 14;
    const size = Math.min(w, h) * (0.34 + 0.1 * p);
    const kick = t > AIM ? 1 - Math.min(0.35, (t - AIM) / 900) : 1;
    ctx.drawImage(
      gem.firstElementChild,
      cx - (size * kick) / 2 + rand(-jitter, jitter),
      cy - (size * kick) / 2 + rand(-jitter, jitter),
      size * kick,
      size * kick,
    );
  }
  if (t >= AIM && t < HIT) {
    const p = (t - AIM) / (HIT - AIM);
    const reach = Math.hypot(w, h) / 2;
    const rods = tint(ROD, WHITE, CREAM)[0];
    const dusts = tint(DUST, CYAN, WHITE)[0];
    const booms = tint(SONIC, BOOM, BOOM_END)[0];
    for (let n = 30; n >= 0; n--) {
      const z = 9 + n * 0.7 - p * 26;
      if (z < 0.25 || z > 9) continue;
      // The closer a ring is, the bigger it gets
      const near = 1 / z;
      const radius = (0.8 + SWELL[n % 26] * 2) * Math.min(w, h) * 0.55 * near;
      if (n % 3 === 0)
        ctx.drawImage(booms, 4 * 32, 0, 32, 32, cx - radius * 1.6, cy - radius * 1.6, radius * 3.2, radius * 3.2);
      for (let k = 0; k < 24; k++) {
        const a = k * 15 + n * 5 + t * 0.1;
        const s = Math.min(90, 26 * near + 5);
        const odd = k % 2;
        ctx.drawImage(
          odd ? rods : dusts,
          (odd ? 7 : 8) * 6,
          0,
          odd ? 7 : 8,
          odd ? 7 : 8,
          cx + cos(a) * radius - s / 2,
          cy + sin(a) * radius - s / 2,
          s,
          s,
        );
      }
    }
    // The bright middle grows until it fills the screen. Drawn in 16px rows so the edge stays blocky.
    const core = Math.min(1, p * 1.05) ** 4 * reach * 1.1 + p * 40;
    for (const [grow, color] of [
      [1.25, '#1fa2ff'],
      [1.12, '#5ed7ff'],
      [1, GLARE],
    ]) {
      ctx.fillStyle = color;
      for (let y = -core * grow; y < core * grow; y += 16) {
        const half = Math.round(Math.sqrt(Math.max(0, (core * grow) ** 2 - y * y)) / 16) * 16;
        ctx.fillRect(cx - half, Math.round(cy + y), half * 2, 17);
      }
    }
  }
  if (t >= HIT && !intro.broken) {
    ctx.fillStyle = GLARE;
    ctx.fillRect(0, 0, w, h);
    const p = Math.min(1, (t - HIT) / 180);
    const shown = p * 4;
    ctx.strokeStyle = '#06101c';
    ctx.lineJoin = 'miter';
    points.forEach((spoke, s) => {
      ctx.lineWidth = s % 3 ? 4 : 9;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let i = 1; i < spoke.length && i <= shown + 1; i++) {
        const part = Math.min(1, shown + 1 - i);
        const [ax, ay] = spoke[i - 1];
        const [bx, by] = spoke[i];
        ctx.lineTo(ax + (bx - ax) * part, ay + (by - ay) * part);
        if (part === 1 && s % 2 === i % 2) {
          ctx.lineTo(...points[(s + 1) % points.length][i]);
          ctx.lineTo(bx, by);
        }
      }
      ctx.stroke();
    });
    if (t >= BREAK) {
      intro.broken = true;
      crash();
    }
  }
  if (t > BREAK + 1800) endIntro();
  else if (t < BREAK) {
    ctx.font = '16px "Permanent Marker", cursive';
    ctx.textAlign = 'center';
    ctx.fillStyle = t < HIT - 150 ? '#f6f1e4' : '#06101c';
    ctx.fillText('Click to skip', cx, h - 32);
  }
}

function drawShards(dt) {
  shards = shards.filter((s) => s.y < canvas.height + 500);
  ctx.strokeStyle = '#5ed7ff';
  ctx.lineWidth = 6;
  ctx.fillStyle = GLARE;
  for (const s of shards) {
    s.vy += 2.6 * dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.turn += s.spin * dt;
    const c = Math.cos(s.turn);
    const n = Math.sin(s.turn);
    ctx.beginPath();
    for (const [x, y] of s.poly) ctx.lineTo(s.x + x * c - y * n, s.y + x * n + y * c);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

// ---- Moving blue background in the hero ----
// One canvas pixel is a 10px block on the page. The rings are octagons, like the cut of the gem.

const tunnel = document.getElementById('tunnel');
const tctx = tunnel.getContext('2d', CPU);
const BLUES = [
  [8, 84, 182],
  [10, 96, 200],
  [12, 108, 216],
  [16, 122, 230],
];
let field = null;
let travel = 0;
let rush = 0;

// How deep each pixel is and which slice it's in only changes on resize, so work it out once.
// The log makes the rings thinner towards the middle, which is what gives it depth.
function measureTunnel() {
  const h = hero.getBoundingClientRect();
  const g = gem.getBoundingClientRect();
  const w = Math.ceil(h.width / 10);
  const t = Math.ceil(h.height / 10);
  const cx = (g.left + g.width / 2 - h.left) / 10;
  const cy = (g.top + g.height / 2 - h.top) / 10;
  tunnel.width = w;
  tunnel.height = t;
  field = { image: tctx.createImageData(w, t), depth: new Float32Array(w * t), side: new Uint8Array(w * t) };
  for (let i = 0; i < w * t; i++) {
    const x = Math.abs((i % w) - cx);
    const y = Math.abs(Math.floor(i / w) - cy);
    field.depth[i] = Math.log2(Math.max(x, y, (x + y) * 0.71, 1)) * 4;
    field.side[i] = Math.floor((Math.atan2(Math.floor(i / w) - cy, (i % w) - cx) / Math.PI + 1) * 12);
  }
}

// rush is the short speed boost after a shot
function drawTunnel(dt) {
  if (!field || (dt && scrollY > innerHeight)) return;
  travel += dt * (0.12 + rush * 0.25);
  rush *= 0.9 ** dt;
  const { image, depth, side } = field;
  for (let i = 0; i < depth.length; i++) {
    const band = Math.floor(depth[i] - travel);
    // No meaning in these numbers, they just scatter the four blues so it doesn't look like stripes
    const c = BLUES[(((band * 7 + side[i] * 13 + band * side[i]) % 4) + 4) % 4];
    image.data[i * 4] = c[0];
    image.data[i * 4 + 1] = c[1];
    image.data[i * 4 + 2] = c[2];
    image.data[i * 4 + 3] = 255;
  }
  tctx.putImageData(image, 0, 0);
}

// ---- Main loop ----
// tick() spawns things 20 times a second, draw() moves and draws them every frame. dt is in ticks.

let charge = -1;
let ticks = 0;

function tick() {
  ticks++;
  jobs = jobs.filter((job) => !job());
  if (intro && !intro.broken) {
    introTick();
    return;
  }
  const [gx, gy] = gemCenter();
  if (gy > scrollY - 300 && !intro) {
    // Ring around the gem. The canvas is on top of everything, so skip the dots that should be behind it.
    const wide = gem.offsetWidth * 0.5;
    for (let k = 1; k <= 6; k++) {
      const a = k * 60 + ticks * 5;
      const x = cos(a) * wide;
      const y = gy + sin(a) * wide * 0.3;
      if (sin(a) > 0 || Math.abs(x) > wide * 0.7)
        k % 2 ? rod(gx + x, y, { life: 12, size: 1.3 }) : dust(gx + x, y, CYAN, WHITE, { life: 14, size: 1.6 });
    }
    if (ticks % 2)
      rod(gx + rand(-0.4, 0.4) * wide, gy + rand(-0.3, 0.5) * wide, {
        vy: rand(-2, -0.5),
        life: rand(20, 45),
        free: true,
      });
  }
  if (charge >= 0) {
    charge = Math.min(CHARGE_TICKS, charge + 1);
    const px = pointer.cx + scrollX;
    const py = pointer.cy + scrollY;
    const share = charge / CHARGE_TICKS;
    for (let d = 0; d < 360 * share; d += 20) rod(px + sin(d) * 34, py - cos(d) * 34, { life: 3 });
    for (let i = 0; i < 10 * share; i++) {
      const a = rand(0, 360);
      dust(gx + cos(a) * 260, gy + sin(a) * 260, CYAN, WHITE, {
        vx: -cos(a) * 20,
        vy: -sin(a) * 20,
        life: 13,
        size: 1.4,
      });
    }
    if (share === 1 && ticks % 6 === 0) sonic(px, py, 5 * B, 8);
  }
}

function move(p, dt) {
  if (p.free && pointer.near) {
    const dx = p.x - pointer.cx - scrollX;
    const dy = p.y - pointer.cy - scrollY;
    const d = Math.hypot(dx, dy);
    if (d < 80 && d > 0) {
      p.vx += (dx / d) * (1 - d / 80) * 3 * dt;
      p.vy += (dy / d) * (1 - d / 80) * 3 * dt;
    }
  }
  const before = p.y;
  p.vy += p.gravity * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  if (!p.gravity) {
    p.vx *= 0.94 ** dt;
    p.vy *= 0.94 ** dt;
    return;
  }
  // Bounce off the top of a block, but only if it fell through the edge during this step
  if (p.vy > 0)
    for (const s of solids) {
      if (before <= s.top && p.y >= s.top && p.x > s.left && p.x < s.right) {
        p.y = s.top - 0.01;
        p.vy = p.vy > 2 ? p.vy * -0.35 : 0;
        p.vx *= 0.6;
        break;
      }
    }
}

function draw(dt) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  if (intro) introDraw(dt * 50);
  if (shards.length) drawShards(dt);
  particles = particles.filter((p) => (p.age += dt) < p.life);
  for (const p of particles) {
    move(p, dt);
    const x = p.x - scrollX;
    const y = p.y - scrollY;
    const half = p.size / 2;
    if (x < -half || y < -half || x > canvas.width + half || y > canvas.height + half) continue;
    const t = p.age / p.life;
    ctx.drawImage(
      p.sheets[Math.floor(t * 4)],
      (p.frames - 1 - Math.floor(t * p.frames)) * p.cell,
      0,
      p.cell,
      p.cell,
      Math.round(x - half),
      Math.round(y - half),
      p.size,
      p.size,
    );
  }
  texts = texts.filter((t) => (t.age += dt) < 24);
  ctx.font = '48px "Permanent Marker", cursive';
  ctx.textAlign = 'center';
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#06101c';
  ctx.fillStyle = '#fff';
  for (const t of texts) {
    const x = t.x - scrollX;
    const y = t.y - t.age * 3 - scrollY;
    ctx.globalAlpha = Math.min(1, 2 - t.age / 12);
    ctx.strokeText(t.text, x, y);
    ctx.fillText(t.text, x, y);
  }
  ctx.globalAlpha = 1;
}

let last = 0;
let owed = 0;
function frame(now) {
  if (!on) return;
  const dt = Math.min(4, Math.max(0, now - last) / 50);
  last = now;
  for (owed += dt; owed >= 1; owed--) tick();
  drawTunnel(dt);
  draw(dt);
  requestAnimationFrame(frame);
}

function measure() {
  canvas.width = root.clientWidth;
  canvas.height = innerHeight;
  B = innerWidth > 700 ? 26 : 17;
  solids = targets.map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left + scrollX, right: r.right + scrollX, top: r.top + scrollY };
  });
  measureTunnel();
  drawTunnel(0);
}

function setOn(next) {
  on = next;
  document.body.classList.toggle('fx', on);
  toggle.setAttribute('aria-pressed', on);
  document.querySelectorAll('.gem-img').forEach((img) => {
    img.src = on ? 'flux-spin.webp' : 'flux-still.webp';
  });
  // With effects off nothing waits, every block is just there
  targets.forEach((el) => {
    el.classList.toggle('await', on && el.getBoundingClientRect().top > innerHeight);
    on ? reveal.observe(el) : reveal.unobserve(el);
  });
  particles = [];
  jobs = [];
  texts = [];
  charge = -1;
  owed = 0;
  endIntro();
  measure();
  draw(0);
  if (on) {
    last = performance.now();
    requestAnimationFrame(frame);
  }
}

// ---- Mouse, touch and keyboard ----

function follow(e) {
  pointer.cx = e.clientX;
  pointer.cy = e.clientY;
  pointer.near = true;
}
// Any click, key or scroll skips the intro
function skipIntro() {
  if (!intro) return false;
  endIntro();
  particles = [];
  jobs = [];
  document.getAnimations().forEach((a) => {
    if (!a.animationName && a.effect.target?.closest('main')) a.cancel();
  });
  measure();
  return true;
}

addEventListener('pointermove', follow);
addEventListener('pointerdown', (e) => {
  if (!on || skipIntro() || e.button !== 0 || e.target.closest('a, button')) return;
  follow(e);
  charge = 0;
});
addEventListener('pointerup', (e) => {
  const k = (charge / CHARGE_TICKS) * 100;
  // Don't shoot when someone is just selecting text
  if (charge >= 0 && getSelection().isCollapsed) fire(e.pageX, e.pageY, k);
  charge = -1;
  if (e.pointerType !== 'mouse') pointer.near = false;
});
addEventListener('pointercancel', () => {
  charge = -1;
  pointer.near = false;
});
root.addEventListener('pointerleave', () => {
  pointer.near = false;
});
addEventListener('keydown', skipIntro);
addEventListener('wheel', skipIntro, { passive: true });
addEventListener('touchmove', skipIntro, { passive: true });
// Spam clicking kept highlighting words. Still allowed on the Discord names, people copy those.
addEventListener('mousedown', (e) => {
  if (on && e.detail > 1 && !e.target.closest('dd')) e.preventDefault();
});

// Clicking the gem (or pressing Enter on it) fires a full shot at a random block on screen,
// or at one of the letters if there are none
gem.addEventListener('click', () => {
  if (!on) return;
  const visible = targets
    .filter((el) => !el.matches('.await'))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.top < innerHeight - 60 && r.bottom > 60);
  const r =
    visible[Math.floor(Math.random() * visible.length)] ??
    letters[Math.floor(Math.random() * letters.length)].getBoundingClientRect();
  fire(r.left + r.width / 2 + scrollX, Math.min(r.top + r.height / 2, innerHeight - 40) + scrollY, 100);
});
toggle.addEventListener('click', () => setOn(!on));
document.getElementById('replay').addEventListener('click', startIntro);

// ---- Start ----
// Wait for the images and the font, otherwise the letters land in the wrong font

Promise.all([loaded, gem.firstElementChild.decode(), document.fonts.ready])
  .then(() => {
    toggle.hidden = false;
    setOn(!calm);
    if (playIntro && on) startIntro();
    new ResizeObserver(() => {
      if (!intro) measure();
    }).observe(document.body);
    addEventListener('resize', () => {
      skipIntro();
      measure();
    });
  })
  .catch(() => root.classList.remove('intro'));
