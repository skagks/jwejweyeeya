// Port of com.absolute.client.ChronoBlade: her blades, held in her right hand and built from plain
// quads (no texture), lit by their own glow — the sword (a minute hand), the greatsword (an hour
// hand) and the scythe (a second hand). The server says which one she holds; it is drawn out of
// light when taken up, gone in an instant when put away, and when one is swapped for the other the
// first bursts into light as the second is drawn.
//
// Use from the boss renderer (as AbsoluteRenderer does):
//   ChronoBlade.update(boss)                                      once per frame, before drawing her
//   ChronoBlade.render(boss, model, ps, buffers, alpha, auraRgb)   with `ps` posed exactly as for
//       model.renderToBuffer (after setupRotations, scale(-1,-1,1) and translate(0,-1.501,0)) and the
//       model already set up (setupAnim) for this frame.
//   The ChronoBlade.Layer (RenderLayer) form: ChronoBlade.renderLayer(ps, buf, light, boss, limbSwing,
//       limbAmount, partialTick, age, headYaw, headPitch, model) == render(boss, model, ps, buf, 1, 0xB89CFF).
//
// The burst particles/sounds are emitted from render() through boss.level() (addParticle / playLocalSound).
import { Mth, Axis, RenderUtil, OverlayTexture, transformPosition } from '../mc.js';

// AbsoluteEntity constants used here (same values as the Java class)
const BLADE_NONE = 0;
const BLADE_SWORD = 1;
const BLADE_GREAT = 2;
const BLADE_SCYTHE = 3;
const ANIM_REAP_BACK = 15;
const ANIM_REAP_CHARGE_BACK = 17;

const GOLD_HI = 0xFFF6C8, GOLD = 0xF2C65E, GOLD_MID = 0xD9A33E, GOLD_DK = 0x9A6A1E;
const GRIP = 0x1C1F4A, GEM = 0x5BB4FF, GEM_DK = 0x1E5FC0, SEAM = 0xF4EEFF;
const LEN = 1.75;
const GLEN = 2.3;
const NIGHT_HI = 0x5A66C8, NIGHT = 0x3A448E, NIGHT_MID = 0x2A3270, NIGHT_DK = 0x1A1F4E;
const MOON = 0xC9A6FF, MOON_DK = 0x6A4FC8;
const SLEN = 1.95;
const REAP_DK = 0x22183F, REAP = 0x3A2E6A, REAP_HI = 0x6E5CB8, EDGE = 0xDCD2FF;
const FULL_BRIGHT = 15728880;

/** The client-only blade fields AbsoluteEntity declares, with their Java initial values (in case the port lacks them). */
function ensureFields(e) {
  if (e.bladeAlpha === undefined) e.bladeAlpha = 0.0;
  if (e.bladeWield === undefined) e.bladeWield = false;
  if (e.bladeEvent === undefined) e.bladeEvent = 0;
  if (e.bladeGone === undefined) e.bladeGone = 0.0;
  if (e.bladeSeen === undefined) e.bladeSeen = -100;
  if (e.bladeKind === undefined) e.bladeKind = BLADE_SWORD;
  if (e.bladeOldKind === undefined) e.bladeOldKind = BLADE_SWORD;
}

function frameDelta(e) {
  const env = e.level() && e.level().env;
  return env && env.frameDelta ? env.frameDelta() : 0.05;
}

function randomOf(e) {
  if (typeof e.getRandom === 'function') return e.getRandom();
  if (e.random) return e.random;
  return e.level().random;
}

/** PlayerModel.translateToHand(HumanoidArm.RIGHT, ps) for the slim player model AbsoluteModel extends. */
function translateToRightHand(model, ps) {
  const arm = model.rightArm;
  if (model.slim !== false) {
    const f = 0.5; // 0.5F * (RIGHT ? 1 : -1)
    arm.x += f;
    arm.translateAndRotate(ps);
    arm.x -= f;
  } else {
    arm.translateAndRotate(ps);
  }
}

export class ChronoBlade {
  static BLADE_NONE = BLADE_NONE;
  static BLADE_SWORD = BLADE_SWORD;
  static BLADE_GREAT = BLADE_GREAT;
  static BLADE_SCYTHE = BLADE_SCYTHE;

  /** Is she holding a blade right now (the server decides which, cut by cut)? */
  static wielding(e) {
    const dying = typeof e.isDeadOrDying === 'function' ? e.isDeadOrDying() : false;
    return !dying && e.getBladeKind() !== BLADE_NONE;
  }

