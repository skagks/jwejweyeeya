// Client-side particle simulation that mimics Java Edition particle behaviour:
// 20 TPS ticks, per-type lifetime/gravity/friction/velocity rules, sprite-by-age animation and
// the command's count/delta/speed semantics. Values follow the vanilla behaviour as closely as
// practical; looks are approximations drawn by sprites.js unless a resource pack is loaded.

const R = Math.random;
const gauss = () => { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const nextInt = (n) => Math.floor(R() * n);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const seq = (prefix, n, reverse = false) => { const a = []; for (let i = 0; i < n; i++) a.push(`${prefix}_${i}`); return reverse ? a.reverse() : a; };

const GEN_REV = seq('generic', 8, true);
const GEN = seq('generic', 8);
const SGA = 'abcdefghijklmnopqrstuvwxyz'.split('').map((c) => `sga_${c}`);

// ---------------------------------------------------------------- block / item colours
const MATERIAL_COLORS = [
  ['redstone', '#b01010'], ['lapis', '#2a5cb0'], ['diamond', '#5ee8e4'], ['emerald', '#22d46a'], ['gold', '#f4d23c'],
  ['iron', '#d8d8d8'], ['netherite', '#4a4447'], ['copper', '#c4704f'], ['amethyst', '#9a6ad1'], ['quartz', '#ece7df'],
  ['obsidian', '#1d1530'], ['crying_obsidian', '#3c0f6e'], ['netherrack', '#71302f'], ['nether_wart', '#7a1517'], ['soul', '#4f3d2f'],
  ['glowstone', '#f7cf74'], ['sea_lantern', '#d4e8e1'], ['shroomlight', '#f19b49'], ['magma', '#9c3b16'], ['lava', '#e0561a'], ['fire', '#ff9a2e'],
  ['water', '#3f6fe0'], ['ice', '#8db4f7'], ['snow', '#f2fbfb'], ['powder_snow', '#f4fbfd'], ['glass', '#c8e6ef'], ['slime', '#7cc46b'], ['honey', '#f1a628'],
  ['prismarine', '#5fa597'], ['end_stone', '#dcdd9e'], ['purpur', '#a77aa7'], ['chorus', '#8f6a8f'], ['sculk', '#0d2a33'], ['moss', '#5a7a2d'],
  ['grass', '#5d9a3a'], ['leaves', '#4f8b2b'], ['cherry', '#f2b6cc'], ['dirt', '#866043'], ['mud', '#3c3837'], ['clay', '#a0a6b3'], ['sand', '#dbd2a1'], ['red_sand', '#be6621'],
  ['gravel', '#857f7c'], ['deepslate', '#4d4d52'], ['blackstone', '#2a2328'], ['basalt', '#4b4b51'], ['tuff', '#6c6d66'], ['calcite', '#dfe0dc'], ['dripstone', '#866b5b'],
  ['stone', '#7f7f7f'], ['cobble', '#7a7a7a'], ['andesite', '#888889'], ['diorite', '#c0c0c1'], ['granite', '#9a6b58'], ['brick', '#966252'],
  ['oak', '#a6844f'], ['spruce', '#735531'], ['birch', '#c5b47b'], ['jungle', '#a37650'], ['acacia', '#ad5d32'], ['dark_oak', '#4d3317'], ['mangrove', '#763531'],
  ['crimson', '#7e3a56'], ['warped', '#2b6963'], ['bamboo', '#c2ad51'], ['pumpkin', '#d27c1d'], ['melon', '#73a02e'], ['hay', '#b5971c'], ['tnt', '#d0392b'],
  ['bone', '#e3dfc6'], ['wool', '#e9ecec'], ['terracotta', '#985f45'], ['beacon', '#7fe3dd'], ['ender', '#1d5c50'], ['blaze', '#f2b51e'], ['slimeball', '#7cc46b'],
  ['snowball', '#f6fcff'], ['egg', '#e6d4ad'], ['feather', '#f0f0f0'], ['paper', '#f1f1f1'], ['book', '#7a4c2c'], ['apple', '#d6262a'], ['carrot', '#ee8a1f'],
  ['potato', '#c9a35a'], ['bread', '#b4843d'], ['coal', '#2b2b2b'], ['charcoal', '#3a3226'], ['stick', '#7a5a33'], ['string', '#ececec'], ['arrow', '#a08a6a'],
  ['sword', '#c9c9c9'], ['axe', '#b0a080'], ['pickaxe', '#b0a080'], ['totem', '#e4c35c'], ['heart', '#d93b4a'], ['nautilus', '#d8b892'], ['ink', '#1a1a2a'],
];
const DYE = {
  white: '#e9ecec', orange: '#f07613', magenta: '#bd44b3', light_blue: '#3aafd9', yellow: '#f8c527', lime: '#70b919', pink: '#ed8dac', gray: '#3e4447',
  light_gray: '#8e8e86', cyan: '#158991', purple: '#792aac', blue: '#35399d', brown: '#724728', green: '#546d1b', red: '#a12722', black: '#141519',
};
const colorCache = new Map();
export function materialColor(id) {
  id = String(id || 'stone').replace(/^minecraft:/, '').replace(/\[.*$/, '').replace(/\{.*$/, '');
  if (colorCache.has(id)) return colorCache.get(id);
  let hex = null;
  for (const [k, v] of Object.entries(DYE)) if (id.startsWith(k + '_')) { hex = v; break; }
  if (!hex) for (const [k, v] of MATERIAL_COLORS) if (id.includes(k)) { hex = v; break; }
  if (!hex) {
    let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
    const hue = Math.abs(h) % 360;
    hex = `hsl(${hue},35%,55%)`;
  }
  const c = cssToRgb(hex);
  colorCache.set(id, c);
  return c;
}
function cssToRgb(css) {
  if (css.startsWith('#')) return [parseInt(css.slice(1, 3), 16) / 255, parseInt(css.slice(3, 5), 16) / 255, parseInt(css.slice(5, 7), 16) / 255];
  const m = css.match(/hsl\((\d+),(\d+)%,(\d+)%\)/);
  const h = +m[1] / 360, s = +m[2] / 100, l = +m[3] / 100;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

/** Parse a particle colour option: [r,g,b] floats, [r,g,b,a], or packed int (A)RGB. */
export function parseColor(v, withAlpha = false) {
  if (Array.isArray(v)) return [v[0] ?? 1, v[1] ?? 1, v[2] ?? 1, v[3] ?? 1];
  if (typeof v === 'number') {
    const n = v >>> 0;
    const a = withAlpha ? ((n >>> 24) & 255) / 255 : 1;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, withAlpha && n <= 0xffffff ? 1 : a];
  }
  return [1, 1, 1, 1];
}

// ---------------------------------------------------------------- particle core
class Particle {
  constructor(sys, x, y, z) {
    this.sys = sys;
    this.x = this.xo = x; this.y = this.yo = y; this.z = this.zo = z;
    this.xd = this.yd = this.zd = 0;
    this.age = 0;
    this.lifetime = Math.floor(4 / (R() * 0.9 + 0.1));
    this.quad = 0.1 * (R() * 0.5 + 0.5) * 2;
    this.gravity = 0; this.friction = 0.98;
    this.hasPhysics = true; this.onGround = false; this.speedUp = false;
    this.r = this.g = this.b = this.a = 1;
    this.roll = this.oRoll = 0;
    this.sprites = GEN; this.spriteMode = 'fixed'; this.sprite = 'generic_0';
    this.lit = 0;
    this.dead = false;
    this.invisible = false;
  }
  /** Particle(level,x,y,z,xa,ya,za): vanilla randomises the direction and keeps a small speed. */
  vel7(xa, ya, za) {
    this.xd = xa + (R() * 2 - 1) * 0.4;
    this.yd = ya + (R() * 2 - 1) * 0.4;
    this.zd = za + (R() * 2 - 1) * 0.4;
    const d0 = (R() + R() + 1) * 0.15;
    const d1 = Math.hypot(this.xd, this.yd, this.zd) || 1;
    this.xd = this.xd / d1 * d0 * 0.4;
    this.yd = this.yd / d1 * d0 * 0.4 + 0.1;
    this.zd = this.zd / d1 * d0 * 0.4;
  }
  pickSprite(list, mode) {
    this.sprites = list; this.spriteMode = mode;
    this.sprite = mode === 'random' ? list[nextInt(list.length)] : list[0];
  }
  spriteFromAge() {
    const n = this.sprites.length;
    this.sprite = this.sprites[clamp(Math.floor(this.age * (n - 1) / Math.max(1, this.lifetime)), 0, n - 1)];
  }
  move(dx, dy, dz) {
    if (this.hasPhysics && this.y >= 0 && this.y + dy < 0) {
      const ody = dy;
      dy = -this.y;
      if (ody !== dy) { this.onGround = ody < 0; this.yd = 0; }
    } else if (dy !== 0) this.onGround = false;
    this.x += dx; this.y += dy; this.z += dz;
  }
  baseTick() {
    this.xo = this.x; this.yo = this.y; this.zo = this.z; this.oRoll = this.roll;
    if (this.age++ >= this.lifetime) { this.dead = true; return false; }
    this.yd -= 0.04 * this.gravity;
    this.move(this.xd, this.yd, this.zd);
    if (this.speedUp && this.y === this.yo) { this.xd *= 1.1; this.zd *= 1.1; }
    this.xd *= this.friction; this.yd *= this.friction; this.zd *= this.friction;
    if (this.onGround) { this.xd *= 0.7; this.zd *= 0.7; }
    return true;
  }
  tick() {
    if (this.baseTick() && this.spriteMode === 'age') this.spriteFromAge();
  }
  size() { return this.quad; }
  color() { return [this.r, this.g, this.b, this.a]; }
}

const grow32 = (p, pt) => p.quad * clamp((p.age + pt) / p.lifetime * 32, 0, 1);
const randCol = (c, f) => (R() * 0.2 + 0.8) * c * f;

function simpleAnimated(p, gravity, fade) {
  p.friction = 0.91; p.gravity = gravity; p.lit = 1;
  p.fade = fade ? [((fade >> 16) & 255) / 255, ((fade >> 8) & 255) / 255, (fade & 255) / 255] : null;
  p.tick = function () {
    if (!this.baseTick()) return;
    this.spriteFromAge();
    if (this.age > this.lifetime / 2) {
      this.a = 1 - (this.age - this.lifetime / 2) / this.lifetime;
      if (this.fade) { this.r += (this.fade[0] - this.r) * 0.2; this.g += (this.fade[1] - this.g) * 0.2; this.b += (this.fade[2] - this.b) * 0.2; }
    }
  };
}

function rising(p, xa, ya, za) {
  p.vel7(xa, ya, za);
  p.friction = 0.96;
  p.xd = p.xd * 0.01 + xa; p.yd = p.yd * 0.01 + ya; p.zd = p.zd * 0.01 + za;
  p.x = p.xo += (R() - R()) * 0.05; p.y = p.yo += (R() - R()) * 0.05; p.z = p.zo += (R() - R()) * 0.05;
  p.lifetime = Math.floor(8 / (R() * 0.8 + 0.2)) + 4;
}

function smokeLike(p, xa, ya, za, { fx = 0.1, fy = 0.1, fz = 0.1, mul = 1, colorMult = 0.3, life = 8, gravity = -0.1, physics = true, base = 0 } = {}) {
  p.vel7(0, 0, 0);
  p.friction = 0.96; p.gravity = gravity; p.speedUp = true;
  p.xd = p.xd * fx + xa; p.yd = p.yd * fy + ya; p.zd = p.zd * fz + za;
  const f = base + R() * colorMult;
  p.r = p.g = p.b = f;
  p.quad *= 0.75 * mul;
  p.lifetime = Math.max(1, Math.floor(life / (R() * 0.8 + 0.2) * mul));
  p.hasPhysics = physics;
  p.pickSprite(GEN_REV, 'age');
  p.size = function (pt) { return grow32(this, pt); };
}

function glowLike(p, rgb, life, vel) {
  p.friction = 0.96; p.speedUp = true; p.quad *= 0.75; p.hasPhysics = false; p.lit = 1;
  [p.r, p.g, p.b] = rgb;
  [p.xd, p.yd, p.zd] = vel;
  p.lifetime = life;
  p.pickSprite(['glow'], 'fixed');
}

function spell(p, xa, ya, za, sprites) {
  p.vel7(0.5 - R(), ya, 0.5 - R());
  p.friction = 0.96; p.gravity = -0.1; p.speedUp = true;
  p.yd *= 0.2;
  if (xa === 0 && za === 0) { p.xd *= 0.1; p.zd *= 0.1; }
  p.quad *= 0.75;
  p.lifetime = Math.floor(8 / (R() * 0.8 + 0.2));
  p.pickSprite(sprites, 'age');
}

function terrain(p, xa, ya, za, rgb) {
  p.vel7(xa, ya, za);
  p.gravity = 1;
  p.r = 0.6 * rgb[0]; p.g = 0.6 * rgb[1]; p.b = 0.6 * rgb[2];
  p.quad /= 2;
  p.pickSprite(['noise'], 'fixed');
  p.uvJitter = true;
}

function flyTowards(p, xa, ya, za, sprites, rgb, lifeBase = 30) {
  p.xs = p.x; p.ys = p.y; p.zs = p.z;
  p.dx = xa; p.dy = ya; p.dz = za;
  p.x = p.xo = p.x + xa; p.y = p.yo = p.y + ya; p.z = p.zo = p.z + za;
  p.quad = 0.1 * (R() * 0.5 + 0.2);
  const f = R() * 0.6 + 0.4;
  p.r = rgb[0] * f; p.g = rgb[1] * f; p.b = rgb[2] * f;
  p.hasPhysics = false; p.lit = 1;
  p.lifetime = Math.floor(R() * 10) + lifeBase;
  p.pickSprite(sprites, 'random');
  p.tick = function () {
    this.xo = this.x; this.yo = this.y; this.zo = this.z;
    if (this.age++ >= this.lifetime) { this.dead = true; return; }
    let t = this.age / this.lifetime;
    t = 1 - t;
    let t1 = 1 - t; t1 *= t1; t1 *= t1;
    this.x = this.xs + this.dx * t; this.y = this.ys + this.dy * t - t1 * 1.2; this.z = this.zs + this.dz * t;
  };
}

function waterOnly(p, sys, type) {
  p.dead = true;
  sys.warnOnce('water:' + type, `'${type}' 파티클은 게임에서도 물속에서만 보입니다 (물 밖에서는 바로 사라짐).`);
}

const dripColors = {
  water: [0.2, 0.3, 1.0, 0], lava: [1.0, 0.2857, 0.083, 1], honey: [0.622, 0.508, 0.082, 0], obsidian_tear: [0.51, 0.03, 0.83, 1],
  dripstone_water: [0.2, 0.3, 1.0, 0], dripstone_lava: [1.0, 0.2857, 0.083, 1], nectar: [0.92, 0.782, 0.72, 0], spore_blossom: [0.32, 0.5, 0.22, 0],
};

// ---------------------------------------------------------------- type table
// Each entry: (p, opts, xa, ya, za, sys) => void, configuring a freshly created Particle at its spawn point.
const TYPES = {
  dust(p, o, xa, ya, za) {
    p.vel7(xa, ya, za);
    p.friction = 0.96; p.speedUp = true;
    p.xd *= 0.1; p.yd *= 0.1; p.zd *= 0.1;
    const f = R() * 0.4 + 0.6;
    const c = o.color || [1, 0, 0];
    p.r = randCol(c[0], f); p.g = randCol(c[1], f); p.b = randCol(c[2], f);
    const scale = clamp(o.scale ?? 1, 0.01, 4);
    p.quad *= 0.75 * scale;
    p.lifetime = Math.max(1, Math.floor(Math.floor(8 / (R() * 0.8 + 0.2)) * scale));
    p.pickSprite(GEN_REV, 'age');
    p.size = function (pt) { return grow32(this, pt); };
  },
  dust_color_transition(p, o, xa, ya, za) {
    TYPES.dust(p, { color: o.from || o.color, scale: o.scale }, xa, ya, za);
    const f = R() * 0.4 + 0.6;
    const from = o.from || [1, 0, 0], to = o.to || [0, 0, 1];
    p.c0 = [randCol(from[0], f), randCol(from[1], f), randCol(from[2], f)];
    p.c1 = [randCol(to[0], f), randCol(to[1], f), randCol(to[2], f)];
    p.color = function (pt) {
      const t = (this.age + pt) / (this.lifetime + 1);
      return [this.c0[0] + (this.c1[0] - this.c0[0]) * t, this.c0[1] + (this.c1[1] - this.c0[1]) * t, this.c0[2] + (this.c1[2] - this.c0[2]) * t, this.a];
    };
  },
  end_rod(p, o, xa, ya, za) {
    simpleAnimated(p, 0.0125, 15916745);
    p.xd = xa; p.yd = ya; p.zd = za;
    p.quad *= 0.75; p.lifetime = 60 + nextInt(12);
    p.pickSprite(seq('glitter', 8, true), 'age');
  },
  firework(p, o, xa, ya, za) {
    simpleAnimated(p, 0.1, 0);
    p.xd = xa; p.yd = ya; p.zd = za;
    p.quad *= 0.75; p.lifetime = 48 + nextInt(12);
    p.pickSprite(seq('spark', 8, true), 'age');
  },
  totem_of_undying(p, o, xa, ya, za) {
    simpleAnimated(p, 1.25, 0);
    p.friction = 0.6;
    p.xd = xa; p.yd = ya; p.zd = za;
    p.quad *= 0.75; p.lifetime = 60 + nextInt(12);
    if (nextInt(4) === 0) { p.r = 0.6 + R() * 0.2; p.g = 0.6 + R() * 0.3; p.b = R() * 0.2; }
    else { p.r = 0.1 + R() * 0.2; p.g = 0.4 + R() * 0.3; p.b = R() * 0.2; }
    p.pickSprite(seq('glitter', 8, true), 'age');
  },
  flame(p, o, xa, ya, za) {
    rising(p, xa, ya, za);
    p.lit = 1;
    p.pickSprite([o._sprite || 'flame'], 'fixed');
    if (o._small) p.quad *= 0.5;
    p.size = function (pt) { const f = (this.age + pt) / this.lifetime; return this.quad * (1 - f * f * 0.5); };
  },
  small_flame(p, o, xa, ya, za) { TYPES.flame(p, { _small: true }, xa, ya, za); },
  soul_fire_flame(p, o, xa, ya, za) { TYPES.flame(p, { _sprite: 'soul_fire_flame' }, xa, ya, za); },
  copper_fire_flame(p, o, xa, ya, za) { TYPES.flame(p, { _sprite: 'copper_fire_flame' }, xa, ya, za); },
  soul(p, o, xa, ya, za) {
    rising(p, xa, ya, za);
    p.lit = 1; p.quad *= 1.5;
    p.pickSprite(seq('soul', 11), 'age');
  },
  sculk_soul(p, o, xa, ya, za) {
    rising(p, xa, ya, za);
    p.lit = 1; p.quad *= 1.5;
    p.pickSprite(seq('sculk_soul', 11), 'age');
  },
  electric_spark(p, o, xa, ya, za) { glowLike(p, [1, 0.9, 1], nextInt(2) + 2, [xa * 0.25, ya * 0.25, za * 0.25]); },
  wax_on(p, o, xa, ya, za) { glowLike(p, [0.91, 0.55, 0.08], nextInt(30) + 10, [xa * 0.005, ya * 0.01, za * 0.005]); },
  wax_off(p, o, xa, ya, za) { glowLike(p, [1, 0.9, 1], nextInt(30) + 10, [xa * 0.005, ya * 0.01, za * 0.005]); },
  scrape(p, o, xa, ya, za) { glowLike(p, [0.29, 0.58, 0.51], nextInt(30) + 10, [xa * 0.01, ya * 0.01, za * 0.01]); },
  glow(p, o, xa, ya, za) {
    glowLike(p, R() < 0.5 ? [0.6, 1, 0.8] : [0.08, 0.4, 0.4], 10 + nextInt(40), [xa * 0.5, ya + 0.02 * (R() - 0.5), za * 0.5]);
  },
  crit(p, o, xa, ya, za) {
    p.vel7(0, 0, 0);
    p.friction = 0.7; p.gravity = 0.5;
    p.xd = p.xd * 0.1 + xa * 0.4; p.yd = p.yd * 0.1 + ya * 0.4; p.zd = p.zd * 0.1 + za * 0.4;
    const f = R() * 0.3 + 0.6; p.r = p.g = p.b = f;
    p.quad *= 0.75;
    p.lifetime = Math.max(1, Math.floor(6 / (R() * 0.8 + 0.6)));
    p.hasPhysics = false;
    p.pickSprite(['critical_hit'], 'fixed');
    p.size = function (pt) { return grow32(this, pt); };
  },
  enchanted_hit(p, o, xa, ya, za) {
    TYPES.crit(p, o, xa, ya, za);
    p.r *= 0.3; p.g *= 0.8;
    p.pickSprite(['enchanted_hit'], 'fixed');
  },
  damage_indicator(p, o, xa, ya, za) {
    TYPES.crit(p, o, xa, ya + 1, za);
    p.lifetime = 20;
    p.pickSprite(['damage'], 'fixed');
  },
  witch(p, o, xa, ya, za) {
    spell(p, xa, ya, za, seq('spell', 8, true));
    const f = R() * 0.5 + 0.35; p.r = f; p.g = 0; p.b = f;
  },
  effect(p, o, xa, ya, za) {
    spell(p, xa, ya, za, seq('effect', 8, true));
    if (o.color) [p.r, p.g, p.b] = o.color;
  },
  instant_effect(p, o, xa, ya, za) {
    spell(p, xa, ya, za, seq('spell', 8, true));
    if (o.color) [p.r, p.g, p.b] = o.color;
  },
  entity_effect(p, o, xa, ya, za) {
    if (o.legacyColor) { spell(p, 0, 0, 0, seq('effect', 8, true)); [p.r, p.g, p.b] = o.legacyColor; return; }
    spell(p, xa, ya, za, seq('effect', 8, true));
    const c = o.color || [1, 1, 1, 1];
    p.r = c[0]; p.g = c[1]; p.b = c[2]; p.a = c[3] ?? 1;
  },
  infested(p, o, xa, ya, za) { spell(p, xa, ya, za, seq('spell', 8, true)); p.r = p.g = p.b = 0.62; },
  raid_omen(p, o, xa, ya, za) { flyTowards(p, xa, ya, za, seq('spell', 8), [0.85, 0.15, 0.2], 18); },
  trial_omen(p, o, xa, ya, za) { flyTowards(p, xa, ya, za, seq('spell', 8), [0.35, 0.8, 0.9], 18); },
  ominous_spawning(p, o, xa, ya, za) { flyTowards(p, xa, ya, za, seq('spell', 8), [0.4, 0.75, 1.0], 18); },
  portal(p, o, xa, ya, za) {
    p.xs = p.x; p.ys = p.y; p.zs = p.z;
    p.xd = xa; p.yd = ya; p.zd = za;
    p.x = p.xo = p.x + xa; p.y = p.yo = p.y + ya + 1; p.z = p.zo = p.z + za;
    p.quad = 0.1 * (R() * 0.2 + 0.5);
    const f = R() * 0.6 + 0.4;
    p.r = f * 0.9; p.g = f * 0.3; p.b = f;
    p.lifetime = Math.floor(R() * 10) + 40;
    p.lit = 1; p.hasPhysics = false;
    p.pickSprite(GEN, 'random');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      const f2 = this.age / this.lifetime;
      const f1 = -f2 + f2 * f2 * 2;
      const k = 1 - f1;
      this.x = this.xs + this.xd * k; this.y = this.ys + this.yd * k + (1 - f2); this.z = this.zs + this.zd * k;
    };
    p.size = function (pt) { let f = (this.age + pt) / this.lifetime; f = 1 - f; f *= f; f = 1 - f; return this.quad * f; };
  },
  reverse_portal(p, o, xa, ya, za) {
    TYPES.portal(p, o, xa, ya, za);
    p.x = p.xo = p.xs; p.y = p.yo = p.ys; p.z = p.zo = p.zs;
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      const f = this.age / this.lifetime;
      this.x += this.xd * f * 0.25; this.y += this.yd * f * 0.25; this.z += this.zd * f * 0.25;
    };
    p.size = function (pt) { return this.quad * (1 - ((this.age + pt) / this.lifetime) * 0.25); };
  },
  enchant(p, o, xa, ya, za) { flyTowards(p, xa, ya, za, SGA, [0.9, 0.9, 1], 30); },
  nautilus(p, o, xa, ya, za) { flyTowards(p, xa, ya, za, ['nautilus'], [0.9, 0.9, 1], 30); },
  vault_connection(p, o, xa, ya, za) { flyTowards(p, xa, ya, za, ['glow'], [0.75, 0.95, 1], 30); },
  smoke(p, o, xa, ya, za) { smokeLike(p, xa, ya, za); },
  large_smoke(p, o, xa, ya, za) { smokeLike(p, xa, ya, za, { mul: 2.5 }); },
  white_smoke(p, o, xa, ya, za) { smokeLike(p, xa, ya, za, { colorMult: 0.3, base: 0.7, life: 12 }); },
  ash(p, o, xa, ya, za) { smokeLike(p, xa, ya, za, { fx: 0.1, fy: -0.1, fz: 0.1, colorMult: 0.5, life: 20, gravity: 0.0125 }); },
  white_ash(p, o, xa, ya, za) {
    smokeLike(p, xa, ya, za, { fx: 0.1, fy: -0.1, fz: 0.1, colorMult: 0, life: 20, gravity: 0.0125 });
    p.r = 0.95; p.g = 0.94; p.b = 0.97;
  },
  dust_plume(p, o, xa, ya, za) { smokeLike(p, xa, ya, za, { fx: 0.7, fy: 0.6, fz: 0.7, life: 40, gravity: 0.5, base: 0 }); p.r = 0.85; p.g = 0.75; p.b = 0.58; },
  cloud(p, o, xa, ya, za) {
    p.vel7(0, 0, 0);
    p.friction = 0.96;
    p.xd = p.xd * 0.1 + xa; p.yd = p.yd * 0.1 + ya; p.zd = p.zd * 0.1 + za;
    const f = 1 - R() * 0.3; p.r = p.g = p.b = f;
    p.quad *= 1.875;
    p.lifetime = Math.max(1, Math.floor(Math.floor(8 / (R() * 0.8 + 0.3)) * 2.5));
    p.hasPhysics = false;
    p.pickSprite(GEN_REV, 'age');
    p.size = function (pt) { return grow32(this, pt); };
  },
  sneeze(p, o, xa, ya, za) { TYPES.cloud(p, o, xa, ya, za); p.r = 0.78; p.g = 1; p.b = 0.44; },
  poof(p, o, xa, ya, za) {
    p.gravity = -0.1; p.friction = 0.9;
    p.xd = xa + (R() * 2 - 1) * 0.05; p.yd = ya + (R() * 2 - 1) * 0.05; p.zd = za + (R() * 2 - 1) * 0.05;
    const f = R() * 0.3 + 0.7; p.r = p.g = p.b = f;
    p.quad = 0.1 * (R() * R() * 6 + 1);
    p.lifetime = Math.floor(16 / (R() * 0.8 + 0.2)) + 2;
    p.pickSprite(GEN_REV, 'age');
  },
  explosion(p, o, xa) {
    p.lifetime = 6 + nextInt(4);
    const f = R() * 0.6 + 0.4; p.r = p.g = p.b = f;
    p.quad = 2 * (1 - xa * 0.5);
    p.lit = 1; p.hasPhysics = false;
    p.pickSprite(seq('explosion', 16), 'age');
    p.tick = function () { this.xo = this.x; this.yo = this.y; this.zo = this.z; if (this.age++ >= this.lifetime) { this.dead = true; return; } this.spriteFromAge(); };
  },
  explosion_emitter(p, o, xa, ya, za, sys) {
    p.invisible = true; p.lifetime = 8;
    p.tick = function () {
      for (let i = 0; i < 6; i++) {
        sys.spawn('explosion', {}, this.x + (R() - R()) * 4, this.y + (R() - R()) * 4, this.z + (R() - R()) * 4, this.age / this.lifetime, 0, 0);
      }
      if (++this.age >= this.lifetime) this.dead = true;
    };
  },
  flash(p, o) {
    p.lifetime = 4; p.lit = 1; p.hasPhysics = false;
    if (o.color) [p.r, p.g, p.b] = o.color;
    p.pickSprite(['flash'], 'fixed');
    p.tick = function () { this.xo = this.x; this.yo = this.y; this.zo = this.z; if (this.age++ >= this.lifetime) this.dead = true; };
    p.size = function (pt) { return 7.1 * Math.sin((this.age + pt - 1) * 0.25 * Math.PI); };
    p.color = function (pt) { return [this.r, this.g, this.b, clamp(0.6 - (this.age + pt - 1) * 0.25 * 0.5, 0, 1)]; };
  },
  heart(p, o, xa, ya, za) {
    p.vel7(0, 0, 0);
    p.speedUp = true; p.friction = 0.86;
    p.xd *= 0.01; p.yd *= 0.01; p.zd *= 0.01; p.yd += 0.1;
    p.quad *= 1.5; p.lifetime = 16; p.hasPhysics = false;
    p.pickSprite([o._sprite || 'heart'], 'fixed');
    p.size = function (pt) { return grow32(this, pt); };
  },
  angry_villager(p, o, xa, ya, za) { p.y = p.yo = p.y + 0.5; TYPES.heart(p, { _sprite: 'angry' }, xa, ya, za); },
  note(p, o, xa) {
    p.vel7(0, 0, 0);
    p.speedUp = true; p.friction = 0.66;
    p.xd *= 0.01; p.yd *= 0.01; p.zd *= 0.01; p.yd += 0.2;
    p.r = Math.max(0, Math.sin((xa + 0) * Math.PI * 2) * 0.65 + 0.35);
    p.g = Math.max(0, Math.sin((xa + 1 / 3) * Math.PI * 2) * 0.65 + 0.35);
    p.b = Math.max(0, Math.sin((xa + 2 / 3) * Math.PI * 2) * 0.65 + 0.35);
    p.quad *= 1.5; p.lifetime = 6; p.hasPhysics = false;
    p.pickSprite(['note'], 'fixed');
    p.size = function (pt) { return grow32(this, pt); };
  },
  happy_villager(p, o, xa, ya, za) {
    p.vel7(xa, ya, za);
    p.quad *= R() * 0.6 + 0.5;
    p.xd *= 0.02; p.yd *= 0.02; p.zd *= 0.02;
    p.lifetime = Math.floor(20 / (R() * 0.8 + 0.2));
    p.friction = 0.99; p.hasPhysics = false;
    p.pickSprite([o._sprite || 'glint'], 'fixed');
    if (o._rgb) [p.r, p.g, p.b] = o._rgb;
  },
  composter(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_1', _rgb: [0.4, 0.75, 0.2] }, xa, ya, za); },
  mycelium(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_2', _rgb: [0.55, 0.45, 0.55] }, xa, ya, za); },
  dolphin(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_2', _rgb: [0.3, 0.5, 1] }, xa, ya, za); },
  egg_crack(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_3', _rgb: [0.95, 0.93, 0.85] }, xa, ya, za); },
  crimson_spore(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_4', _rgb: [0.9, 0.1, 0.1] }, xa, ya, za); },
  warped_spore(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_4', _rgb: [0.1, 0.1, 0.7] }, xa, ya, za); },
  spore_blossom_air(p, o, xa, ya, za) { TYPES.happy_villager(p, { _sprite: 'generic_4', _rgb: [0.32, 0.5, 0.22] }, xa, ya, za); p.lifetime = 300; },
  firefly(p, o, xa, ya, za) {
    p.xd = (R() - 0.5) * 0.02; p.yd = (R() - 0.5) * 0.02; p.zd = (R() - 0.5) * 0.02;
    p.friction = 0.96; p.lit = 1; p.hasPhysics = false; p.quad *= 0.6;
    p.lifetime = 120 + nextInt(80);
    p.pickSprite(['firefly'], 'fixed');
    p.color = function (pt) { const t = (this.age + pt) / this.lifetime; return [1, 1, 1, clamp(Math.sin(t * Math.PI) * 1.4, 0, 1)]; };
  },
  falling_dust(p, o) {
    const c = materialColor(o.block);
    p.r = c[0] * 0.95; p.g = c[1] * 0.95; p.b = c[2] * 0.95;
    p.quad *= 0.67;
    p.lifetime = Math.max(1, Math.floor(32 / (R() * 0.8 + 0.2)));
    p.rotSpeed = (R() - 0.5) * 0.1;
    p.roll = R() * Math.PI * 2;
    p.pickSprite(GEN_REV, 'age');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z; this.oRoll = this.roll;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      this.spriteFromAge();
      this.roll += Math.PI * this.rotSpeed * 2;
      if (this.onGround) { this.oRoll = this.roll = 0; }
      this.move(this.xd, this.yd, this.zd);
      this.yd -= 0.003; this.yd = Math.max(this.yd, -0.14);
    };
  },
  block(p, o, xa, ya, za) { terrain(p, xa, ya, za, materialColor(o.block)); },
  block_crumble(p, o, xa, ya, za) { terrain(p, xa, ya, za, materialColor(o.block)); },
  dust_pillar(p, o, xa, ya, za) { terrain(p, xa, ya, za, materialColor(o.block)); },
  item(p, o, xa, ya, za) { terrain(p, xa, ya, za, materialColor(o.item)); },
  item_slime(p, o, xa, ya, za) { terrain(p, xa, ya, za, [0.48, 0.78, 0.42]); },
  item_snowball(p, o, xa, ya, za) { terrain(p, xa, ya, za, [1, 1, 1]); },
  item_cobweb(p, o, xa, ya, za) { terrain(p, xa, ya, za, [1, 1, 1]); p.pickSprite(['item_cobweb'], 'fixed'); },
  block_marker(p, o) {
    p.lifetime = 80; p.quad = 0.5; p.hasPhysics = false;
    const id = String(o.block || '').replace(/^minecraft:/, '');
    if (id.startsWith('barrier')) p.pickSprite(['barrier'], 'fixed');
    else if (id.startsWith('light')) { p.pickSprite(['glow'], 'fixed'); p.r = 1; p.g = 0.9; p.b = 0.4; p.lit = 1; }
    else { const c = materialColor(id); [p.r, p.g, p.b] = c; p.pickSprite(['noise'], 'fixed'); }
    p.tick = function () { this.xo = this.x; this.yo = this.y; this.zo = this.z; if (this.age++ >= this.lifetime) this.dead = true; };
  },
  bubble(p, o, xa, ya, za, sys) { waterOnly(p, sys, 'bubble'); },
  bubble_column_up(p, o, xa, ya, za, sys) { waterOnly(p, sys, 'bubble_column_up'); },
  current_down(p, o, xa, ya, za, sys) { waterOnly(p, sys, 'current_down'); },
  underwater(p, o, xa, ya, za, sys) { waterOnly(p, sys, 'underwater'); },
  bubble_pop(p, o, xa, ya, za) {
    p.lifetime = 4; p.gravity = 0.008; p.xd = xa; p.yd = ya; p.zd = za;
    p.pickSprite(seq('bubble_pop', 5), 'age');
  },
  splash(p, o, xa, ya, za) {
    p.xd *= 0.3; p.yd = R() * 0.2 + 0.1; p.zd *= 0.3;
    if (ya === 0 && (xa !== 0 || za !== 0)) { p.xd = xa; p.yd = 0.1; p.zd = za; }
    p.gravity = 1.5; p.friction = 0.98;
    p.r = 0.6; p.g = 0.75; p.b = 1;
    p.lifetime = Math.floor(8 / (R() * 0.8 + 0.2));
    p.pickSprite(seq('splash', 4), 'random');
  },
  rain(p, o, xa, ya, za) { TYPES.splash(p, o, 0, 0, 0); },
  fishing(p, o, xa, ya, za) { TYPES.splash(p, o, xa, ya, za); p.gravity = 0; p.yd = 0; },
  dragon_breath(p, o, xa, ya, za) {
    p.xd = xa; p.yd = ya; p.zd = za;
    p.r = 0.72 + R() * 0.16; p.g = 0; p.b = 0.82 + R() * 0.15;
    p.quad *= 0.75; p.lit = 1;
    p.lifetime = Math.floor(20 / (R() * 0.8 + 0.2));
    p.pickSprite(GEN_REV, 'age');
    p.hit = false;
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      this.spriteFromAge();
      if (this.onGround) { this.yd = 0; this.hit = true; }
      if (this.hit) this.yd += 0.002;
      this.move(this.xd, this.yd, this.zd);
      if (this.y === this.yo) { this.xd *= 1.1; this.zd *= 1.1; }
      this.xd *= 0.96; this.zd *= 0.96;
      if (this.hit) this.yd *= 0.96;
    };
    p.size = function (pt) { return grow32(this, pt); };
  },
  lava(p, o, xa, ya, za, sys) {
    p.vel7(xa, ya, za);
    p.gravity = 0.75; p.friction = 0.999;
    p.xd *= 0.8; p.zd *= 0.8; p.yd = R() * 0.4 + 0.05;
    p.quad *= R() * 2 + 0.2;
    p.lifetime = Math.floor(16 / (R() * 0.8 + 0.2));
    p.lit = 1;
    p.pickSprite(['lava'], 'fixed');
    p.size = function (pt) { const f = (this.age + pt) / this.lifetime; return this.quad * (1 - f * f); };
    const base = p.tick;
    p.tick = function () {
      base.call(this);
      if (!this.dead && R() > this.age / this.lifetime) sys.spawn('smoke', {}, this.x, this.y, this.z, this.xd, this.yd, this.zd);
    };
  },
  campfire_cosy_smoke(p, o, xa, ya, za) {
    p.quad *= 3; p.lifetime = nextInt(50) + 80;
    p.gravity = 3e-6; p.xd = xa; p.yd = ya + R() / 500; p.zd = za;
    p.a = 0.9; p.hasPhysics = false;
    p.pickSprite(seq('big_smoke', 12), 'random');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime || this.a <= 0) { this.dead = true; return; }
      this.xd += R() / 5000 * (R() > 0.5 ? 1 : -1);
      this.zd += R() / 5000 * (R() > 0.5 ? 1 : -1);
      this.yd -= this.gravity;
      this.move(this.xd, this.yd, this.zd);
      if (this.age >= this.lifetime - 60 && this.a > 0.01) this.a -= 0.015;
    };
  },
  campfire_signal_smoke(p, o, xa, ya, za) { TYPES.campfire_cosy_smoke(p, o, xa, ya, za); p.lifetime = nextInt(50) + 280; p.a = 0.95; },
  sonic_boom(p) {
    TYPES.explosion(p, {}, 0);
    p.lifetime = 16; p.quad = 1.5; p.r = p.g = p.b = 1;
    p.pickSprite(seq('sonic_boom', 16), 'age');
  },
  sweep_attack(p, o, xa) {
    p.lifetime = 4;
    const f = R() * 0.6 + 0.4; p.r = p.g = p.b = f;
    p.quad = 1 - xa * 0.5;
    p.lit = 1; p.hasPhysics = false;
    p.pickSprite(seq('sweep', 8), 'age');
    p.tick = function () { this.xo = this.x; this.yo = this.y; this.zo = this.z; if (this.age++ >= this.lifetime) { this.dead = true; return; } this.spriteFromAge(); };
  },
  gust(p, o) {
    p.lifetime = 12 + nextInt(4); p.quad = o._small ? 0.15 : 1.0; p.lit = 1; p.hasPhysics = false;
    p.pickSprite(seq('gust', 12), 'age');
    p.tick = function () { this.xo = this.x; this.yo = this.y; this.zo = this.z; if (this.age++ >= this.lifetime) { this.dead = true; return; } this.spriteFromAge(); };
  },
  small_gust(p, o) { TYPES.gust(p, { _small: true }); },
  gust_emitter_large(p, o, xa, ya, za, sys) {
    p.invisible = true; p.lifetime = 7;
    p.tick = function () {
      for (let i = 0; i < 2; i++) sys.spawn('gust', {}, this.x + (R() - R()) * 3, this.y + (R() - R()) * 3, this.z + (R() - R()) * 3, 0, 0, 0);
      if (++this.age >= this.lifetime) this.dead = true;
    };
  },
  gust_emitter_small(p, o, xa, ya, za, sys) {
    TYPES.gust_emitter_large(p, o, xa, ya, za, sys);
    p.tick = function () { sys.spawn('gust', {}, this.x + (R() - R()), this.y + (R() - R()), this.z + (R() - R()), 0, 0, 0); if (++this.age >= this.lifetime) this.dead = true; };
  },
  shriek(p, o) {
    p.delay = o.delay || 0;
    p.lifetime = 30 + p.delay; p.quad = 0.85; p.yd = 0.1; p.lit = 1; p.hasPhysics = false;
    p.r = 0.25; p.g = 0.9; p.b = 0.8;
    p.pickSprite(['shriek'], 'fixed');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      if (this.age > this.delay) this.y += this.yd;
    };
    p.color = function (pt) {
      if (this.age < this.delay) return [0, 0, 0, 0];
      return [this.r, this.g, this.b, clamp(1 - (this.age - this.delay + pt) / 30, 0, 1)];
    };
  },
  sculk_charge(p, o, xa, ya, za) {
    p.friction = 0.96; p.quad *= 1.5; p.lit = 1;
    p.xd = xa; p.yd = ya; p.zd = za;
    p.lifetime = nextInt(12) + 8;
    p.roll = o.roll || 0; p.oRoll = p.roll;
    p.pickSprite(seq('sculk_charge', 7), 'age');
  },
  sculk_charge_pop(p, o, xa, ya, za) {
    p.friction = 0.96; p.lit = 1; p.xd = xa; p.yd = ya; p.zd = za;
    p.lifetime = nextInt(2) + 4;
    p.pickSprite(seq('sculk_charge_pop', 4), 'age');
  },
  vibration(p, o) {
    const dest = o.destination || [p.x, p.y, p.z];
    p.from = [p.x, p.y, p.z]; p.to = dest;
    p.lifetime = Math.max(1, o.ticks ?? 20); p.quad = 0.3; p.lit = 1; p.hasPhysics = false;
    p.pickSprite(['vibration'], 'fixed');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      const t = this.age / this.lifetime;
      this.x = this.from[0] + (this.to[0] - this.from[0]) * t;
      this.y = this.from[1] + (this.to[1] - this.from[1]) * t + Math.sin(t * Math.PI) * 0.4;
      this.z = this.from[2] + (this.to[2] - this.from[2]) * t;
    };
  },
  trail(p, o) {
    p.target = o.target || [p.x, p.y, p.z];
    p.lifetime = Math.max(1, o.duration ?? 20);
    if (o.color) [p.r, p.g, p.b] = o.color;
    p.quad = 0.26 * 0.5; p.hasPhysics = false;
    p.pickSprite(['generic_4'], 'fixed');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      const left = this.lifetime - this.age + 1;
      this.x += (this.target[0] - this.x) / left; this.y += (this.target[1] - this.y) / left; this.z += (this.target[2] - this.z) / left;
    };
  },
  squid_ink(p, o, xa, ya, za) {
    simpleAnimated(p, 0, 0);
    p.friction = 0.92; p.quad *= 0.5; p.lit = 0;
    p.xd = xa; p.yd = ya; p.zd = za;
    p.r = p.g = p.b = 0.08;
    p.lifetime = Math.floor(8 / (R() * 0.8 + 0.2)) + 4;
    p.pickSprite(GEN, 'age');
  },
  glow_squid_ink(p, o, xa, ya, za) { TYPES.squid_ink(p, o, xa, ya, za); p.r = 0.2; p.g = 0.8; p.b = 0.8; p.lit = 1; },
  snowflake(p, o, xa, ya, za) {
    p.gravity = 0.225; p.friction = 1;
    p.xd = xa + (R() * 2 - 1) * 0.05; p.yd = ya + (R() * 2 - 1) * 0.05; p.zd = za + (R() * 2 - 1) * 0.05;
    p.quad = 0.1 * (R() * R() + 1);
    p.lifetime = Math.floor(16 / (R() * 0.8 + 0.2)) + 2;
    p.pickSprite(['snowflake'], 'fixed');
    const base = p.tick;
    p.tick = function () { base.call(this); this.xd *= 0.95; this.yd *= 0.9; this.zd *= 0.95; };
  },
  cherry_leaves(p, o) {
    p.lifetime = 300; p.gravity = 0; p.friction = 1;
    p.roll = p.oRoll = R() * Math.PI * 2;
    p.spin = (R() - 0.5) * 0.12; p.sway = R() * 6.28;
    p.quad *= 0.6 + R() * 0.3;
    if (o.color) [p.r, p.g, p.b] = o.color;
    p.pickSprite(o._leaf ? ['leaf'] : seq('cherry', 12), 'random');
    p.tick = function () {
      this.xo = this.x; this.yo = this.y; this.zo = this.z; this.oRoll = this.roll;
      if (this.age++ >= this.lifetime) { this.dead = true; return; }
      if (this.onGround) { if (this.age > this.lifetime - 40) this.a = Math.max(0, this.a - 0.03); return; }
      this.yd = Math.max(this.yd - 0.0025, -0.045);
      this.xd = Math.sin(this.age * 0.06 + this.sway) * 0.012;
      this.zd = Math.cos(this.age * 0.05 + this.sway) * 0.012;
      this.roll += this.spin;
      this.move(this.xd, this.yd, this.zd);
    };
  },
  pale_oak_leaves(p, o) { TYPES.cherry_leaves(p, { _leaf: true, color: [0.85, 0.85, 0.8] }); },
  tinted_leaves(p, o) { TYPES.cherry_leaves(p, { _leaf: true, color: o.color || [0.35, 0.6, 0.2] }); },
  falling_spore_blossom(p) { TYPES.cherry_leaves(p, { _leaf: true, color: [0.32, 0.5, 0.22] }); p.lifetime = 64; },
  trial_spawner_detection(p, o, xa, ya, za) {
    rising(p, xa, ya, za); p.lit = 1; p.quad *= 0.75;
    p.pickSprite(['flame'], 'fixed');
  },
  trial_spawner_detection_ominous(p, o, xa, ya, za) { TYPES.trial_spawner_detection(p, o, xa, ya, za); p.pickSprite(['soul_fire_flame'], 'fixed'); },
};

