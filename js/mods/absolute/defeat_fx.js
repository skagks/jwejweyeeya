// Port of com.absolute.client.DefeatFx (+ com.absolute.time.DefeatState): the defeat screen shown
// on every challenger's HUD when the fight is LOST (all death counts spent; AbsoluteEntity.failFight
// sends DefeatPayload). Not a cutscene: the world darkens and goes cold; her clock appears in the
// middle of the screen with its hands stopped, cracks across and sheds its glass; "DEFEAT" settles
// under it letter by letter with a line saying what happened; then it all fades away (7 s).
//
// It is GUI drawing (GuiGraphics, screen space), so it is drawn through CanvasGuiGraphics below: a
// small GuiGraphics stand-in on a 2D canvas laid over the viewport.
//
//   DefeatFx.init(env);                                   // time source (env.nanoTime), sounds, shake
//   const g = new CanvasGuiGraphics(CanvasGuiGraphics.createOverlay(glCanvas), { resolveUrl: (id) => url });
//   each client tick (20/s):  DefeatFx.tick();
//   each frame:               g.begin(); DefeatFx.render(g);
//   to show it:               DefeatState.onPayload();   (DefeatState.clear() when the world is reset)
import { Mth, PoseStack } from '../mc.js';

// ---------------------------------------------------------------- DefeatState (com.absolute.time.DefeatState)
/** When this client was told the fight was lost (the defeat screen and the music read it). */
export class DefeatState {
  static at = -1;
  static env = null;

  /** Util.getMillis(): the viewer's simulated clock when there is one. */
  static millis() {
    const env = DefeatState.env;
    if (env && typeof env.nanoTime === 'function') return env.nanoTime() / 1.0e6;
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  /** DefeatPayload received. (The Java one also clears DeathCountState, which is not part of this port.) */
  static onPayload() {
    DefeatState.at = DefeatState.millis();
  }

  /** Milliseconds since the defeat, or -1 if there has been none. */
  static since() {
    if (DefeatState.at < 0) return -1;
    const now = DefeatState.millis();
    if (now < DefeatState.at) { // the simulated clock was reset (new world): that defeat is gone
      DefeatState.at = -1;
      return -1;
    }
    return Math.floor(now - DefeatState.at);
  }

  /** Lost within the last `ms` milliseconds? */
  static recent(ms) {
    const s = DefeatState.since();
    return s >= 0 && s < ms;
  }

  static clear() {
    DefeatState.at = -1;
  }
}

// ---------------------------------------------------------------- text components (Component / Style)
export class Style {
  constructor(font = null) { this.font = font; }
  withFont(id) { return new Style(id); }
  static EMPTY = new Style(null);
}

export class Component {
  constructor(text, key = null, style = Style.EMPTY) { this.text = text; this.key = key; this.style = style; }
  static literal(s) { return new Component(String(s)); }
  static translatable(key) { return new Component(null, key); }
  withStyle(style) { return new Component(this.text, this.key, style); }
}

// ---------------------------------------------------------------- DefeatFx
const LENGTH = 7000;
const CLOCK = 'absolute:textures/gui/absolute_clock.png';
const TITLE_FONT = 'absolute:title';

export class DefeatFx {
  static LENGTH = LENGTH;
  static CLOCK = CLOCK;
  static TITLE_FONT = TITLE_FONT;
  static soundsPlayed = 0;
  static env = null;

  /** Wire the viewer environment (the Java code reaches these through Minecraft.getInstance()). */
  static init(env) {
    DefeatFx.env = env;
    DefeatState.env = env;
  }

  /** Client tick: the bell and the crack, in step with the picture. */
  static tick() {
    const s = DefeatState.since();
    if (s < 0 || s > LENGTH) {
      DefeatFx.soundsPlayed = 0;
      return;
    }
    if (DefeatFx.soundsPlayed === 0) {
      DefeatFx.soundsPlayed = 1;
      playUi('absolute:doom_bell', 0.6, 0.55);
    }
    if (DefeatFx.soundsPlayed === 1 && s >= 950) {
      DefeatFx.soundsPlayed = 2;
      playUi('absolute:time_break', 0.75, 0.5);
      playUi('absolute:shatter', 0.7, 0.4);
      const env = DefeatFx.env;
      if (env && env.shake) env.shake(0.25); // ClientShake.add(0.25F)
    }
  }