  static lengthOf(kind) {
    return kind === BLADE_GREAT ? GLEN : (kind === BLADE_SCYTHE ? SLEN : LEN);
  }

  /**
   * Draws the blade out of light when she takes it up; when she is done it is gone in an instant (a burst of light
   * where it was). Call once per frame before drawing. Returns the blade's alpha.
   */
  static update(e) {
    ensureFields(e);
    const w = ChronoBlade.wielding(e);
    const want = e.getBladeKind();
    const fresh = e.tickCount - e.bladeSeen <= 5; // not drawn for a while: catch up quietly, no burst
    e.bladeSeen = e.tickCount;
    if (!fresh) {
      e.bladeWield = w;
      e.bladeEvent = 0;
      e.bladeAlpha = w ? 1.0 : 0.0;
      if (w) e.bladeKind = want;
      return e.bladeAlpha;
    }
    if (w) {
      if (!e.bladeWield) {
        e.bladeWield = true;
        e.bladeKind = want;
        e.bladeEvent = 1;
      } else if (want !== e.bladeKind) {
        // swapped: the one in her hand bursts into light and the other is drawn out of it
        e.bladeOldKind = e.bladeKind;
        e.bladeKind = want;
        e.bladeEvent = 3;
        e.bladeGone = e.bladeAlpha;
        e.bladeAlpha = 0.0;
      }
      const k = 1.0 - Math.exp(-frameDelta(e) * 9.0);
      e.bladeAlpha += (1.0 - e.bladeAlpha) * k;
      if (1.0 - e.bladeAlpha < 0.004) e.bladeAlpha = 1.0;
    } else if (e.bladeWield) {
      e.bladeWield = false;
      e.bladeOldKind = e.bladeKind;
      e.bladeEvent = 2;
      e.bladeGone = e.bladeAlpha;
      e.bladeAlpha = 0.0;
    }
    return e.bladeAlpha;
  }

  /**
   * Light bursting along the blade: drawn out (1) or gone (2). `m` is the blade's frame, as drawn.
   * (The game's pose is camera-relative and adds the camera position back; the viewer's is world space already.)
   */
  static burst(e, m, event, full) {
    const level = e.level();
    if (!level) return;
    const r = randomOf(e);
    const drawn = event === 2 ? Mth.clamp(e.bladeGone * 1.25, 0.0, 1.0) : 1.0;
    const len = full * drawn;
    const n = event === 2 ? 26 : 16;
    let tip = null;
    for (let i = 0; i < n; i++) {
      const f = (i + r.nextFloat()) / n;
      const v = transformPosition(m, 0.0, 0.0, -0.14 - len * f);
      const x = v.x, y = v.y, z = v.z;
      if (i === n - 1) tip = v;
      const s = event === 2 ? 0.16 : 0.05;
      level.addParticle(i % 3 === 0 ? 'absolute:clock_spark' : 'absolute:star',
        x, y, z, (r.nextDouble() - 0.5) * s, (r.nextDouble() - 0.5) * s + (event === 2 ? 0.02 : 0.03), (r.nextDouble() - 0.5) * s);
    }
    if (tip != null) {
      const kind = event === 2 ? e.bladeOldKind : e.bladeKind;
      const basePitch = kind === BLADE_GREAT ? 0.76 : (kind === BLADE_SCYTHE ? 0.84 : 0.98);
      const play = (id, vol, pitch) => {
        if (typeof level.playLocalSound === 'function') level.playLocalSound(tip.x, tip.y, tip.z, id, 'hostile', vol, pitch, false);
        else level.playSound(null, tip.x, tip.y, tip.z, id, 'hostile', vol, pitch);
      };
      if (event === 2) play('absolute:blade_vanish', 0.75, basePitch + r.nextFloat() * 0.12);
      else play('absolute:blade_draw', 0.9, basePitch + r.nextFloat() * 0.12);
    }
  }