// drips: dripping_X / falling_X / landing_X
for (const [name, c] of Object.entries(dripColors)) {
  const set = (p) => { p.r = c[0]; p.g = c[1]; p.b = c[2]; p.lit = c[3]; };
  TYPES[`dripping_${name}`] = (p) => {
    set(p); p.quad *= 0.75; p.gravity = 0.03; p.lifetime = 40; p.xd = p.yd = p.zd = 0;
    p.pickSprite(['drip_hang'], 'fixed');
  };
  TYPES[`falling_${name}`] = (p, o, xa, ya, za) => {
    set(p); p.quad *= 0.75; p.gravity = 1.5; p.friction = 0.98;
    p.lifetime = Math.floor(64 / (R() * 0.8 + 0.2));
    p.xd = xa; p.yd = ya; p.zd = za;
    p.pickSprite(['drip_fall'], 'fixed');
    const base = p.tick;
    p.tick = function () { base.call(this); if (this.onGround) { this.dead = true; this.sys.spawn(`landing_${name}`, {}, this.x, this.y, this.z, 0, 0, 0); } };
  };
  TYPES[`landing_${name}`] = (p) => {
    set(p); p.quad *= 0.75; p.lifetime = Math.floor(16 / (R() * 0.8 + 0.2)); p.gravity = 0;
    p.pickSprite(['drip_land'], 'fixed');
  };
}