  /** Drawn over the HUD (RenderGuiEvent.Post). `g` is a CanvasGuiGraphics (or anything with its methods). */
  static render(g) {
    const s = DefeatState.since();
    if (s < 0 || s >= LENGTH) return;
    const mc = { font: g.font, getWindow: () => g.window };
    g.flush();
    const w = g.guiWidth(), h = g.guiHeight();
    const cx = w / 2, cy = h * 0.42;
    const out = 1 - Mth.clamp((s - 5800) / 1200, 0, 1); // everything fades in the last 1.2 s
    let m = g.pose().last().pose();

    // the world darkens and goes cold, darker still at the edges
    const dark = smooth(Mth.clamp(s / 900, 0, 1)) * out;
    // (RenderSystem: blend on, cull and depth test off, position-colour shader — the canvas needs none of it)
    fill(g, m, 0, 0, w, h, 0x0C0A16, 0.62 * dark);
    const diag = Math.sqrt(cx * cx + h * h);
    ring(g, m, cx, cy, diag * 0.45, diag * 1.1, 0x000000, 0, 0x000000, 0.5 * dark);

    // her clock, stopped
    const clockIn = smooth(Mth.clamp((s - 250) / 600, 0, 1)) * out;
    const size = Math.min(h * 0.34, w * 0.3);
    if (clockIn > 0.01) {
      const ps = g.pose();
      ps.pushPose();
      ps.translate(cx, cy, 0);
      const pop = 0.92 + 0.08 * clockIn;
      const k = size / 128 * pop;
      ps.scale(k, k, 1);
      g.setColor(0.62, 0.6, 0.72, clockIn * 0.95);
      g.blit(CLOCK, -64, -64, 0, 0, 128, 128, 256, 256);
      g.setColor(1, 1, 1, 1);
      ps.popPose();
      g.flush();
    }

    // it cracks across (just under a second in), then sheds its glass
    m = g.pose().last().pose();
    const crack = Mth.clamp((s - 950) / 260, 0, 1);
    if (crack > 0) {
      const flash = 1 - Mth.clamp((s - 950) / 350, 0, 1);
      if (flash > 0) fill(g, m, 0, 0, w, h, 0xE8E4F4, 0.22 * flash * flash);
      const r = size * 0.5;
      for (let i = 0; i < 9; i++) {
        const a0 = i * 40 + hash(i * 7 + 1) * 24;
        let px = cx, py = cy;
        const len = r * (0.55 + 0.45 * hash(i * 13 + 5)) * crack;
        const steps = 4;
        for (let k = 1; k <= steps; k++) {
          const ang = (a0 + (hash(i * 31 + k) - 0.5) * 34) * Mth.DEG_TO_RAD;
          const qx = cx + Math.sin(ang) * len * k / steps, qy = cy - Math.cos(ang) * len * k / steps;
          line(g, m, px, py, qx, qy, Math.max(0.6, 1.4 - k * 0.2), 0xF2EEFF, 0.85 * out);
          px = qx;
          py = qy;
        }
      }
      // glass falling away
      const t = Mth.clamp((s - 1050) / 2600, 0, 1);
      if (t > 0 && t < 1) {
        for (let i = 0; i < 26; i++) {
          const ang = hash(i * 17 + 3) * Mth.TWO_PI;
          const rr = r * (0.2 + 0.75 * hash(i * 29 + 9));
          const sx = cx + Math.sin(ang) * rr + (hash(i * 3 + 2) - 0.5) * 30 * t;
          const sy = cy - Math.cos(ang) * rr + t * t * h * 0.55;
          const sz = 1.2 + hash(i * 5 + 7) * 2.2;
          fill(g, m, sx - sz, sy - sz, sx + sz, sy + sz, i % 3 === 0 ? 0xFFFFFF : 0xB8A8E8, 0.8 * (1 - t) * out);
        }
      }
    }

    // DEFEAT, letter by letter, and what happened
    const titleIn = Mth.clamp((s - 1400) / 900, 0, 1);
    if (titleIn > 0) {
      const font = Style.EMPTY.withFont(TITLE_FONT);
      const word = 'DEFEAT';
      const gs = mc.getWindow().getGuiScale();
      const spt = Math.max(1, Math.round(mc.getWindow().getHeight() * 0.07 / 12.0));
      const ts = spt / gs; // whole screen pixels per font pixel: stays crisp
      const tw = mc.font.width(Component.literal(word).withStyle(font));
      const ty = cy + size * 0.5 + 10;
      const ps = g.pose();
      let x = 0;
      for (let i = 0; i < word.length; i++) {
        const ch = word.charAt(i);
        const cw = mc.font.width(Component.literal(ch).withStyle(font));
        const li = smooth(Mth.clamp((titleIn - i * 0.09) / 0.4, 0, 1)) * out;
        if (li > 0.02) {
          ps.pushPose();
          ps.translate(cx - tw * ts / 2 + x * ts, ty - (1 - li) * 6, 0);
          ps.scale(ts, ts, 1);
          g.drawString(mc.font, Component.literal(ch).withStyle(font), 0, 0, (Math.trunc(li * 255) << 24) | 0xB8B0CC, false);
          ps.popPose();
        }
        x += cw;
      }
      const lineIn = smooth(Mth.clamp((s - 2300) / 700, 0, 1)) * out;
      if (lineIn > 0.02) {
        const a = Math.trunc(lineIn * 230) << 24;
        const l1 = Component.translatable('defeat.absolute.line1');
        const l2 = Component.translatable('defeat.absolute.line2');
        const ly = ty + 12 * ts + 10;
        g.drawString(mc.font, l1, Math.round(cx - mc.font.width(l1) / 2), Math.round(ly), a | 0xE4DEF2, false);
        g.drawString(mc.font, l2, Math.round(cx - mc.font.width(l2) / 2), Math.round(ly + 13), (Math.trunc(lineIn * 170) << 24) | 0xA89EC0, false);
      }
    }
    g.flush();
  }
}

function playUi(id, pitch, volume) {
  // SimpleSoundInstance.forUI(sound, pitch, volume): not positional (MASTER, no attenuation)
  const env = DefeatFx.env;
  if (!env) return;
  if (typeof env.playUiSound === 'function') { env.playUiSound(id, volume, pitch); return; }
  if (typeof env.playSound !== 'function') return;
  const c = env.camera && env.camera.getPosition ? env.camera.getPosition() : null;
  env.playSound(id, c ? c.x : 0, c ? c.y : 0, c ? c.z : 0, volume, pitch);
}

function smooth(x) {
  return x * x * (3 - 2 * x);
}

function hash(i) {
  let h = Math.imul(i, 0x27D4EB2D);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2C1B3C6D);
  h ^= h >>> 12;
  return (h & 0xFFFFFF) / 0x1000000;
}