  /**
   * Draws the blade in the right hand of the model as it is posed now. `alpha` scales everything (her arrival or
   * an echo's see-through body), `aura` is the colour of its glow.
   */
  static render(e, model, ps, buf, alpha, aura) {
    ensureFields(e);
    const shown = e.bladeAlpha * alpha;
    if (shown <= 0.01 && e.bladeEvent === 0) return;
    // drawn out of light: it grows from the hilt as it appears, burning bright, then settles
    const grow = Mth.clamp(e.bladeAlpha * 1.25, 0.0, 1.0);
    const flare = e.bladeAlpha < 1.0 ? (1.0 - e.bladeAlpha) * 1.4 : 0.0;
    ps.pushPose();
    translateToRightHand(model, ps);
    ps.translate(-0.0625, 0.6, 0.0); // into the fist
    ps.mulPose(Axis.XP.rotationDegrees(-8.0)); // a natural forward cant
    const m = ps.last().pose();
    if (e.bladeEvent !== 0 && alpha > 0.05) {
      if (e.bladeEvent === 3) {
        ChronoBlade.burst(e, m, 2, ChronoBlade.lengthOf(e.bladeOldKind));
        ChronoBlade.burst(e, m, 1, ChronoBlade.lengthOf(e.bladeKind));
      } else {
        ChronoBlade.burst(e, m, e.bladeEvent, ChronoBlade.lengthOf(e.bladeEvent === 2 ? e.bladeOldKind : e.bladeKind));
      }
      e.bladeEvent = 0;
    }
    if (shown <= 0.01) {
      ps.popPose();
      return;
    }
    const a = Math.trunc(Mth.clamp(shown, 0.0, 1.0) * 255.0);
    const solid = buf.getBuffer(RenderUtil.vfxTranslucent());
    if (e.bladeKind === BLADE_GREAT) {
      drawGreat(solid, buf, m, a, shown, grow, flare, aura);
      ps.popPose();
      return;
    }
    if (e.bladeKind === BLADE_SCYTHE) {
      const reverse = e.clientAnimId === ANIM_REAP_BACK || e.clientAnimId === ANIM_REAP_CHARGE_BACK;
      drawScythe(solid, buf, m, a, shown, grow, flare, aura, reverse);
      ps.popPose();
      return;
    }

    // grip, pommel and guard
    box(solid, m, -0.03, -0.03, 0.13, 0.03, 0.03, -0.1, GRIP, a);
    diamond(solid, m, 0.0, 0.0, 0.17, 0.045, GOLD, GOLD_DK, a);
    ring(solid, m, -0.12, 0.095, 0.14, GOLD, GOLD_DK, a);
    disc(solid, m, -0.118, 0.06, GEM, GEM_DK, a);
    box(solid, m, -0.24, -0.022, -0.105, 0.24, 0.022, -0.135, GOLD_MID, a);
    diamond(solid, m, -0.25, 0.0, -0.12, 0.035, GOLD, GOLD_DK, a);
    diamond(solid, m, 0.25, 0.0, -0.12, 0.035, GOLD, GOLD_DK, a);

    // the blade: a minute hand, slim then swelling to its spade tip
    const z0 = -0.14;
    const len = LEN * grow;
    const seg = 14;
    const w = new Array(seg + 1);
    const zz = new Array(seg + 1);
    for (let i = 0; i <= seg; i++) {
      const t = i / seg;
      zz[i] = z0 - len * t;
      w[i] = bladeWidth(t);
    }
    for (let i = 0; i < seg; i++) bladeSegment(solid, m, zz[i], zz[i + 1], w[i], w[i + 1], a);

    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    // the seam of starlight down its middle
    const sa = Math.trunc(Mth.clamp(shown * (0.85 + flare), 0.0, 1.0) * 255.0);
    for (let i = 0; i < seg; i++) {
      const s0 = Math.min(w[i], w[i + 1]) * 0.15;
      quadX(glow, m, zz[i], zz[i + 1], s0, s0, 0.0045, SEAM, sa);
      quadX(glow, m, zz[i], zz[i + 1], s0, s0, -0.0045, SEAM, sa);
    }
    // a soft aura round it, in her colour (stronger as it is drawn)
    const ga = Math.trunc(Mth.clamp(shown * (0.32 + flare), 0.0, 1.0) * 255.0);
    for (let i = 0; i < seg; i++) {
      const g0 = w[i] * 2.0 + 0.03, g1 = w[i + 1] * 2.0 + 0.03;
      quadX(glow, m, zz[i], zz[i + 1], g0, g1, 0.0, aura, ga);
      quadY(glow, m, zz[i], zz[i + 1], g0 * 0.55, g1 * 0.55, aura, ga);
    }
    if (flare > 0.05) {
      const tipZ = z0 - len;
      const fa = Math.trunc(Mth.clamp(flare * shown, 0.0, 1.0) * 255.0);
      quadX(glow, m, tipZ + 0.12, tipZ - 0.12, 0.22, 0.0, 0.0, SEAM, fa);
    }
    ps.popPose();
  }

