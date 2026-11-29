// Procedural pixel-art sprite atlas for Java Edition particles.
// Sprites are original drawings that only approximate each particle's look; sprite *names*
// follow the game's texture names (generic_0, glitter_3, flame, ...) so a resource pack loaded
// into the viewer (assets/minecraft/textures/particle/*.png) replaces them one-to-one.
import * as THREE from 'three';

const CELL = 32;
const ATLAS = 1024;
const COLS = ATLAS / CELL;

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export class SpriteAtlas {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = ATLAS;
    this.ctx = this.canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.map = new Map();
    this.next = 0;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    buildDefaultSprites(this);
    this.texture.needsUpdate = true;
  }

  _cell(name) {
    let e = this.map.get(name);
    if (e) return e;
    const idx = this.next++;
    const cx = (idx % COLS) * CELL, cy = Math.floor(idx / COLS) * CELL;
    const inset = 0.5;
    e = {
      cx, cy,
      uv: [(cx + inset) / ATLAS, 1 - (cy + CELL - inset) / ATLAS, (cx + CELL - inset) / ATLAS, 1 - (cy + inset) / ATLAS],
    };
    this.map.set(name, e);
    return e;
  }

  /** Paint an n×n pixel sprite. painter(set) where set(x, y, [r,g,b], alpha=1). */
  add(name, n, painter) {
    const e = this._cell(name);
    const g = this.ctx;
    g.clearRect(e.cx, e.cy, CELL, CELL);
    const s = CELL / n;
    painter((x, y, rgb, a = 1) => {
      if (x < 0 || y < 0 || x >= n || y >= n || a <= 0) return;
      g.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.min(1, a)})`;
      g.fillRect(e.cx + Math.floor(x) * s, e.cy + Math.floor(y) * s, s, s);
    });
  }

  /** Replace / add a sprite from a resource-pack image (first square frame of animated strips). */
  addImage(name, img) {
    const e = this._cell(name);
    const g = this.ctx;
    const w = img.width, h = Math.min(img.height, img.width);
    g.clearRect(e.cx, e.cy, CELL, CELL);
    g.drawImage(img, 0, 0, w, h, e.cx, e.cy, CELL, CELL);
    this.texture.needsUpdate = true;
  }

  has(name) { return this.map.has(name); }
  uv(name) { return (this.map.get(name) || this.map.get('generic_0')).uv; }
}

// ---------------------------------------------------------------- drawings
const WHITE = [255, 255, 255];
const GREY = [205, 205, 205];

function pattern(atlas, name, rows, palette, alphaMul = 1) {
  const n = rows.length;
  atlas.add(name, n, (set) => {
    rows.forEach((row, y) => [...row].forEach((ch, x) => {
      const p = palette[ch];
      if (p) set(x, y, p[0], (p[1] ?? 1) * alphaMul);
    }));
  });
}

function disc(set, n, r, inner = WHITE, edge = GREY, cx = (n - 1) / 2, cy = (n - 1) / 2) {
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.hypot(x - cx, y - cy);
    if (d <= r - 0.7) set(x, y, inner);
    else if (d <= r + 0.15) set(x, y, edge);
  }
}

function buildDefaultSprites(A) {
  // generic_0 (largest) .. generic_7 (smallest)
  const gr = [3.8, 3.4, 2.9, 2.45, 2.0, 1.55, 1.1, 0.72];
  gr.forEach((r, i) => A.add(`generic_${i}`, 8, (set) => disc(set, 8, r)));

  // glitter (end rod), spark (firework)
  for (let i = 0; i < 8; i++) {
    const arm = Math.max(0, Math.round(3.2 - i * 0.45));
    A.add(`glitter_${i}`, 8, (set) => {
      for (let k = 1; k <= arm; k++) {
        const a = 1 - k / (arm + 1.5);
        set(3 - k, 3, WHITE, a); set(4 + k, 4, WHITE, a); set(3, 3 - k, WHITE, a); set(4, 4 + k, WHITE, a);
        set(3 - k, 4, GREY, a * 0.6); set(4 + k, 3, GREY, a * 0.6); set(4, 3 - k, GREY, a * 0.6); set(3, 4 + k, GREY, a * 0.6);
      }
      set(3, 3, WHITE); set(4, 3, WHITE); set(3, 4, WHITE); set(4, 4, WHITE);
      if (i < 3) { set(2, 2, GREY, 0.5); set(5, 5, GREY, 0.5); set(2, 5, GREY, 0.5); set(5, 2, GREY, 0.5); }
    });
    const d = Math.max(0, Math.round(3 - i * 0.42));
    A.add(`spark_${i}`, 8, (set) => {
      for (let k = 1; k <= d; k++) {
        const a = 1 - k / (d + 1.2);
        set(3 - k, 3 - k, WHITE, a); set(4 + k, 4 + k, WHITE, a); set(3 - k, 4 + k, WHITE, a); set(4 + k, 3 - k, WHITE, a);
      }
      set(3, 3, WHITE); set(4, 4, WHITE); set(3, 4, WHITE); set(4, 3, WHITE);
      if (i < 4) { set(3, 1, GREY, 0.6); set(4, 6, GREY, 0.6); set(1, 4, GREY, 0.6); set(6, 3, GREY, 0.6); }
    });
  }

  // flames
  const flameRows = [
    '...r....',
    '...ro...',
    '..roor..',
    '..royor.',
    '.royyor.',
    '.roywyor',
    '.roywyor',
    '..rooor.',
  ];
  pattern(A, 'flame', flameRows, { r: [hex('#d6461b')], o: [hex('#ff8a1c')], y: [hex('#ffcf3a')], w: [hex('#fff4c2')] });
  pattern(A, 'soul_fire_flame', flameRows, { r: [hex('#14707f')], o: [hex('#1fb6cc')], y: [hex('#77ecfb')], w: [hex('#e2ffff')] });
  pattern(A, 'copper_fire_flame', flameRows, { r: [hex('#2f8a4e')], o: [hex('#4ccf78')], y: [hex('#a6f5b8')], w: [hex('#eaffef')] });
  pattern(A, 'lava', ['........', '..oo....', '.oyyo...', '.oyyo...', '..oo....', '........', '........', '........'], { o: [hex('#e0541b')], y: [hex('#ffb62b')] });

  // soul wisps (fade over 11 frames)
  const soulRows = ['..cccc..', '.cCCCCc.', '.C.CC.C.', '.CCCCCC.', '.CC..CC.', '..CCCC..', '..c..c..', '...cc...'];
  for (let i = 0; i < 11; i++) {
    pattern(A, `soul_${i}`, soulRows, { c: [hex('#3ab7c9'), 0.75], C: [hex('#a8f6ff')] }, 1 - i / 13);
    pattern(A, `sculk_soul_${i}`, soulRows, { c: [hex('#0d6f78'), 0.75], C: [hex('#36e0d5')] }, 1 - i / 13);
  }

  // spell / effect swirls
  for (let i = 0; i < 8; i++) {
    const scale = 1 - i / 10;
    const draw = (rot) => (set) => {
      set(3, 3, WHITE); set(4, 4, WHITE); set(3, 4, WHITE); set(4, 3, WHITE);
      for (let arm = 0; arm < 4; arm++) for (let t = 1; t <= 3; t++) {
        const ang = arm * Math.PI / 2 + rot + t * 0.55;
        const rr = t * 1.15 * scale;
        set(Math.round(3.5 + Math.cos(ang) * rr), Math.round(3.5 + Math.sin(ang) * rr), t === 3 ? GREY : WHITE, 1 - t * 0.18);
      }
    };
    A.add(`effect_${i}`, 8, draw(i * 0.35));
    A.add(`spell_${i}`, 8, draw(-i * 0.35 + 0.4));
  }

  pattern(A, 'glint', ['...g....', '...g....', '..gwg...', 'ggwWwgg.', '..gwg...', '...g....', '...g....', '........'], { g: [hex('#3fbf3f')], w: [hex('#98ef7f')], W: [hex('#e6ffd8')] });
  pattern(A, 'angry', ['........', '..dd.dd.', '.dLLdLLd', 'dLLLLLLd', 'dLLLLLLd', '.dddddd.', '..r..r..', '.r..r...'], { d: [hex('#2e2e2e')], L: [hex('#565656')], r: [hex('#c53a3a')] });
  pattern(A, 'heart', ['.rr..rr.', 'rwRrrRRr', 'rRRRRRRr', 'rRRRRRRr', '.rRRRRr.', '..rRRr..', '...rr...', '........'], { r: [hex('#a3131a')], R: [hex('#f03535')], w: [hex('#ffd0d0')] });
  pattern(A, 'damage', ['........', '.dd.dd..', 'dDDdDDd.', 'dDDDDDd.', '.dDDDd..', '..dDd...', '...d....', '........'], { d: [hex('#3b0a0a')], D: [hex('#6e1414')] });
  pattern(A, 'note', ['....WW..', '....W.W.', '....W..W', '....W...', '..WWW...', '.WWWW...', '.WWW....', '........'], { W: [WHITE] });
  pattern(A, 'critical_hit', ['...W....', '.W.W.W..', '..WWW...', 'WWWWWWW.', '..WWW...', '.W.W.W..', '...W....', '........'], { W: [WHITE] });
  pattern(A, 'enchanted_hit', ['...W....', '.g.W.g..', '..WWW...', 'WWWWWWW.', '..WWW...', '.g.W.g..', '...W....', '........'], { W: [WHITE], g: [GREY] });
  pattern(A, 'bubble', ['..bbbb..', '.b....b.', 'b.w....b', 'b.w....b', 'b......b', 'b......b', '.b....b.', '..bbbb..'], { b: [hex('#cfeeff')], w: [WHITE] });
  for (let i = 0; i < 5; i++) A.add(`bubble_pop_${i}`, 8, (set) => {
    const r = 2 + i * 0.5;
    for (let a = 0; a < 12; a++) { if ((a + i) % 3 === 0) continue; set(Math.round(3.5 + Math.cos(a / 12 * 6.283) * r), Math.round(3.5 + Math.sin(a / 12 * 6.283) * r), hex('#cfeeff'), 1 - i / 6); }
  });
  pattern(A, 'drip_hang', ['........', '........', '...WW...', '...WW...', '....W...', '........', '........', '........'], { W: [WHITE] });
  pattern(A, 'drip_fall', ['........', '........', '........', '...W....', '..WWW...', '..WWW...', '...W....', '........'], { W: [WHITE] });
  pattern(A, 'drip_land', ['........', '........', '........', '........', '........', '........', '.WWWWW..', '........'], { W: [WHITE] });
  for (let i = 0; i < 4; i++) pattern(A, `splash_${i}`, ['........', '...W....', '.W...W..', '...W....', '.W.W.W..', '........', '........', '........'].map((r, y) => (y < 4 - i ? r : '........')), { W: [WHITE] });
  pattern(A, 'leaf', ['........', '.....gg.', '....gWg.', '...gWWg.', '..gWWg..', '.gWWg...', '.gg.....', 'g.......'], { g: [GREY], W: [WHITE] });
  pattern(A, 'snowflake', ['...W....', '.W.W.W..', '..WWW...', 'WWWWWWW.', '..WWW...', '.W.W.W..', '...W....', '........'], { W: [hex('#f4fbff')] });
  pattern(A, 'vibration', ['........', '...t....', '..tTt...', '.tTWTt..', '..tTt...', '...t....', '........', '........'], { t: [hex('#167d72')], T: [hex('#2ad4c0')], W: [hex('#c9fff7')] });
  pattern(A, 'nautilus', ['........', '..tttt..', '.t....t.', '.t.tt.t.', '.t.t..t.', '.t..tt..', '..t.....', '........'], { t: [hex('#56c9bd')] });
  pattern(A, 'item_cobweb', ['W.....W.', '.W.W.W..', '..WWW...', 'WWW.WWW.', '..WWW...', '.W.W.W..', 'W..W..W.', '........'], { W: [hex('#e8e8e8')] });

  // cherry petals
  for (let i = 0; i < 12; i++) A.add(`cherry_${i}`, 8, (set) => {
    const a = i * Math.PI / 6;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const dx = x - 3.5, dy = y - 3.5;
      const u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a);
      const e = (u * u) / 6.5 + (v * v) / 2.2;
      if (e <= 1) set(x, y, e < 0.45 ? hex('#ffd6e8') : hex('#f29bc1'));
    }
  });

  // enchanting glyphs (original rune shapes)
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (let k = 0; k < 26; k++) {
    const r = rng(1000 + k);
    const grid = [];
    for (let y = 0; y < 6; y++) { grid.push([]); for (let x = 0; x < 3; x++) grid[y].push(r() < 0.48); }
    A.add(`sga_${letters[k]}`, 8, (set) => {
      for (let y = 0; y < 6; y++) for (let x = 0; x < 3; x++) if (grid[y][x]) { set(1 + x, 1 + y, WHITE); set(5 - x, 1 + y, WHITE); }
      set(3, 1, WHITE);
    });
  }

  // explosion puffs / campfire smoke
  for (let i = 0; i < 16; i++) {
    const r = rng(77 + i * 13);
    A.add(`explosion_${i}`, 16, (set) => {
      const R = 3.5 + i * 0.28;
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const d = Math.hypot(x - 7.5, y - 7.5) + (r() - 0.5) * 2.2;
        if (d > R) continue;
        const hole = i > 7 && r() < (i - 7) / 10;
        if (hole) continue;
        const t = d / R;
        const c = Math.round(255 - t * 70 - i * 4);
        set(x, y, [c, c, c], 1 - i / 20);
      }
    });
  }
  for (let i = 0; i < 12; i++) {
    const r = rng(500 + i);
    A.add(`big_smoke_${i}`, 16, (set) => {
      const R = 5 + i * 0.25;
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const d = Math.hypot(x - 7.5, y - 7.5) + (r() - 0.5) * 2.5;
        if (d <= R) { const c = 200 + Math.round(r() * 40); set(x, y, [c, c, c], 0.9); }
      }
    });
  }

  // sonic boom rings, sweep arcs, shriek, gust
  for (let i = 0; i < 16; i++) A.add(`sonic_boom_${i}`, 16, (set) => {
    const R = 2 + i * 0.36;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const d = Math.abs(Math.hypot(x - 7.5, y - 7.5) - R);
      if (d < 0.9) set(x, y, d < 0.45 ? hex('#d9ffff') : hex('#3fd9e6'), 1 - i / 18);
    }
  });
  for (let i = 0; i < 8; i++) A.add(`sweep_${i}`, 16, (set) => {
    const th = 3.2 - i * 0.32;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const dx = x - 7.5, dy = y - 11;
      const d = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      if (ang > -Math.PI * 0.92 && ang < -Math.PI * 0.08 && d > 7.5 - th && d < 7.5) set(x, y, d > 7.5 - th * 0.45 ? WHITE : GREY, 1 - i / 12);
    }
  });
  A.add('shriek', 16, (set) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const d = Math.abs(Math.hypot(x - 7.5, y - 7.5) - 6);
      if (d < 0.8) set(x, y, hex('#36e0c8'));
    }
  });
  for (let i = 0; i < 12; i++) A.add(`gust_${i}`, 16, (set) => {
    for (let k = 0; k < 3; k++) {
      const R = 2.5 + k * 2 + i * 0.25;
      for (let a = 0; a < 40; a++) {
        const ang = a / 40 * Math.PI * 1.4 + k * 1.7 + i * 0.3;
        set(Math.round(7.5 + Math.cos(ang) * R), Math.round(7.5 + Math.sin(ang) * R), WHITE, (1 - i / 14) * (0.9 - k * 0.2));
      }
    }
  });
  for (let i = 0; i < 7; i++) A.add(`sculk_charge_${i}`, 8, (set) => {
    const s = 1 - i / 9;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const dx = (x - 3.5) / s, dy = (y - 3.5) / s;
      const petal = Math.min(Math.hypot(dx - 1.6, dy), Math.hypot(dx + 1.6, dy), Math.hypot(dx, dy - 1.6), Math.hypot(dx, dy + 1.6));
      if (petal < 1.3) set(x, y, hex('#2ad4c0'));
      else if (Math.hypot(dx, dy) < 1) set(x, y, hex('#0b5a55'));
    }
  });
  for (let i = 0; i < 4; i++) A.add(`sculk_charge_pop_${i}`, 8, (set) => {
    const r = 1.5 + i;
    for (let a = 0; a < 8; a++) set(Math.round(3.5 + Math.cos(a * 0.785) * r), Math.round(3.5 + Math.sin(a * 0.785) * r), hex('#2ad4c0'), 1 - i / 5);
  });

  // soft glows
  A.add('flash', 16, (set) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const t = 1 - Math.hypot(x - 7.5, y - 7.5) / 8;
      if (t > 0) set(x, y, WHITE, Math.pow(t, 1.4));
    }
  });
  A.add('glow', 8, (set) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const t = 1 - Math.hypot(x - 3.5, y - 3.5) / 3.9;
      if (t > 0) set(x, y, WHITE, Math.min(1, t * 1.6));
    }
  });
  A.add('firefly', 8, (set) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const t = 1 - Math.hypot(x - 3.5, y - 3.5) / 3.2;
      if (t > 0) set(x, y, t > 0.6 ? hex('#fbffb8') : hex('#c6ef4a'), Math.min(1, t * 1.8));
    }
  });
  const nr = rng(9);
  A.add('noise', 8, (set) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const c = 160 + Math.floor(nr() * 95); set(x, y, [c, c, c]); }
  });
  A.add('barrier', 16, (set) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const d = Math.abs(Math.hypot(x - 7.5, y - 7.5) - 6.2);
      if (d < 0.9 || (Math.abs(x - y) < 1 && Math.hypot(x - 7.5, y - 7.5) < 6.2)) set(x, y, hex('#e4302b'));
    }
  });
}