const ALIASES = {
  ambient_entity_effect: 'entity_effect', mob_effect: 'entity_effect', spell: 'effect', instant_spell: 'instant_effect', witch_spell: 'witch',
  reddust: 'dust', redstone: 'dust', fireworks_spark: 'firework', fireworks: 'firework', large_explosion: 'explosion', huge_explosion: 'explosion_emitter',
  enchantment_table: 'enchant', villager_happy: 'happy_villager', villager_angry: 'angry_villager', magic_crit: 'enchanted_hit', water_splash: 'splash',
  smoke_normal: 'smoke', smoke_large: 'large_smoke', drip_water: 'dripping_water', drip_lava: 'dripping_lava', snowball: 'item_snowball', slime: 'item_slime',
  totem: 'totem_of_undying', sweep: 'sweep_attack', sonicboom: 'sonic_boom', falling_obsidian_tear: 'falling_obsidian_tear',
};

export const KNOWN_TYPES = new Set([...Object.keys(TYPES), ...Object.keys(ALIASES)]);

/**
 * Register a particle type from a mod (e.g. 'absolute:star'). `init(p, opts, xa, ya, za, sys)` configures a fresh
 * particle; it may replace p.tick / p.size(pt) / p.color(pt). Sprite names are texture file names without namespace.
 */