  /** ChronoBlade.Layer.render(...) — draws the blade as part of her normal rendering (the model is posed by then). */
  static renderLayer(ps, buf, _light, e, _limbSwing, _limbAmount, _partialTick, _age, _headYaw, _headPitch, model) {
    ChronoBlade.render(e, model, ps, buf, 1.0, 0xB89CFF);
  }
}

/** ChronoBlade.Layer (a RenderLayer): new ChronoBlade.Layer(parentRendererOrModel).render(ps, buf, light, e, ...). */
ChronoBlade.Layer = class Layer {
  constructor(parent) { this.parent = parent; }
  getParentModel() { return this.parent && typeof this.parent.getModel === 'function' ? this.parent.getModel() : (this.parent && this.parent.model) || this.parent; }
  render(ps, buf, _light, e, _limbSwing, _limbAmount, _partialTick, _age, _headYaw, _headPitch) {
    ChronoBlade.render(e, this.getParentModel(), ps, buf, 1.0, 0xB89CFF);
  }
};

/** Her greatsword: a broad hour hand on a long two-handed grip. */
function drawGreat(solid, buf, m, a, shown, grow, flare, aura) {
  // long grip with gold wraps, a heavy pommel
  box(solid, m, -0.035, -0.035, 0.32, 0.035, 0.035, -0.1, GRIP, a);
  for (let i = 0; i < 3; i++) {
    const z = 0.25 - i * 0.12;
    box(solid, m, -0.042, -0.042, z, 0.042, 0.042, z - 0.025, GOLD_MID, a);
  }
  diamond(solid, m, 0.0, 0.0, 0.38, 0.07, GOLD, GOLD_DK, a);
  // the guard: a big clock ring with a violet stone, and a broad crossbar studded at its ends
  ring(solid, m, -0.13, 0.14, 0.21, GOLD, GOLD_DK, a);
  disc(solid, m, -0.128, 0.1, MOON, MOON_DK, a);
  box(solid, m, -0.40, -0.03, -0.11, 0.40, 0.03, -0.15, GOLD_MID, a);
  diamond(solid, m, -0.43, 0.0, -0.13, 0.05, GOLD, GOLD_DK, a);
  diamond(solid, m, 0.43, 0.0, -0.13, 0.05, GOLD, GOLD_DK, a);

  const z0 = -0.15;
  const len = GLEN * grow;
  const seg = 20;
  const w = new Array(seg + 1);
  const zz = new Array(seg + 1);
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    zz[i] = z0 - len * t;
    w[i] = greatWidth(t);
  }
  for (let i = 0; i < seg; i++) greatSegment(solid, m, zz[i], zz[i + 1], w[i], w[i + 1], a);
  const glow = buf.getBuffer(RenderUtil.vfxGlow());
  const sa = Math.trunc(Mth.clamp(shown * (0.85 + flare), 0.0, 1.0) * 255.0);
  // starlight down the flat as far as the moon, and three stars set in it
  for (let i = 0; i < seg; i++) {
    if (i / seg > 0.56) break;
    const s0 = Math.min(w[i], w[i + 1]) * 0.1;
    const y0 = Math.max(0.008, w[i] * 0.22) + 0.002;
    quadX(glow, m, zz[i], zz[i + 1], s0, s0, y0, MOON, sa);
    quadX(glow, m, zz[i], zz[i + 1], s0, s0, -y0, MOON, sa);
  }
  for (const st of [0.16, 0.3, 0.44]) {
    const z = z0 - len * st;
    const y0 = Math.max(0.008, greatWidth(st) * 0.22) + 0.004;
    starDot(glow, m, z, y0, 0.03, sa);
    starDot(glow, m, z, -y0, 0.03, sa);
  }
  // the hour hand's moon: a ring of light in the swell near the point
  const mz = z0 - len * 0.66;
  const my = Math.max(0.008, greatWidth(0.66) * 0.22) + 0.003;
  moonRing(glow, m, mz, my, 0.05, 0.085, sa);
  moonRing(glow, m, mz, -my, 0.05, 0.085, sa);
  // a soft aura round it, in her colour
  const ga = Math.trunc(Mth.clamp(shown * (0.3 + flare), 0.0, 1.0) * 255.0);
  for (let i = 0; i < seg; i++) {
    const g0 = w[i] * 1.8 + 0.04, g1 = w[i + 1] * 1.8 + 0.04;
    quadX(glow, m, zz[i], zz[i + 1], g0, g1, 0.0, aura, ga);
    quadY(glow, m, zz[i], zz[i + 1], g0 * 0.45, g1 * 0.45, aura, ga);
  }
  if (flare > 0.05) {
    const tipZ = z0 - len;
    const fa = Math.trunc(Mth.clamp(flare * shown, 0.0, 1.0) * 255.0);
    quadX(glow, m, tipZ + 0.18, tipZ - 0.18, 0.32, 0.0, 0.0, SEAM, fa);
  }
}