/** One POSITION_COLOR vertex: x, y, r, g, b, a (Java v()). */
function v(out, x, y, rgb, a) {
  out.push(x, y, ((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, Mth.clamp(a, 0, 1));
}

function fill(g, m, x0, y0, x1, y1, col, a) {
  if (a <= 0.003) return;
  const q = [];
  v(q, x0, y0, col, a);
  v(q, x0, y1, col, a);
  v(q, x1, y1, col, a);
  v(q, x1, y0, col, a);
  g.drawQuads(m, q);
}

function ring(g, m, cx, cy, r0, r1, c0, a0, c1, a1) {
  if (a0 <= 0.003 && a1 <= 0.003) return;
  const q = [];
  const n = 48;
  for (let i = 0; i < n; i++) {
    const t0 = Mth.TWO_PI * i / n, t1 = Mth.TWO_PI * (i + 1) / n;
    v(q, cx + Math.sin(t0) * r0, cy + Math.cos(t0) * r0, c0, a0);
    v(q, cx + Math.sin(t0) * r1, cy + Math.cos(t0) * r1, c1, a1);
    v(q, cx + Math.sin(t1) * r1, cy + Math.cos(t1) * r1, c1, a1);
    v(q, cx + Math.sin(t1) * r0, cy + Math.cos(t1) * r0, c0, a0);
  }
  // one draw call of 48 quads; the hint lets a 2D canvas draw it as one annulus (no anti-aliasing seams between quads)
  g.drawQuads(m, q, { annulus: [cx, cy, r0, r1, n] });
}

function line(g, m, x0, y0, x1, y1, width, col, a) {
  if (a <= 0.003) return;
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1.0e-3) return;
  const nx = -dy / len * width / 2, ny = dx / len * width / 2;
  const q = [];
  v(q, x0 + nx, y0 + ny, col, a);
  v(q, x0 - nx, y0 - ny, col, a);
  v(q, x1 - nx, y1 - ny, col, a * 0.7);
  v(q, x1 + nx, y1 + ny, col, a * 0.7);
  g.drawQuads(m, q);
}

// ---------------------------------------------------------------- CanvasGuiGraphics
/** assets/absolute/font/title*.json bitmap providers (all share one layout: 16x5 cells, ascent 10, height 12; space = 5). */
const BITMAP_FONTS = {
  'absolute:title': 'absolute:textures/font/title.png',
  'absolute:title_past': 'absolute:textures/font/title_past.png',
  'absolute:title_future': 'absolute:textures/font/title_future.png',
};
const BITMAP_ROWS = ['ABCDEFGHIJKLMNOP', 'QRSTUVWXYZ012345', "6789.,-'!?:", 'abcdefghijklmnop', 'qrstuvwxyz'];
const BITMAP_ASCENT = 10;
const BITMAP_HEIGHT = 12;
/** Glyph widths of title.png as BitmapProvider measures them (used until/unless the image can be read). */
const TITLE_WIDTHS = {
  A: 11, B: 10, C: 11, D: 10, E: 10, F: 10, G: 11, H: 12, I: 7, J: 9, K: 11, L: 10, M: 12, N: 11, O: 11, P: 10,
  Q: 11, R: 11, S: 10, T: 11, U: 11, V: 11, W: 13, X: 11, Y: 11, Z: 10, 0: 10, 1: 10, 2: 10, 3: 10, 4: 10, 5: 10,
  6: 10, 7: 10, 8: 10, 9: 10, '.': 5, ',': 5, '-': 7, "'": 5, '!': 5, '?': 9, ':': 5,
};
for (const c of 'abcdefghijklmnopqrstuvwxyz') TITLE_WIDTHS[c] = TITLE_WIDTHS[c.toUpperCase()];

/** en_us / ko_kr strings DefeatFx uses (assets/absolute/lang). */
const LANG = {
  en_us: {
    'defeat.absolute.line1': 'All your time has run out',
    'defeat.absolute.line2': 'Absolute turned the hour back and was gone',
  },
  ko_kr: {
    'defeat.absolute.line1': '모든 시간이 다했다',
    'defeat.absolute.line2': '앱솔루트가 시간을 되돌리고 사라졌다',
  },
};

const css = (r, g, b, a) => `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;

/**
 * A GuiGraphics stand-in drawing on a 2D canvas, in GUI-scaled coordinates like the game (auto GUI scale from the
 * canvas' pixel size). Options: resolveUrl(id) -> image url for 'ns:path' texture ids; translate(key) -> string;
 * lang ('en_us' | 'ko_kr'); guiScale (fixed scale instead of auto); fontFamily (stand-in for the vanilla font).
 */
export class CanvasGuiGraphics {
  /** A transparent canvas laid over `glCanvas` (same box, no pointer events). */
  static createOverlay(glCanvas) {
    const c = document.createElement('canvas');
    c.className = 'mod-gui-overlay';
    Object.assign(c.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
    const parent = glCanvas.parentElement || document.body;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    parent.appendChild(c);
    return c;
  }

  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.opts = opts;
    this.images = new Map();
    this.shaderColor = [1, 1, 1, 1];
    this._pose = new PoseStack();
    this.gs = 1; this.gw = 1; this.gh = 1; this.winW = 1; this.winH = 1;
    this.dirty = true;
    const lang = opts.lang || (typeof navigator !== 'undefined' && /^ko/i.test(navigator.language || '') ? 'ko_kr' : 'en_us');
    this.lang = LANG[lang] || LANG.en_us;
    this.fontFamily = opts.fontFamily || '"Minecraft", "Minecraftia", "Galmuri11", "DungGeunMo", monospace';
    const self = this;
    this.font = {
      lineHeight: 9,
      width: (c) => self.textWidth(c),
    };
    this.window = {
      getGuiScale: () => self.gs,
      getWidth: () => self.winW,
      getHeight: () => self.winH,
      getGuiScaledWidth: () => self.gw,
      getGuiScaledHeight: () => self.gh,
    };
  }

  /** Start a frame: match the canvas to its box, clear it, work out the GUI scale, reset the pose. */
  begin() {
    const c = this.canvas;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const w = Math.max(1, Math.round((c.clientWidth || c.width) * dpr));
    const h = Math.max(1, Math.round((c.clientHeight || c.height) * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; this.dirty = true; }
    if (this.dirty) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, w, h);
      this.dirty = false;
    }
    this.winW = w; this.winH = h;
    // Window.calculateScale(0 /* auto */, false)
    let i = 1;
    const fixed = this.opts.guiScale || 0;
    while (i !== fixed && i < w && i < h && Math.trunc(w / (i + 1)) >= 320 && Math.trunc(h / (i + 1)) >= 240) i++;
    this.gs = i;
    this.gw = Math.ceil(w / i);
    this.gh = Math.ceil(h / i);
    this._pose = new PoseStack();
    this.shaderColor = [1, 1, 1, 1];
  }

  guiWidth() { return this.gw; }
  guiHeight() { return this.gh; }
  pose() { return this._pose; }
  flush() {}
  /** GuiGraphics.setColor -> RenderSystem.setShaderColor (tints blits). */
  setColor(r, g, b, a) { this.shaderColor = [r, g, b, a]; }

  _apply(m) {
    const e = (m.m ? m.m : m).elements;
    const s = this.gs;
    this.ctx.setTransform(e[0] * s, e[1] * s, e[4] * s, e[5] * s, e[12] * s, e[13] * s);
    this.dirty = true;
  }

  /** POSITION_COLOR quads (Tesselator QUADS): verts = [x, y, r, g, b, a] x 4 per quad, in the frame of pose `m`. */
  drawQuads(m, verts, hint = null) {
    const ctx = this.ctx;
    this._apply(m);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (hint && hint.annulus && verts.length >= 24) {
      const [cx, cy, r0, r1, n] = hint.annulus;
      const g = ctx.createRadialGradient(cx, cy, Math.max(0, r0), cx, cy, Math.max(r0 + 1e-3, r1));
      g.addColorStop(0, css(verts[2], verts[3], verts[4], verts[5]));
      g.addColorStop(1, css(verts[8], verts[9], verts[10], verts[11]));
      ctx.beginPath();
      for (let i = 0; i <= n; i++) {
        const t = Mth.TWO_PI * i / n;
        const x = cx + Math.sin(t) * r1, y = cy + Math.cos(t) * r1;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (let i = n; i >= 0; i--) {
        const t = Mth.TWO_PI * i / n;
        const x = cx + Math.sin(t) * r0, y = cy + Math.cos(t) * r0;
        if (i === n) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.fillStyle = g;
      ctx.fill('evenodd');
      return;
    }
    for (let q = 0; q + 24 <= verts.length; q += 24) {
      const P = (k) => [verts[q + k * 6], verts[q + k * 6 + 1]];
      const C = (k) => [verts[q + k * 6 + 2], verts[q + k * 6 + 3], verts[q + k * 6 + 4], verts[q + k * 6 + 5]];
      const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
      const p = [P(0), P(1), P(2), P(3)];
      const c = [C(0), C(1), C(2), C(3)];
      ctx.beginPath();
      ctx.moveTo(p[0][0], p[0][1]);
      ctx.lineTo(p[1][0], p[1][1]);
      ctx.lineTo(p[2][0], p[2][1]);
      ctx.lineTo(p[3][0], p[3][1]);
      ctx.closePath();
      const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      let style;
      if (same(c[0], c[1]) && same(c[1], c[2]) && same(c[2], c[3])) {
        style = css(...c[0]);
      } else {
        // colour constant along two opposite (parallel) edges: exactly a linear gradient across them
        let A, B, ca, cb;
        if (same(c[0], c[1]) && same(c[2], c[3])) { A = mid(p[0], p[1]); B = mid(p[2], p[3]); ca = c[0]; cb = c[2]; }
        else if (same(c[0], c[3]) && same(c[1], c[2])) { A = mid(p[0], p[3]); B = mid(p[1], p[2]); ca = c[0]; cb = c[1]; }
        else { A = mid(p[0], p[1]); B = mid(p[2], p[3]); ca = avg(c[0], c[1]); cb = avg(c[2], c[3]); }
        style = ctx.createLinearGradient(A[0], A[1], B[0], B[1]);
        style.addColorStop(0, css(...ca));
        style.addColorStop(1, css(...cb));
      }
      ctx.fillStyle = style;
      ctx.fill();
    }
  }

  // ---- textures
  _image(id) {
    let rec = this.images.get(id);
    if (rec) return rec;
    rec = { img: null, loaded: false, tinted: new Map(), widths: null };
    this.images.set(id, rec);
    const url = this.opts.resolveUrl ? this.opts.resolveUrl(id) : null;
    if (url && typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => { rec.img = img; rec.loaded = true; };
      img.src = url;
    }
    return rec;
  }

  _tinted(rec, r, g, b) {
    const key = `${r.toFixed(3)},${g.toFixed(3)},${b.toFixed(3)}`;
    let c = rec.tinted.get(key);
    if (c) return c;
    const img = rec.img;
    c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    if (r !== 1 || g !== 1 || b !== 1) {
      x.globalCompositeOperation = 'multiply';
      x.fillStyle = css(r, g, b, 1);
      x.fillRect(0, 0, c.width, c.height);
      x.globalCompositeOperation = 'destination-in';
      x.drawImage(img, 0, 0);
    }
    rec.tinted.set(key, c);
    return c;
  }

  /** GuiGraphics.blit(texture, x, y, u, v, width, height, textureWidth, textureHeight), tinted by setColor. */
  blit(id, x, y, u, v, w, h, texW, texH) {
    const rec = this._image(id);
    if (!rec.loaded) return;
    const [r, g, b, a] = this.shaderColor;
    if (a <= 0) return;
    const src = this._tinted(rec, r, g, b);
    const iw = rec.img.width, ih = rec.img.height;
    const ctx = this.ctx;
    this._apply(this._pose.last().pose());
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = Mth.clamp(a, 0, 1);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, u / texW * iw, v / texH * ih, w / texW * iw, h / texH * ih, x, y, w, h);
    ctx.globalAlpha = 1;
  }

  // ---- text
  _string(c) {
    if (c.text != null) return c.text;
    const tr = this.opts.translate ? this.opts.translate(c.key) : null;
    return tr != null ? tr : (this.lang[c.key] ?? c.key);
  }

  _bitmapFont(fontId) {
    const tex = fontId && BITMAP_FONTS[fontId];
    if (!tex) return null;
    const rec = this._image(tex);
    if (rec.loaded && !rec.widths) rec.widths = measureGlyphs(rec.img);
    return rec;
  }

  _glyph(rec, ch) {
    for (let row = 0; row < BITMAP_ROWS.length; row++) {
      const col = BITMAP_ROWS[row].indexOf(ch);
      if (col >= 0) {
        const w = rec.widths && rec.widths[ch] != null ? rec.widths[ch] : (TITLE_WIDTHS[ch] ?? 8);
        return { row, col, advance: w + 1 }; // (int)(0.5 + width * scale) + 1 with scale 1
      }
    }
    return null;
  }

  _vanillaFont() { return `10px ${this.fontFamily}`; }

  /** Splits a string into runs: bitmap glyphs of the component's font (or its space), and stretches of vanilla text. */
  _runs(c) {
    const s = this._string(c);
    const rec = this._bitmapFont(c.style && c.style.font);
    const runs = [];
    let plain = '';
    for (const ch of s) {
      const gl = rec && ch !== ' ' ? this._glyph(rec, ch) : null;
      if (rec && (ch === ' ' || gl)) {
        if (plain) { runs.push({ text: plain }); plain = ''; }
        runs.push(ch === ' ' ? { space: 5 } : { glyph: gl });
      } else {
        plain += ch;
      }
    }
    if (plain) runs.push({ text: plain });
    return { rec, runs };
  }

  /** Font.width(component) */
  textWidth(c) {
    const { runs } = this._runs(c);
    const ctx = this.ctx;
    let w = 0;
    for (const r of runs) {
      if (r.space) w += r.space;
      else if (r.glyph) w += r.glyph.advance;
      else { ctx.font = this._vanillaFont(); w += ctx.measureText(r.text).width; }
    }
    return Math.ceil(w);
  }

  /** GuiGraphics.drawString(font, component, x, y, color, dropShadow). */
  drawString(_font, c, x, y, color, _shadow = false) {
    // Font.adjustColor: an alpha under 4 means "opaque"
    if ((color & 0xFC000000) === 0) color |= 0xFF000000;
    const a = ((color >>> 24) & 255) / 255;
    const r = ((color >> 16) & 255) / 255, g = ((color >> 8) & 255) / 255, b = (color & 255) / 255;
    const ctx = this.ctx;
    this._apply(this._pose.last().pose());
    ctx.globalCompositeOperation = 'source-over';
    const { rec, runs } = this._runs(c);
    let pen = x;
    for (const run of runs) {
      if (run.space) { pen += run.space; continue; }
      if (run.glyph) {
        const gl = run.glyph;
        if (rec.loaded) {
          // BakedGlyph: the whole cell, scaled to the provider's height, its top at y + 7 - ascent
          const img = rec.img;
          const cw = img.width / 16, chH = img.height / BITMAP_ROWS.length;
          const scale = BITMAP_HEIGHT / chH;
          const src = this._tinted(rec, r, g, b);
          ctx.globalAlpha = a;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(src, gl.col * cw, gl.row * chH, cw, chH, pen, y + 7 - BITMAP_ASCENT, cw * scale, chH * scale);
          ctx.globalAlpha = 1;
        }
        pen += gl.advance;
        continue;
      }
      // the vanilla font is not available here: a canvas font stands in for it (glyphs y .. y+8, baseline y+7)
      ctx.font = this._vanillaFont();
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = css(r, g, b, a);
      ctx.fillText(run.text, pen, y + 7);
      pen += ctx.measureText(run.text).width;
    }
    return Math.ceil(pen);
  }
}

function avg(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, (a[3] + b[3]) / 2]; }

/** BitmapProvider.getActualGlyphWidth for every glyph (rightmost non-transparent column + 1). */
function measureGlyphs(img) {
  try {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const data = x.getImageData(0, 0, c.width, c.height).data;
    const cw = Math.trunc(img.width / 16), ch = Math.trunc(img.height / BITMAP_ROWS.length);
    const out = {};
    BITMAP_ROWS.forEach((rowChars, row) => {
      for (let col = 0; col < rowChars.length; col++) {
        let w = 0;
        outer: for (let i = cw - 1; i >= 0; i--) {
          const px = col * cw + i;
          for (let j = 0; j < ch; j++) {
            if (data[((row * ch + j) * c.width + px) * 4 + 3] !== 0) { w = i + 1; break outer; }
          }
        }
        out[rowChars[col]] = w;
      }
    });
    return out;
  } catch (e) {
    return { ...TITLE_WIDTHS };
  }
}