export function registerParticleType(name, init) {
  TYPES[name] = init;
  KNOWN_TYPES.add(name);
}
export { Particle };

// ---------------------------------------------------------------- system
export class ParticleSystem {
  constructor(log) {
    this.log = log;
    this.list = [];
    this.max = 30000;
    this.warned = new Set();
    this.spriteOverrides = new Map(); // particle type -> sprite name list (from resource packs)
  }
  warnOnce(key, msg) { if (this.warned.has(key)) return; this.warned.add(key); this.log.warn(msg); }
  resolve(type) {
    type = String(type).toLowerCase().replace(/^minecraft:/, '');
    return ALIASES[type] || type;
  }
  has(type) { return !!TYPES[this.resolve(type)]; }
  /** Spawn one particle as the client does for a single `addParticle` call. */
  spawn(type, opts, x, y, z, xa, ya, za) {
    if (this.list.length >= this.max) {
      this.warnOnce('cap', `파티클이 ${this.max.toLocaleString()}개를 넘어 이후 파티클은 생략합니다.`);
      return null;
    }
    const t = this.resolve(type);
    const init = TYPES[t];
    const p = new Particle(this, x, y, z);
    if (init) init(p, opts || {}, xa, ya, za, this);
    else {
      this.warnOnce('unknown:' + t, `아직 모양을 흉내내지 못하는 파티클 '${t}' — 흰 점으로 표시합니다.`);
      p.vel7(xa, ya, za);
    }
    const ov = this.spriteOverrides.get(t);
    if (ov && ov.length) {
      p.sprites = ov;
      if (p.spriteMode === 'fixed') p.sprite = ov[0];
      else if (p.spriteMode === 'random') p.sprite = ov[nextInt(ov.length)];
      else p.sprite = ov[0];
      if (p.spriteMode === 'fixed' && ov.length > 1) p.spriteMode = 'age';
    }
    if (!p.dead) this.list.push(p);
    return p;
  }
  /** Emulates the client handling of a /particle packet (count/delta/speed semantics). */
  emit(type, opts, x, y, z, dx, dy, dz, speed, count) {
    if (count === 0) {
      return this.spawn(type, opts, x, y, z, speed * dx, speed * dy, speed * dz) ? 1 : 0;
    }
    let n = 0;
    for (let i = 0; i < count; i++) {
      const ox = gauss() * dx, oy = gauss() * dy, oz = gauss() * dz;
      const vx = gauss() * speed, vy = gauss() * speed, vz = gauss() * speed;
      if (this.spawn(type, opts, x + ox, y + oy, z + oz, vx, vy, vz)) n++;
    }
    return n;
  }
  tick() {
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p.dead) p.tick();
    }
    let w = 0;
    for (let i = 0; i < list.length; i++) if (!list[i].dead) list[w++] = list[i];
    list.length = w;
  }
  clear() { this.list.length = 0; }
  get count() { return this.list.length; }
}