/** Her scythe: the shaft along the hand's line, the blade swept out to one side from the head and curving back. */
function drawScythe(solid, buf, m, a, shown, grow, flare, aura, reverse) {
  const head = -0.2 - 1.75 * grow;
  const dir = reverse ? -1.0 : 1.0;
  // shaft, butt and gold collars
  box(solid, m, -0.028, -0.028, 0.55, 0.028, 0.028, head, NIGHT_DK, a);
  diamond(solid, m, 0.0, 0.0, 0.6, 0.05, GOLD, GOLD_DK, a);
  for (const z of [0.45, 0.08, -0.55, -1.15]) {
    if (z < head) break;
    box(solid, m, -0.036, -0.036, z, 0.036, 0.036, z - 0.03, GOLD_MID, a);
  }
  // the little clock at its head
  ring(solid, m, head, 0.05, 0.12, GOLD, GOLD_DK, a);
  disc(solid, m, head - 0.002, 0.05, MOON, MOON_DK, a);
  diamond(solid, m, 0.0, 0.0, head - 0.06, 0.045, GOLD, GOLD_DK, a);
  // a short spike the other way, like a second hand's tail
  const tail = -dir * 0.32 * grow;
  quad(solid, m, 0, 0.015, head + 0.02, tail, 0.004, head + 0.0, tail, -0.004, head + 0.0, 0, -0.015, head + 0.02, GOLD, GOLD_DK, a);
  quad(solid, m, 0, 0.015, head - 0.04, tail, 0.004, head + 0.0, tail, -0.004, head + 0.0, 0, -0.015, head - 0.04, GOLD_MID, GOLD_DK, a);

  // the blade: a curve out to +x (or -x on reverse reap), bending back towards the holder; spine outside, edge inside
  const seg = 18;
  const L = 1.3 * grow, C = 0.62 * grow;
  const px = new Array(seg + 1), pz = new Array(seg + 1), nx = new Array(seg + 1), nz = new Array(seg + 1);
  const we = new Array(seg + 1), ws = new Array(seg + 1), th = new Array(seg + 1);
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    px[i] = dir * L * t;
    pz[i] = head + 0.02 + C * t * t;
    let tx = L, tz = 2.0 * C * t;
    let tl = Math.sqrt(tx * tx + tz * tz);
    if (tl < 1.0e-4) { tx = 1.0; tz = 0.0; tl = 1.0; }
    nx[i] = dir * (-tz / tl); // the normal towards the concave (cutting) side
    nz[i] = tx / tl;
    const u = 1.0 - t;
    we[i] = (0.2 * Math.pow(u, 0.85) + 0.006) * grow;
    ws[i] = (0.045 * u + 0.008) * grow;
    th[i] = 0.022 * u + 0.005;
  }
  for (let i = 0; i < seg; i++) {
    const j = i + 1;
    const sxa = px[i] - nx[i] * ws[i], sza = pz[i] - nz[i] * ws[i], sxb = px[j] - nx[j] * ws[j], szb = pz[j] - nz[j] * ws[j];
    const exa = px[i] + nx[i] * we[i], eza = pz[i] + nz[i] * we[i], exb = px[j] + nx[j] * we[j], ezb = pz[j] + nz[j] * we[j];
    // upper and lower faces, thick at the spine and thin to the edge
    vtx(solid, m, sxa, th[i], sza, REAP_HI, a);
    vtx(solid, m, exa, 0.0, eza, EDGE, a);
    vtx(solid, m, exb, 0.0, ezb, EDGE, a);
    vtx(solid, m, sxb, th[j], szb, REAP_HI, a);
    vtx(solid, m, sxa, -th[i], sza, REAP_DK, a);
    vtx(solid, m, sxb, -th[j], szb, REAP_DK, a);
    vtx(solid, m, exb, 0.0, ezb, REAP, a);
    vtx(solid, m, exa, 0.0, eza, REAP, a);
    // the gold spine
    vtx(solid, m, sxa, th[i], sza, GOLD, a);
    vtx(solid, m, sxb, th[j], szb, GOLD, a);
    vtx(solid, m, sxb, -th[j], szb, GOLD_DK, a);
    vtx(solid, m, sxa, -th[i], sza, GOLD_DK, a);
  }
  const glow = buf.getBuffer(RenderUtil.vfxGlow());
  // the cutting edge burns with light, brightest towards the point
  const ea = Math.trunc(Mth.clamp(shown * (0.9 + flare), 0.0, 1.0) * 255.0);
  for (let i = 0; i < seg; i++) {
    const j = i + 1;
    const ia = we[i] * 0.78, ib = we[j] * 0.78;
    const ex0 = px[i] + nx[i] * we[i], ez0 = pz[i] + nz[i] * we[i], ex1 = px[j] + nx[j] * we[j], ez1 = pz[j] + nz[j] * we[j];
    const bx0 = px[i] + nx[i] * ia, bz0 = pz[i] + nz[i] * ia, bx1 = px[j] + nx[j] * ib, bz1 = pz[j] + nz[j] * ib;
    for (const y of [0.004, -0.004]) {
      vtx(glow, m, bx0, y, bz0, MOON, 0);
      vtx(glow, m, ex0, y, ez0, SEAM, ea);
      vtx(glow, m, ex1, y, ez1, SEAM, ea);
      vtx(glow, m, bx1, y, bz1, MOON, 0);
    }
    // a soft aura round the whole blade, in her colour
    const ga = Math.trunc(Mth.clamp(shown * (0.28 + flare), 0.0, 1.0) * 255.0);
    const ox0 = px[i] + nx[i] * (we[i] + 0.12), oz0 = pz[i] + nz[i] * (we[i] + 0.12);
    const ox1 = px[j] + nx[j] * (we[j] + 0.12), oz1 = pz[j] + nz[j] * (we[j] + 0.12);
    const qx0 = px[i] - nx[i] * (ws[i] + 0.08), qz0 = pz[i] - nz[i] * (ws[i] + 0.08);
    const qx1 = px[j] - nx[j] * (ws[j] + 0.08), qz1 = pz[j] - nz[j] * (ws[j] + 0.08);
    vtx(glow, m, qx0, 0.0, qz0, aura, 0);
    vtx(glow, m, ox0, 0.0, oz0, aura, ga);
    vtx(glow, m, ox1, 0.0, oz1, aura, ga);
    vtx(glow, m, qx1, 0.0, qz1, aura, 0);
  }
  if (flare > 0.05) {
    const fa = Math.trunc(Mth.clamp(flare * shown, 0.0, 1.0) * 255.0);
    const tx = px[seg], tz = pz[seg];
    vtx(glow, m, tx - 0.18, 0.0, tz, SEAM, 0);
    vtx(glow, m, tx, 0.0, tz - 0.18, SEAM, fa);
    vtx(glow, m, tx + 0.18, 0.0, tz, SEAM, 0);
    vtx(glow, m, tx, 0.0, tz + 0.18, SEAM, fa);
  }
}

/** Half-width of the greatsword (0 hilt .. 1 tip): a broad hour hand swelling round its moon, then a short spear. */
function greatWidth(t) {
  if (t < 0.06) return Mth.lerp(t / 0.06, 0.11, 0.17);
  if (t < 0.55) return Mth.lerp((t - 0.06) / 0.49, 0.17, 0.14);
  if (t < 0.66) return Mth.lerp((t - 0.55) / 0.11, 0.14, 0.205);
  if (t < 0.76) return Mth.lerp((t - 0.66) / 0.10, 0.205, 0.08);
  if (t < 0.82) return Mth.lerp((t - 0.76) / 0.06, 0.08, 0.115);
  return Mth.lerp((t - 0.82) / 0.18, 0.115, 0.0);
}

/** One length of the greatsword: a flat night-blue face on each side, gold bevels out to the edges. */
function greatSegment(c, m, za, zb, wa, wb, a) {
  const ta = Math.max(0.008, wa * 0.22), tb = Math.max(0.008, wb * 0.22);
  const fa = wa * 0.62, fb = wb * 0.62;
  // upper side: the flat, then the bevels
  quad(c, m, fa, ta, za, -fa, ta, za, -fb, tb, zb, fb, tb, zb, NIGHT_HI, NIGHT, a);
  quad(c, m, wa, 0, za, fa, ta, za, fb, tb, zb, wb, 0, zb, GOLD_HI, GOLD, a);
  quad(c, m, -fa, ta, za, -wa, 0, za, -wb, 0, zb, -fb, tb, zb, GOLD, GOLD_MID, a);
  // lower side, in shade
  quad(c, m, -fa, -ta, za, fa, -ta, za, fb, -tb, zb, -fb, -tb, zb, NIGHT_MID, NIGHT_DK, a);
  quad(c, m, -wa, 0, za, -fa, -ta, za, -fb, -tb, zb, -wb, 0, zb, GOLD_MID, GOLD_DK, a);
  quad(c, m, fa, -ta, za, wa, 0, za, wb, 0, zb, fb, -tb, zb, GOLD_DK, GOLD_MID, a);
}

/** A four-pointed star of light lying on the flat at `z`, height `y`. */
function starDot(c, m, z, y, r, a) {
  vtx(c, m, 0, y, z - r, SEAM, a);
  vtx(c, m, r * 0.35, y, z, MOON, a);
  vtx(c, m, 0, y, z + r, SEAM, a);
  vtx(c, m, -r * 0.35, y, z, MOON, a);
  vtx(c, m, -r, y, z, SEAM, a);
  vtx(c, m, 0, y, z - r * 0.35, MOON, a);
  vtx(c, m, r, y, z, SEAM, a);
  vtx(c, m, 0, y, z + r * 0.35, MOON, a);
}

/** A ring of light lying flat on the blade (in the XZ plane at height `y`). */
function moonRing(c, m, z, y, rIn, rOut, a) {
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a0 = Mth.TWO_PI * i / n, a1 = Mth.TWO_PI * (i + 1) / n;
    vtx(c, m, Math.cos(a0) * rIn, y, z + Math.sin(a0) * rIn, MOON, a);
    vtx(c, m, Math.cos(a0) * rOut, y, z + Math.sin(a0) * rOut, SEAM, a);
    vtx(c, m, Math.cos(a1) * rOut, y, z + Math.sin(a1) * rOut, SEAM, a);
    vtx(c, m, Math.cos(a1) * rIn, y, z + Math.sin(a1) * rIn, MOON, a);
  }
}

/** Half-width of the blade along its length (0 hilt .. 1 tip): a minute hand's slim shaft and spade point. */
function bladeWidth(t) {
  if (t < 0.7) return Mth.lerp(t / 0.7, 0.062, 0.044);
  if (t < 0.86) return Mth.lerp((t - 0.7) / 0.16, 0.044, 0.13);
  return Mth.lerp((t - 0.86) / 0.14, 0.13, 0.0);
}

/** One length of the blade: a flat diamond section (edges out along X, a thin ridge along Y). */
function bladeSegment(c, m, za, zb, wa, wb, a) {
  const ta = Math.max(0.006, wa * 0.28), tb = Math.max(0.006, wb * 0.28);
  // upper faces lit, lower faces in shade
  quad(c, m, wa, 0, za, 0, ta, za, 0, tb, zb, wb, 0, zb, GOLD_HI, GOLD, a);
  quad(c, m, 0, ta, za, -wa, 0, za, -wb, 0, zb, 0, tb, zb, GOLD, GOLD_MID, a);
  quad(c, m, -wa, 0, za, 0, -ta, za, 0, -tb, zb, -wb, 0, zb, GOLD_MID, GOLD_DK, a);
  quad(c, m, 0, -ta, za, wa, 0, za, wb, 0, zb, 0, -tb, zb, GOLD_DK, GOLD_MID, a);
}

function quad(c, m, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, ca, cb, a) {
  vtx(c, m, x0, y0, z0, ca, a);
  vtx(c, m, x1, y1, z1, cb, a);
  vtx(c, m, x2, y2, z2, cb, a);
  vtx(c, m, x3, y3, z3, ca, a);
}

/** A flat band in the XZ plane at height y, centred on the blade's axis. */
function quadX(c, m, za, zb, wa, wb, y, col, a) {
  vtx(c, m, -wa, y, za, col, a);
  vtx(c, m, wa, y, za, col, a);
  vtx(c, m, wb, y, zb, col, a);
  vtx(c, m, -wb, y, zb, col, a);
}

/** A flat band in the YZ plane. */
function quadY(c, m, za, zb, wa, wb, col, a) {
  vtx(c, m, 0, -wa, za, col, a);
  vtx(c, m, 0, wa, za, col, a);
  vtx(c, m, 0, wb, zb, col, a);
  vtx(c, m, 0, -wb, zb, col, a);
}

function box(c, m, x0, y0, z0, x1, y1, z1, col, a) {
  const dk = shade(col, 0.7);
  quad(c, m, x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1, col, col, a);
  quad(c, m, x0, y0, z0, x0, y0, z1, x1, y0, z1, x1, y0, z0, dk, dk, a);
  quad(c, m, x0, y0, z0, x0, y1, z0, x0, y1, z1, x0, y0, z1, dk, dk, a);
  quad(c, m, x1, y0, z0, x1, y0, z1, x1, y1, z1, x1, y1, z0, col, col, a);
  quad(c, m, x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, col, col, a);
  quad(c, m, x0, y0, z1, x0, y1, z1, x1, y1, z1, x1, y0, z1, dk, dk, a);
}

/** A small double-pointed gold stud (octahedron). */
function diamond(c, m, x, y, z, r, lit, dark, a) {
  const eq = [[r, 0], [0, r], [-r, 0], [0, -r]];
  for (let i = 0; i < 4; i++) {
    const p = eq[i], q = eq[(i + 1) % 4];
    const col = i < 2 ? lit : dark;
    vtx(c, m, x, y, z - r, col, a);
    vtx(c, m, x + p[0], y + p[1], z, col, a);
    vtx(c, m, x + q[0], y + q[1], z, col, a);
    vtx(c, m, x, y, z - r, col, a);
    vtx(c, m, x, y, z + r, shade(col, 0.8), a);
    vtx(c, m, x + q[0], y + q[1], z, shade(col, 0.8), a);
    vtx(c, m, x + p[0], y + p[1], z, shade(col, 0.8), a);
    vtx(c, m, x, y, z + r, shade(col, 0.8), a);
  }
}

/** The clock-ring guard: an annulus facing along the blade. */
function ring(c, m, z, rIn, rOut, lit, dark, a) {
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a0 = Mth.TWO_PI * i / n, a1 = Mth.TWO_PI * (i + 1) / n;
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    const col = s0 + s1 > 0 ? lit : dark;
    vtx(c, m, c0 * rIn, s0 * rIn, z, col, a);
    vtx(c, m, c0 * rOut, s0 * rOut, z, col, a);
    vtx(c, m, c1 * rOut, s1 * rOut, z, col, a);
    vtx(c, m, c1 * rIn, s1 * rIn, z, col, a);
    // its rim, so it has some depth
    vtx(c, m, c0 * rOut, s0 * rOut, z + 0.02, dark, a);
    vtx(c, m, c1 * rOut, s1 * rOut, z + 0.02, dark, a);
    vtx(c, m, c1 * rOut, s1 * rOut, z, col, a);
    vtx(c, m, c0 * rOut, s0 * rOut, z, col, a);
  }
}

/** The blue stone in the middle of the ring. */
function disc(c, m, z, r, lit, dark, a) {
  const n = 10;
  for (let i = 0; i < n; i++) {
    const a0 = Mth.TWO_PI * i / n, a1 = Mth.TWO_PI * (i + 1) / n;
    const col = Math.sin(a0) > 0 ? lit : dark;
    vtx(c, m, 0, 0, z - 0.015, 0xD8F0FF, a);
    vtx(c, m, Math.cos(a0) * r, Math.sin(a0) * r, z, col, a);
    vtx(c, m, Math.cos(a1) * r, Math.sin(a1) * r, z, col, a);
    vtx(c, m, 0, 0, z - 0.015, 0xD8F0FF, a);
  }
}

function shade(rgb, f) {
  const r = Math.trunc(((rgb >> 16) & 255) * f), g = Math.trunc(((rgb >> 8) & 255) * f), b = Math.trunc((rgb & 255) * f);
  return (r << 16) | (g << 8) | b;
}

function vtx(c, m, x, y, z, rgb, a) {
  c.addVertex(m, x, y, z)
    .setColor((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, a)
    .setUv(0.5, 0.5)
    .setOverlay(OverlayTexture.NO_OVERLAY)
    .setLight(FULL_BRIGHT)
    .setNormal(0.0, 1.0, 0.0);
}
