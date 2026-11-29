// Port of com.absolute.client.VfxRenderer: draws every VfxEntity kind (0..15) and fires the one-shot
// client effects (particles, screen shake) the first time each effect is rendered.
//
// render(entity, entityYaw, partialTick, poseStack, buffers, packedLight): poseStack is already translated to
// the entity's (interpolated) world position; buffers.getBuffer(renderType) returns a VertexConsumer.
// Runtime services come from `env` (constructor argument, falling back to entity.level().env):
//   env.nanoTime(), env.camera.{getPosition,getYRot,getXRot}, env.player, env.shake(strength, pos, radius),
//   env.timeState.isFrozen(entity), optional env.isFirstPerson() (defaults to false: the viewer's camera is free).
import { Mth, Axis, Quaternionf, RenderUtil, FULL_BRIGHT } from '../mc.js';
import { VfxEntity } from './vfx_entity.js';

const TEX = 'absolute:textures/entity/clock_field.png';
const SIGIL_FACE = 'absolute:textures/entity/absolute_halo.png';
const CLOCK_TEX = 'absolute:textures/gui/absolute_clock.png';
// clock atlas sprites: u, v, w, h, pivot-from-top (as in the HUD)
const HOLO_HOUR = [130, 0, 13, 46, 38];
const HOLO_MINUTE = [144, 0, 11, 62, 52];
const HOLO_SECOND = [156, 0, 9, 68, 54];

const STAR = 'absolute:star';
const CLOCK_SPARK = 'absolute:clock_spark';

const DEG = Math.PI / 180;
const clamp = Mth.clamp;
/** Java (int) cast of a float. */
const T = Math.trunc;

export class VfxRenderer {
  constructor(env) {
    this.env = env || null;
    this.shadowRadius = 0.0;
  }

  _env(e) {
    if (this.env) return this.env;
    const lvl = e && e.level ? e.level() : null;
    return (lvl && lvl.env) || {};
  }

  shouldRender() {
    return true;
  }

  getTextureLocation() {
    return TEX;
  }

  render(e, entityYaw, partialTick, ps, buf, packedLight) {
    const env = this._env(e);
    const ts = env.timeState;
    const frozen = !e.ignoresTimeStop() && !!(ts && typeof ts.isFrozen === 'function' && ts.isFrozen(e));
    let age = e.tickCount + (frozen ? 0.0 : partialTick);
    if (frozen && e.getKind() === 1) {
      age = Math.max(age, 2.8);
    }

    if (frozen && e.getKind() === 3) {
      age = Math.max(age, 6.5);
    }

    if (!e.clientFired) {
      e.clientFired = true;
      this.onSpawn(e);
    }

    switch (e.getKind()) {
      case 0:
        this.telegraph(e, age, ps, buf, false);
        break;
      case 1:
        this.blade(e, age, ps, buf);
        break;
      case 2:
        this.telegraph(e, age, ps, buf, true);
        break;
      case 3:
        this.spin(e, age, ps, buf);
        break;
      case 4:
        this.dome(e, partialTick, ps, buf);
        break;
      case 5:
        this.sigil(e, age, ps, buf);
        break;
      case 6:
        this.beam(e, age, ps, buf);
        break;
      case 7:
        this.flash(e, age, ps, buf);
        break;
      case 8:
        this.arenaWall(e, age, ps, buf);
        break;
      case 9:
        this.spaceCut(e, age, ps, buf);
        break;
      case 10:
        this.shatter(e, age, ps, buf);
        break;
      case 11:
        this.holoClock(e, age, ps, buf);
        break;
      case 12:
        this.stance(e, age, ps, buf);
        break;
      case 13:
        this.telegraph(e, age, ps, buf, false);
        break;
      case 14:
        this.reapSweep(e, age, ps, buf);
        break;
      case 15:
        this.reapRift(e, age, ps, buf);
        break;
      default:
        break;
    }
  }

  /**
   * The time to match, as a big hologram of her clock turned towards you: the face, the hands she asks for (hour,
   * then minute, then second) each pointing at a numeral, coloured glows matching the places lit on the floor,
   * scanlines and a pulsing rim.
   */
  holoClock(e, age, ps, buf) {
    const env = this._env(e);
    const life = e.getLife();
    const fade = clamp(Math.min(age / 8.0, (life - age) / 8.0), 0.0, 1.0);
    if (fade <= 0.0) {
      return;
    }
    const r = e.getRadius() * (0.8 + 0.2 * easeOut(clamp(age / 8.0, 0.0, 1.0)));
    const flag = e.getFlag();
    const shown = flag & 3;
    const at = [(flag >> 2) & 15, (flag >> 6) & 15, (flag >> 10) & 15];
    const flicker = 0.85 + 0.15 * Mth.sin(age * 1.7) * Mth.sin(age * 0.37);
    const cam = env.camera;
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(180.0 - (cam ? cam.getYRot() : 0.0)));
    const m = ps.last().pose();
    const a = T(fade * flicker * 210.0);
    const uv = 128.0 / 256.0;
    const face = buf.getBuffer(RenderUtil.vfxTranslucent(CLOCK_TEX));
    texQuad(face, m, -r, -r, r, r, 0.0, 0.0, 0.0, uv, uv, 0xFFFFFF, a);
    const faceGlow = buf.getBuffer(RenderUtil.vfxGlow(CLOCK_TEX));
    texQuad(faceGlow, m, -r, -r, r, r, 0.002, 0.0, 0.0, uv, uv, 0xC8B8FF, T(fade * 70.0));
    const s = r / 64.0;
    const sprites = [HOLO_HOUR, HOLO_MINUTE, HOLO_SECOND];
    const glows = [0xFFD27A, 0xBFE6FF, 0xFF6A6A];
    const hands = buf.getBuffer(RenderUtil.vfxTranslucent(CLOCK_TEX));
    const handGlow = buf.getBuffer(RenderUtil.vfxGlow(CLOCK_TEX));
    for (let i = 0; i < Math.min(3, shown); i++) {
      const deg = at[i] * 30.0;
      handSprite(hands, m, sprites[i], deg, s * (i === 0 ? 1.15 : 1.0), 0.02 + i * 0.01, 0xFFFFFF, T(fade * 240.0));
      handSprite(handGlow, m, sprites[i], deg, s * (i === 0 ? 1.25 : 1.1), 0.025 + i * 0.01, glows[i], T(fade * flicker * 200.0));
      // the numeral it points at, ringed in the hand's colour
      const nx = Mth.sin(deg * Mth.DEG_TO_RAD) * r * 0.72, ny = Mth.cos(deg * Mth.DEG_TO_RAD) * r * 0.72;
      const g = buf.getBuffer(RenderUtil.vfxGlow());
      for (let k = 0; k < 16; k++) {
        const a0 = Mth.TWO_PI * k / 16.0, a1 = Mth.TWO_PI * (k + 1) / 16.0;
        const ri = r * 0.1, ro = r * 0.13;
        const ca = (T(fade * flicker * 220.0) << 24) | glows[i];
        RenderUtil.v(g, m, nx + Mth.cos(a0) * ri, ny + Mth.sin(a0) * ri, 0.05, ca);
        RenderUtil.v(g, m, nx + Mth.cos(a0) * ro, ny + Mth.sin(a0) * ro, 0.05, ca);
        RenderUtil.v(g, m, nx + Mth.cos(a1) * ro, ny + Mth.sin(a1) * ro, 0.05, ca);
        RenderUtil.v(g, m, nx + Mth.cos(a1) * ri, ny + Mth.sin(a1) * ri, 0.05, ca);
      }
    }
    // hologram dressing: scanlines and a rim that pulses
    const g = buf.getBuffer(RenderUtil.vfxGlow());
    for (let y = -r; y < r; y += r * 0.06) {
      const w = Mth.sqrt(Math.max(0.0, r * r - y * y));
      const la = (T(fade * 26.0) << 24) | 0xC8B8FF;
      RenderUtil.v(g, m, -w, y, 0.06, la);
      RenderUtil.v(g, m, w, y, 0.06, la);
      RenderUtil.v(g, m, w, y + r * 0.018, 0.06, la);
      RenderUtil.v(g, m, -w, y + r * 0.018, 0.06, la);
    }
    const pulse = 0.6 + 0.4 * Mth.sin(age * 0.5);
    for (let k = 0; k < 48; k++) {
      const a0 = Mth.TWO_PI * k / 48.0, a1 = Mth.TWO_PI * (k + 1) / 48.0;
      const ca = (T(fade * pulse * 200.0) << 24) | 0xFFE7A8;
      const ri = r * 1.0, ro = r * 1.05;
      RenderUtil.v(g, m, Mth.cos(a0) * ri, Mth.sin(a0) * ri, 0.03, ca);
      RenderUtil.v(g, m, Mth.cos(a0) * ro, Mth.sin(a0) * ro, 0.03, ca);
      RenderUtil.v(g, m, Mth.cos(a1) * ro, Mth.sin(a1) * ro, 0.03, ca);
      RenderUtil.v(g, m, Mth.cos(a1) * ri, Mth.sin(a1) * ri, 0.03, ca);
    }
    ps.popPose();
  }

  onSpawn(e) {
    const env = this._env(e);
    const level = e.level();
    const pos = e.position();
    const rnd = level.getRandom ? level.getRandom() : level.random;
    switch (e.getKind()) {
      case 1: {
        const arc = e.getArc();
        const radius = e.getRadius();
        const yaw = e.getYawDeg();

        for (let i = 0; i < 28; i++) {
          const ang = yaw - arc / 2.0 + arc * rnd.nextFloat();
          const rr = radius * (0.6 + 0.45 * rnd.nextFloat());
          const px = pos.x + dx(ang) * rr;
          const pz = pos.z + dz(ang) * rr;
          level.addParticle(
            i % 2 === 0 ? STAR : CLOCK_SPARK,
            px,
            pos.y + 0.8 + rnd.nextFloat() * 0.6,
            pz,
            dx(ang) * 0.12,
            0.04 + rnd.nextFloat() * 0.05,
            dz(ang) * 0.12,
          );
        }

        shakeAt(env, pos, 0.18, 10.0);
        break;
      }
      case 3: {
        const radius = e.getRadius();

        for (let i = 0; i < 40; i++) {
          const ang = 360.0 * i / 40.0;
          level.addParticle(
            i % 3 === 0 ? CLOCK_SPARK : STAR,
            pos.x + dx(ang) * radius * 0.5,
            pos.y + 0.9,
            pos.z + dz(ang) * radius * 0.5,
            dx(ang) * 0.35,
            0.05 + rnd.nextFloat() * 0.1,
            dz(ang) * 0.35,
          );
        }

        shakeAt(env, pos, 0.55, 14.0);
        break;
      }
      case 4:
        shakeAt(env, pos, 0.4, e.getRadius() + 8.0);
        break;
      case 14: {
        // the scythe goes round: a ring of starlight and sparks kicked up along its reach, and the ground shudders
        const ro = e.getRadius();
        const ri = (e.getFlag() >> 1) / 100.0;
        for (let k = 0; k < 64; k++) {
          const ang = 360.0 * k / 64.0;
          const rr = ri + (ro - ri) * rnd.nextFloat();
          level.addParticle(k % 3 === 0 ? CLOCK_SPARK : STAR,
            pos.x + dx(ang) * rr, pos.y + 0.3 + rnd.nextFloat() * 0.8, pos.z + dz(ang) * rr,
            dx(ang + 90.0) * 0.25, 0.04 + rnd.nextFloat() * 0.08, dz(ang + 90.0) * 0.25);
        }
        shakeAt(env, pos, 0.6, ro + 6.0);
        break;
      }
      case 5:
        shakeAt(env, pos, 0.2, 16.0);
        break;
      case 6: {
        const ex = pos.x + e.getYawDeg();
        const ey = pos.y + e.getArc();
        const ez = pos.z + e.getRadius();

        for (let i = 0; i < 4; i++) {
          level.addParticle(
            CLOCK_SPARK,
            ex,
            ey,
            ez,
            rnd.nextGaussian() * 0.05,
            rnd.nextGaussian() * 0.05,
            rnd.nextGaussian() * 0.05,
          );
        }
        break;
      }
      case 7: {
        const radius = e.getRadius();

        for (let i = 0; i < 36; i++) {
          const vx = rnd.nextGaussian() * 0.25;
          const vy = rnd.nextGaussian() * 0.25;
          const vz = rnd.nextGaussian() * 0.25;
          level.addParticle(
            i % 2 === 0 ? STAR : CLOCK_SPARK,
            pos.x,
            pos.y,
            pos.z,
            vx,
            vy,
            vz,
          );
        }

        shakeAt(env, pos, 0.35 + 0.25 * radius, 18.0 + radius * 4.0);
        break;
      }
      default:
        break;
    }
  }

  telegraph(e, age, ps, buf, full) {
    const span = Math.max(1.0, e.getLife() - 1.5);
    const prog = clamp(age / span, 0.0, 1.0);
    const arc = full ? 360.0 : e.getArc();
    const yaw = e.getYawDeg();
    const radius = e.getRadius();
    const reap = e.getKind() === VfxEntity.REAP_TELL;
    const rin = reap ? Math.min(radius - 0.5, e.getFlag() / 100.0) : 0.25; // the scythe's band leaves her close ground clear
    const from = yaw - arc / 2.0;
    const to = yaw + arc / 2.0;
    const fadeIn = clamp(age / 3.0, 0.0, 1.0);
    const pulse = 0.6 + 0.4 * Mth.sin(age * 1.4);
    const m = ps.last().pose();
    const y = 0.06;
    const trans = buf.getBuffer(RenderUtil.vfxTranslucent());
    band(trans, m, y, from, to, rin, radius, argb(T(95.0 * fadeIn), 16729648), argb(T(150.0 * fadeIn), 16734780), 6.0);
    const front = rin + (radius - rin) * prog;
    band(trans, m, y + 0.004, from, to, rin, front, argb(T(120.0 * fadeIn), 16742970), argb(T(215.0 * fadeIn), 16756816), 6.0);
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    band(glow, m, y + 0.006, from, to, rin, front, argb(T(45.0 * fadeIn), 16742970), argb(T(95.0 * fadeIn), 16756816), 6.0);
    const edge = argb(T(230.0 * fadeIn * pulse), 16762976);
    band(glow, m, y + 0.008, from, to, radius - 0.7, radius, argb(0, 16744512), argb(T(110.0 * fadeIn), 16744512), 6.0);
    band(glow, m, y + 0.01, from, to, radius - 0.07, radius + 0.07, edge, edge, 4.0);
    const frontCol = argb(T(210.0 * fadeIn), 16773312);
    band(glow, m, y + 0.012, from, to, front - 0.05, front + 0.05, frontCol, frontCol, 4.0);

    for (let d = 0.0; d <= arc + 0.01; d += 15.0) {
      const major = Math.round(d) % 45 === 0;
      spoke(glow, m, y + 0.013, from + d, radius - (major ? 0.45 : 0.25), radius - 0.05, major ? 0.045 : 0.025, edge);
    }

    if (!full) {
      spoke(glow, m, y + 0.01, from, rin, radius, 0.05, edge);
      spoke(glow, m, y + 0.01, to, rin, radius, 0.05, edge);
    }

    const hand = full ? yaw + 360.0 * prog : from + arc * prog;
    const handCol = argb(T(255.0 * fadeIn), 16774876);
    spoke(glow, m, y + 0.016, hand, 0.1, radius + 0.15, 0.07, handCol);
    spoke(glow, m, y + 0.015, hand, 0.1, radius + 0.15, 0.16, argb(T(90.0 * fadeIn), 16762976));
    if (prog > 0.82) {
      const k = (prog - 0.82) / 0.18;
      band(glow, m, y + 0.017, from, to, rin, radius, argb(T(130.0 * k), 16770736), argb(T(170.0 * k), 16774876), 6.0);
    }

    if (reap) {
      // the safe ground inside her reach: a cool white edge where the band begins
      const safe = argb(T(200.0 * fadeIn), 0xD8F4FF);
      band(glow, m, y + 0.014, from, to, rin - 0.06, rin + 0.04, safe, safe, 4.0);
      band(glow, m, y + 0.013, from, to, rin - 0.5, rin - 0.06, argb(0, 0x8FD8FF), argb(T(70.0 * fadeIn), 0x8FD8FF), 6.0);
    }
    const dial = 0.62;
    const dialCol = argb(T(230.0 * fadeIn), 16770984);
    band(glow, m, y + 0.02, 0.0, 360.0, dial - 0.05, dial + 0.03, dialCol, dialCol, 10.0);

    for (let k = 0; k < 12; k++) {
      spoke(glow, m, y + 0.02, k * 30.0 - age * 9.0, dial - 0.2, dial - 0.07, 0.025, dialCol);
    }

    spoke(glow, m, y + 0.021, -age * 30.0, 0.0, dial - 0.12, 0.03, dialCol);
    const h = 2.3 * (0.4 + 0.6 * prog);
    const w = 0.16 + 0.14 * prog;
    const clear = argb(0, 16770984);
    const col = argb(T(170.0 * fadeIn * (0.4 + 0.6 * prog)), 16770984);
    quad(glow, m, -w, 0.0, 0.0, col, w, 0.0, 0.0, col, w, h, 0.0, clear, -w, h, 0.0, clear);
    quad(glow, m, 0.0, 0.0, -w, col, 0.0, 0.0, w, col, 0.0, h, w, clear, 0.0, h, -w, clear);
  }

  /**
   * A slash. Layered from the back: a deep violet body (normal blend, so it stays dense even in daylight),
   * a cyan-violet afterimage lagging behind the stroke, the violet halo, the gold-white crescent, a white-hot edge,
   * a flaring star at the leading tip, glints along the arc, and once the stroke is done a razor line of light
   * left hanging along the cut, narrowing away. A gold scar burns on the ground underneath.
   */
  blade(e, age, ps, buf) {
    const sweepT = 3.0;
    const fadeT = 8.0;
    const p = easeOut(clamp(age / sweepT, 0.0, 1.0));
    const fade = 1.0 - clamp((age - sweepT) / fadeT, 0.0, 1.0);
    const arc = e.getArc();
    const r = e.getRadius();
    const back = (e.getFlag() & 1) === 1;
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    const dense = buf.getBuffer(RenderUtil.vfxTranslucent());

    // the scar on the ground
    const scar = 1.0 - clamp((age - sweepT) / 16.0, 0.0, 1.0);
    if (scar > 0.0 && p > 0.0) {
      const yaw = e.getYawDeg();
      const a0 = back ? yaw + arc / 2.0 - arc * p : yaw - arc / 2.0;
      const a1 = back ? yaw + arc / 2.0 : yaw - arc / 2.0 + arc * p;
      const gm = ps.last().pose();
      band(dense, gm, 0.035, a0, a1, r - 0.55, r - 0.05, argb(0, 0x2A0A50), argb(T(150.0 * scar), 0x3A1470), 5.0);
      const hot = argb(T(235.0 * scar), scar > 0.6 ? 0xFFF4C8 : 0xFFC060);
      band(glow, gm, 0.04, a0, a1, r - 0.45, r - 0.15, argb(0, 0xFF8A30), hot, 5.0);
      band(glow, gm, 0.041, a0, a1, r - 0.15, r - 0.03, hot, argb(0, 0xFF8A30), 5.0);
    }

    if (fade > 0.0 && p > 0.0) {
      ps.pushPose();
      ps.translate(0.0, 1.05, 0.0);
      ps.mulPose(Axis.YP.rotationDegrees(-e.getYawDeg()));
      ps.mulPose(Axis.ZP.rotationDegrees(back ? -17.0 : 17.0));
      const m = ps.last().pose();
      const n = 36;

      for (let i = 0; i < n; i++) {
        const t0 = i / n;
        if (t0 >= p) {
          break;
        }

        const t1 = Math.min((i + 1) / n, p);
        const d0 = back ? arc / 2.0 - arc * t0 : -arc / 2.0 + arc * t0;
        const d1 = back ? arc / 2.0 - arc * t1 : -arc / 2.0 + arc * t1;
        const w0 = width(t0);
        const w1 = width(t1);
        const k0 = 0.25 + 0.75 * t0 / p;
        const k1 = 0.25 + 0.75 * t1 / p;
        // dense violet body
        layer(dense, m, d0, d1, r + 0.5, 2.8, w0, w1, fade * k0 * 0.62, fade * k1 * 0.62, 0x3A1470, 0x12052A);
        // violet halo
        layer(glow, m, d0, d1, r + 0.38, 2.5, w0, w1, fade * k0 * 0.8, fade * k1 * 0.8, 0xB48CFF, 0x5A3CC8);
        // gold-white crescent, drawn twice for a hotter core
        crescentSlice(glow, m, d0, d1, r, w0, w1, Math.min(1.0, fade * k0 * 1.15), Math.min(1.0, fade * k1 * 1.15), 1.7);
        layer(glow, m, d0, d1, r - 0.02, 0.7, w0, w1, fade * k0 * 0.6, fade * k1 * 0.6, 0xFFFFFF, 0xFFE9A8);
      }

      // the afterimage: a cyan ghost of the stroke, a beat behind
      const lag = p - 0.2;
      if (lag > 0.0) {
        for (let i = 0; i < n; i++) {
          const t0 = i / n;
          if (t0 >= lag) {
            break;
          }

          const t1 = Math.min((i + 1) / n, lag);
          const d0 = back ? arc / 2.0 - arc * t0 : -arc / 2.0 + arc * t0;
          const d1 = back ? arc / 2.0 - arc * t1 : -arc / 2.0 + arc * t1;
          const a0 = fade * 0.5 * (t0 / lag);
          const a1 = fade * 0.5 * (t1 / lag);
          layer(glow, m, d0, d1, r - 0.3, 1.3, width(t0) * 0.8, width(t1) * 0.8, a0, a1, 0x8FE4FF, 0x6A3CFF);
        }
      }

      // a star flaring at the leading tip while it travels
      if (p < 1.0 || age < sweepT + 1.5) {
        const tip = back ? arc / 2.0 - arc * p : -arc / 2.0 + arc * p;
        const flare = fade * (1.0 - clamp((age - sweepT) / 1.5, 0.0, 1.0) * (p >= 1.0 ? 1.0 : 0.0));
        const tx = dx(tip) * r;
        const tz = dz(tip) * r;
        const big = 0.55 + 0.25 * Mth.sin(age * 5.0);
        star(glow, m, tx, tz, big, argb(T(255.0 * flare), 0xFFFFFF), argb(T(150.0 * flare), 0xC8A8FF));
      }

      // glints racing behind the tip
      for (let j = 0; j < 9; j++) {
        const tj = p - j * 0.06;
        if (tj <= 0.0) {
          break;
        }

        const aj = back ? arc / 2.0 - arc * tj : -arc / 2.0 + arc * tj;
        const tw = 0.5 + 0.5 * Mth.sin(age * 3.0 + j * 1.7);
        diamond(glow, m, dx(aj) * (r + 0.12), dz(aj) * (r + 0.12), 0.19 * (1.0 - j / 10.0),
          argb(T(255.0 * fade * tw * (1.0 - j / 9.0)), 0xFFFFFF));
      }

      // the cut left hanging: a razor line along the arc that narrows away after the stroke
      if (p >= 1.0) {
        const cut = 1.0 - clamp((age - sweepT) / 6.0, 0.0, 1.0);
        if (cut > 0.0) {
          const half = arc / 2.0 * (0.35 + 0.65 * cut);
          const th = 0.09 * cut + 0.02;
          band(glow, m, 0.0, -half, half, r - th, r + th, argb(T(255.0 * cut), 0xFFFFFF), argb(T(255.0 * cut), 0xFFFFFF), 4.0);
          band(glow, m, 0.001, -half, half, r - th * 3.5, r + th * 3.5, argb(T(110.0 * cut), 0xC8A8FF), argb(T(110.0 * cut), 0xC8A8FF), 4.0);
        }
      }

      ps.popPose();
    }
  }

  /**
   * The scythe's stroke, swept round over the ground (4.5 ticks to go round, then it burns away). Layered: a dense
   * violet swath between the inner and outer reach, brightest at its leading edge; a violet halo over it; a cyan
   * afterimage a beat behind; a hot gold-white rim at the outer reach and a cold white one at the inner; at the
   * leading edge a blade of white light from inner to outer reach with a curtain of light standing up off it and a
   * star at its point; glints racing round the rim; and, once round, a razor ring left hanging and a burnt scar.
   */
  reapSweep(e, age, ps, buf) {
    const sweepT = 4.5;
    const p = easeOut(clamp(age / sweepT, 0.0, 1.0));
    const fade = 1.0 - clamp((age - sweepT) / 10.0, 0.0, 1.0);
    if (p <= 0.0) return;
    const ro = e.getRadius();
    const ri = Math.max(0.25, (e.getFlag() >> 1) / 100.0);
    const back = (e.getFlag() & 1) === 1;
    const arc = Math.min(360.0, e.getArc());
    const dir = back ? -1.0 : 1.0;
    const start = e.getYawDeg() - (arc >= 359.0 ? 0.0 : dir * arc / 2.0); // a fan starts on the side the blade comes from
    const m = ps.last().pose();
    const y = 0.55;
    const n = 72;
    const span = arc * p;
    const tipA = start + dir * span;
    const scar = 1.0 - clamp((age - sweepT) / 18.0, 0.0, 1.0);
    const s0 = Math.min(start, tipA), s1 = Math.max(start, tipA);

    // pass 1, dense (normal blend): the burnt scar, then the swath itself, brightest at its leading edge
    const dense = buf.getBuffer(RenderUtil.vfxTranslucent());
    if (scar > 0.0) {
      band(dense, m, 0.04, s0, s1, ri, ro, argb(T(120.0 * scar), 0x2A0A50), argb(T(170.0 * scar), 0x3A1470), 5.0);
    }
    if (fade > 0.0) {
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n;
        const a0 = start + dir * span * t0, a1 = start + dir * span * t1;
        const k = 0.2 + 0.8 * ((t0 + t1) * 0.5) * ((t0 + t1) * 0.5);
        const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
        band(dense, m, y, lo, hi, ri, ro, argb(T(150.0 * fade * k), 0x12052A), argb(T(215.0 * fade * k), 0x3A1470), hi - lo + 0.01);
      }
    }

    // pass 2, glow (additive): everything that shines
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    if (scar > 0.0) {
      band(glow, m, 0.045, s0, s1, ro - 0.5, ro - 0.1, argb(0, 0xFF8A30), argb(T(220.0 * scar), 0xFFC060), 5.0);
      band(glow, m, 0.046, s0, s1, ro - 0.1, ro + 0.05, argb(T(230.0 * scar), 0xFFF4C8), argb(0, 0xFF8A30), 5.0);
    }
    if (fade <= 0.0) return;
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const a0 = start + dir * span * t0, a1 = start + dir * span * t1;
      const k = 0.2 + 0.8 * ((t0 + t1) * 0.5) * ((t0 + t1) * 0.5);
      const lo = Math.min(a0, a1), hi = Math.max(a0, a1), st = hi - lo + 0.01;
      band(glow, m, y + 0.01, lo, hi, ri, ro, argb(T(70.0 * fade * k), 0x5A3CC8), argb(T(170.0 * fade * k), 0xB48CFF), st);
      // the hot outer rim and the cold inner one
      band(glow, m, y + 0.02, lo, hi, ro - 0.42, ro, argb(0, 0xFFC060), argb(T(250.0 * fade * k), 0xFFF4C8), st);
      band(glow, m, y + 0.021, lo, hi, ro, ro + 0.2, argb(T(200.0 * fade * k), 0xFFFFFF), argb(0, 0xFFC060), st);
      band(glow, m, y + 0.02, lo, hi, ri, ri + 0.22, argb(T(220.0 * fade * k), 0xE8F8FF), argb(0, 0x8FD8FF), st);
    }
    ps.pushPose();
    ps.translate(0.0, y + 0.06, 0.0);
    const up = ps.last().pose(); // stars and glints ride on the swath
    // the afterimage, a beat behind, in cyan
    const lag = p - 0.18;
    if (lag > 0.0) {
      const la = start + dir * arc * lag;
      band(glow, m, y + 0.03, Math.min(start, la), Math.max(start, la), ri + (ro - ri) * 0.35, ro - 0.3, argb(0, 0x6A3CFF), argb(T(130.0 * fade), 0x8FE4FF), 4.0);
    }
    // the blade's line at the leading edge, a curtain of light standing up off it, and a star at the point
    if (p < 1.0 || age < sweepT + 2.0) {
      const lead = fade * (p < 1.0 ? 1.0 : 1.0 - clamp((age - sweepT) / 2.0, 0.0, 1.0));
      const side = tipA - dir * 3.0;
      const white = argb(T(255.0 * lead), 0xFFFFFF), gold = argb(T(200.0 * lead), 0xFFE7A0), none = argb(0, 0xB48CFF);
      quad(glow, m, dx(side) * ri, y + 0.04, dz(side) * ri, none, dx(tipA) * ri, y + 0.04, dz(tipA) * ri, white,
        dx(tipA) * ro, y + 0.04, dz(tipA) * ro, white, dx(side) * ro, y + 0.04, dz(side) * ro, none);
      const h = 1.6 + 0.4 * Mth.sin(age * 2.0);
      quad(glow, m, dx(tipA) * ri, y, dz(tipA) * ri, gold, dx(tipA) * ro, y, dz(tipA) * ro, gold,
        dx(tipA) * ro, y + h, dz(tipA) * ro, none, dx(tipA) * ri, y + h, dz(tipA) * ri, none);
      star(glow, up, dx(tipA) * (ro + 0.1), dz(tipA) * (ro + 0.1), 0.8 + 0.3 * Mth.sin(age * 5.0), white, argb(T(170.0 * lead), 0xC8A8FF));
    }
    // glints racing round behind the tip
    for (let j = 0; j < 14; j++) {
      const tj = p - j * 0.045;
      if (tj <= 0.0) break;
      const aj = start + dir * arc * tj;
      const tw = 0.5 + 0.5 * Mth.sin(age * 3.0 + j * 1.7);
      const rr = ro - 0.15 - (j % 3) * (ro - ri) * 0.22;
      diamond(glow, up, dx(aj) * rr, dz(aj) * rr, 0.24 * (1.0 - j / 15.0), argb(T(255.0 * fade * tw * (1.0 - j / 14.0)), 0xFFFFFF));
    }
    // once round: the razor ring left hanging at its reach, narrowing away
    if (p >= 1.0) {
      const cut = 1.0 - clamp((age - sweepT) / 7.0, 0.0, 1.0);
      if (cut > 0.0) {
        const th = 0.1 * cut + 0.02;
        band(glow, m, y + 0.05, s0, s1, ro - 0.3 - th, ro - 0.3 + th, argb(T(255.0 * cut), 0xFFFFFF), argb(T(255.0 * cut), 0xFFFFFF), 4.0);
        band(glow, m, y + 0.051, s0, s1, ro - 0.3 - th * 4.0, ro - 0.3 + th * 4.0, argb(T(120.0 * cut), 0xC8A8FF), argb(T(120.0 * cut), 0xC8A8FF), 4.0);
      }
    }
    ps.popPose();
  }

  /**
   * A cut through space. Frozen, it is a hairline of light hanging in the air. When time flows it opens into a long
   * lens-shaped slit of starry void, rimmed with white light that bleeds violet, then seals itself shut. Drawn in two
   * crossed planes so it reads from any side.
   */
  spaceCut(e, age, ps, buf) {
    const len = e.getRadius();
    const half = len / 2.0;
    const open = age < 1.0 ? 0.0 : easeOut(clamp((age - 1.0) / 3.5, 0.0, 1.0));
    const close = clamp((age - 9.0) / 10.0, 0.0, 1.0);
    // the longer the cut, the wider it gapes (a cut across the arena opens nearly two blocks)
    const width = (0.5 + len * 0.03) * open * (1.0 - close);
    // and the two lips are shoved apart along it, as if the space on either side slipped
    const slide = len * 0.025 * open * (1.0 - close);
    const light = age < 1.0 ? 0.9 : 1.0 - close;
    if (light <= 0.01) {
      return;
    }
    const dense = buf.getBuffer(RenderUtil.vfxTranslucent());
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-e.getYawDeg()));
    ps.mulPose(Axis.ZP.rotationDegrees(e.getArc()));
    const n = 22;
    for (let plane = 0; plane < 2; plane++) {
      if (plane === 1) {
        ps.mulPose(Axis.XP.rotationDegrees(90.0));
      }
      const m = ps.last().pose();
      for (let i = 0; i < n; i++) {
        const x0 = -half + len * i / n;
        const x1 = -half + len * (i + 1) / n;
        const p0 = cutLens(x0 / half);
        const p1 = cutLens(x1 / half);
        const h0 = width * 0.5 * p0;
        const h1 = width * 0.5 * p1;
        if (width > 0.004) {
          const vd = argb(T(240.0 * (1.0 - close)), 0x06030E);
          quad(dense, m, x0, -h0, 0.0, vd, x1, -h1, 0.0, vd, x1, h1, 0.0, vd, x0, h0, 0.0, vd);
        }
        const t0 = 0.025 + 0.04 * p0 * open;
        const t1 = 0.025 + 0.04 * p1 * open;
        const e0 = argb(T(255.0 * light * (0.45 + 0.55 * p0)), 0xFFFFFF);
        const e1 = argb(T(255.0 * light * (0.45 + 0.55 * p1)), 0xFFFFFF);
        // upper lip slid one way, lower lip the other
        const ua = x0 + slide, ub = x1 + slide, la = x0 - slide, lb = x1 - slide;
        quad(glow, m, ua, h0, 0.0, e0, ub, h1, 0.0, e1, ub, h1 + t1, 0.0, e1, ua, h0 + t0, 0.0, e0);
        quad(glow, m, la, -h0 - t0, 0.0, e0, lb, -h1 - t1, 0.0, e1, lb, -h1, 0.0, e1, la, -h0, 0.0, e0);
        const v0 = argb(T(140.0 * light * p0), 0xB48CFF);
        const v1 = argb(T(140.0 * light * p1), 0xB48CFF);
        const vz = argb(0, 0xB48CFF);
        const g0 = 0.28 * p0 + 0.08;
        const g1 = 0.28 * p1 + 0.08;
        quad(glow, m, ua, h0 + t0, 0.0, v0, ub, h1 + t1, 0.0, v1, ub, h1 + t1 + g1, 0.0, vz, ua, h0 + t0 + g0, 0.0, vz);
        quad(glow, m, la, -h0 - t0 - g0, 0.0, vz, lb, -h1 - t1 - g1, 0.0, vz, lb, -h1 - t1, 0.0, v1, la, -h0 - t0, 0.0, v0);
      }
      if (width > 0.05) {
        for (let k = 0; k < 9 + T(len * 0.6); k++) {
          const u = cutHash(k * 7 + plane * 31 + e.getId()) * 2.0 - 1.0;
          const x = u * half * 0.85;
          const y = (cutHash(k * 13 + plane * 17 + e.getId()) * 2.0 - 1.0) * width * 0.35 * cutLens(u);
          diamondXY(glow, m, x, y, 0.035 + 0.03 * cutHash(k + e.getId()), argb(T(230.0 * open * (1.0 - close)), 0xEDE6FF));
        }
      }
    }
    ps.popPose();
  }

  /**
   * A cut in space bent round her along the scythe's path: the same slit of starry void as a straight space cut, its
   * lips white and bleeding violet and slipped apart along it, but curved round a circle and climbing or falling
   * over its length; it waits a few ticks so the rifts open one after another behind the blade.
   */
  reapRift(e, age, ps, buf) {
    const fl = e.getFlag();
    age -= (fl & 15);
    if (age < 0.0) {
      return;
    }
    const rise = ((fl >> 4) & 255) / 50.0 - 2.0;
    const r = e.getRadius();
    const span = e.getArc();
    const len = r * span * Mth.DEG_TO_RAD;
    const open = easeOut(clamp(age / 2.5, 0.0, 1.0));
    const close = clamp((age - 10.0) / 10.0, 0.0, 1.0);
    const light = 1.0 - close;
    if (light <= 0.01) {
      return;
    }
    const width = Math.min(1.5, 0.5 + len * 0.03) * open * (1.0 - close);
    const slideDeg = Math.min(0.5, len * 0.02) * open * (1.0 - close) / r * Mth.RAD_TO_DEG;
    const m = ps.last().pose();
    const n = clamp(T(span / 3.0), 14, 110);
    const mid = e.getYawDeg(), half = span / 2.0;
    // the void first, then everything that shines (two planes: one gapes up and down, the other in and out)
    const dense = buf.getBuffer(RenderUtil.vfxTranslucent());
    if (width > 0.004) {
      const vd = argb(T(240.0 * light), 0x06030E);
      for (let plane = 0; plane < 2; plane++) {
        for (let i = 0; i < n; i++) {
          const u0 = -1.0 + 2.0 * i / n, u1 = -1.0 + 2.0 * (i + 1) / n;
          const h0 = width * 0.5 * cutLens(u0), h1 = width * 0.5 * cutLens(u1);
          slab(dense, m, plane, mid + u0 * half, mid + u1 * half, r, rise * u0, rise * u1, -h0, -h1, h0, h1, vd, vd, vd, vd);
        }
      }
    }
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    for (let plane = 0; plane < 2; plane++) {
      for (let i = 0; i < n; i++) {
        const u0 = -1.0 + 2.0 * i / n, u1 = -1.0 + 2.0 * (i + 1) / n;
        const a0 = mid + u0 * half, a1 = mid + u1 * half;
        const p0 = cutLens(u0), p1 = cutLens(u1);
        const y0 = rise * u0, y1 = rise * u1;
        const h0 = width * 0.5 * p0, h1 = width * 0.5 * p1;
        const t0 = 0.025 + 0.045 * p0 * open, t1 = 0.025 + 0.045 * p1 * open;
        const g0 = 0.3 * p0 + 0.08, g1 = 0.3 * p1 + 0.08;
        const e0 = argb(T(255.0 * light * (0.45 + 0.55 * p0)), 0xFFFFFF);
        const e1 = argb(T(255.0 * light * (0.45 + 0.55 * p1)), 0xFFFFFF);
        const v0 = argb(T(150.0 * light * p0), 0xB48CFF), v1 = argb(T(150.0 * light * p1), 0xB48CFF), vz = argb(0, 0xB48CFF);
        const ua = a0 + slideDeg, ub = a1 + slideDeg, la = a0 - slideDeg, lb = a1 - slideDeg;
        slab(glow, m, plane, ua, ub, r, y0, y1, h0, h1, h0 + t0, h1 + t1, e0, e1, e1, e0);
        slab(glow, m, plane, la, lb, r, y0, y1, -h0 - t0, -h1 - t1, -h0, -h1, e0, e1, e1, e0);
        slab(glow, m, plane, ua, ub, r, y0, y1, h0 + t0, h1 + t1, h0 + t0 + g0, h1 + t1 + g1, v0, v1, vz, vz);
        slab(glow, m, plane, la, lb, r, y0, y1, -h0 - t0 - g0, -h1 - t1 - g1, -h0 - t0, -h1 - t1, vz, vz, v1, v0);
      }
    }
    // stars glinting in the void
    if (width > 0.05) {
      const c = argb(T(230.0 * open * light), 0xEDE6FF);
      for (let k = 0; k < 10 + T(len * 0.5); k++) {
        const u = (cutHash(k * 7 + e.getId()) * 2.0 - 1.0) * 0.88;
        const a = mid + u * half;
        const y = rise * u + (cutHash(k * 13 + e.getId()) * 2.0 - 1.0) * width * 0.35 * cutLens(u);
        const s = 0.035 + 0.035 * cutHash(k + e.getId());
        const x = dx(a) * r, z = dz(a) * r, tx = dx(a + 90.0) * s, tz = dz(a + 90.0) * s;
        quad(glow, m, x, y + s, z, c, x + tx, y, z + tz, c, x, y - s, z, c, x - tx, y, z - tz, c);
      }
    }
  }

  /**
   * Stopped time breaking around someone who tears free: pale glass shards burst outward and tumble, while a ring
   * of violet light races out level with them and another stands upright.
   */
  shatter(e, age, ps, buf) {
    const life = 14.0;
    const f = clamp(age / life, 0.0, 1.0);
    if (f >= 1.0) {
      return;
    }
    const out = easeOut(Math.min(1.0, age / 9.0));
    const dense = buf.getBuffer(RenderUtil.vfxTranslucent());
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    const m = ps.last().pose();
    for (let i = 0; i < 28; i++) {
      const u = cutHash(i * 3 + 1) * 2.0 - 1.0;
      const phi = cutHash(i * 3 + 2) * (Math.PI * 2.0);
      const s = Mth.sqrt(Math.max(0.0, 1.0 - u * u));
      const dist = 0.45 + 3.2 * out * (0.55 + 0.6 * cutHash(i * 3 + 3));
      const cx = s * Mth.cos(phi) * dist;
      const cy = u * dist * 0.8;
      const cz = s * Mth.sin(phi) * dist;
      const size = 0.24 * (1.0 - f) * (0.6 + 0.8 * cutHash(i + 40));
      const spin = age * 0.55 + i;
      const ax = Mth.cos(spin) * size, ay = Mth.sin(spin * 0.7) * size * 0.5, az = Mth.sin(spin) * size;
      const bx = -Mth.sin(spin) * size * 0.6, by = size * 0.8, bz = Mth.cos(spin) * size * 0.6;
      const x0 = cx + ax, y0 = cy + ay, z0 = cz + az;
      const x1 = cx - ax * 0.5 + bx, y1 = cy - ay * 0.5 + by, z1 = cz - az * 0.5 + bz;
      const x2 = cx - ax * 0.5 - bx * 0.8, y2 = cy - ay * 0.5 - by * 0.8, z2 = cz - az * 0.5 - bz * 0.8;
      const pane = argb(T(150.0 * (1.0 - f)), 0xD8DCF0);
      quad(dense, m, x0, y0, z0, pane, x1, y1, z1, pane, x2, y2, z2, pane, x2, y2, z2, pane);
      const edge = argb(T(200.0 * (1.0 - f)), 0xFFFFFF);
      quad(glow, m, x0, y0, z0, edge, x1, y1, z1, argb(0, 0xFFFFFF), x2, y2, z2, argb(0, 0xFFFFFF), x2, y2, z2, argb(0, 0xFFFFFF));
    }
    const rr = 0.6 + 4.2 * out;
    const rc = argb(T(210.0 * (1.0 - f)), 0xC8A8FF);
    band(glow, m, 0.0, 0.0, 360.0, rr - 0.14, rr, argb(0, 0xC8A8FF), rc, 6.0);
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-e.getYawDeg()));
    bandXY(glow, ps.last().pose(), 0.0, 0.0, 360.0, rr * 0.8 - 0.12, rr * 0.8, argb(0, 0xFFE7A8), argb(T(170.0 * (1.0 - f)), 0xFFE7A8), 6.0);
    ps.popPose();
  }

  spin(e, age, ps, buf) {
    const turnT = 8.0;
    const fadeT = 8.0;
    const p = easeOut(clamp(age / turnT, 0.0, 1.0));
    const fade = 1.0 - clamp((age - turnT) / fadeT, 0.0, 1.0);
    const radius = e.getRadius();
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    const dense = buf.getBuffer(RenderUtil.vfxTranslucent());
    const m = ps.last().pose();
    const pillar = 1.0 - clamp(age / 12.0, 0.0, 1.0);
    if (pillar > 0.0) {
      const w = 0.7 * pillar + 0.1;
      const h = 6.0;
      const base = argb(T(220.0 * pillar), 16773320);
      const top = argb(0, 16773320);
      quad(glow, m, -w, 0.0, 0.0, base, w, 0.0, 0.0, base, w * 0.3, h, 0.0, top, -w * 0.3, h, 0.0, top);
      quad(glow, m, 0.0, 0.0, -w, base, 0.0, 0.0, w, base, 0.0, h, w * 0.3, top, 0.0, h, -w * 0.3, top);
    }

    for (let k = 0; k < 2; k++) {
      const t = clamp((age - k * 3.0) / 11.0, 0.0, 1.0);
      if (!(t <= 0.0) && !(t >= 1.0)) {
        const rr = radius * (0.9 + 0.8 * easeOut(t));
        const col = argb(T(220.0 * (1.0 - t)), k === 0 ? 16769184 : 11832575);
        band(glow, m, 0.08 + k * 0.01, 0.0, 360.0, rr - 0.35, rr, argb(0, 16769184), col, 6.0);
      }
    }

    if (!(fade <= 0.0)) {
      const head = e.getYawDeg() + p * 720.0;
      ps.pushPose();
      ps.translate(0.0, 0.95, 0.0);
      const mm = ps.last().pose();
      const n = 60;
      const trail = 300.0;

      for (let i = 0; i < n; i++) {
        const t0 = i / n;
        const t1 = (i + 1) / n;
        const a0 = head - trail + trail * t0;
        const a1 = head - trail + trail * t1;
        const k0 = Math.pow(t0, 1.5) * fade;
        const k1 = Math.pow(t1, 1.5) * fade;
        layer(dense, mm, a0, a1, radius + 0.45, 2.6, 0.85, 0.85, k0 * 0.6, k1 * 0.6, 0x3A1470, 0x12052A);
        layer(glow, mm, a0, a1, radius + 0.35, 2.2, 0.8, 0.8, k0 * 0.75, k1 * 0.75, 11832575, 5913800);
        crescentSlice(glow, mm, a0, a1, radius, 0.75, 0.75, Math.min(1.0, k0 * 1.15), Math.min(1.0, k1 * 1.15), 1.5);
        layer(glow, mm, a0, a1, radius - 0.02, 0.6, 0.75, 0.75, k0 * 0.55, k1 * 0.55, 0xFFFFFF, 0xFFE9A8);
      }

      // once the turn completes, a razor ring of light hangs where the blade passed
      const ring = p >= 0.98 ? 1.0 - clamp((age - turnT) / 6.0, 0.0, 1.0) : 0.0;
      if (ring > 0.0) {
        const th = 0.08 * ring + 0.02;
        band(glow, mm, 0.0, 0.0, 360.0, radius - th, radius + th, argb(T(255.0 * ring), 0xFFFFFF), argb(T(255.0 * ring), 0xFFFFFF), 4.0);
        band(glow, mm, 0.001, 0.0, 360.0, radius - th * 3.5, radius + th * 3.5, argb(T(110.0 * ring), 0xC8A8FF), argb(T(110.0 * ring), 0xC8A8FF), 4.0);
      }

      ps.popPose();
    }
  }

  dome(e, partialTick, ps, buf) {
    const env = this._env(e);
    const now = env.nanoTime ? env.nanoTime() : 0;
    const t = (now - e.clientBorn) / 1.0e9;
    const radius = e.getRadius();
    const grow = clamp(t / 0.55, 0.0, 1.0);
    let r = radius * easeOut(grow);
    let alpha = grow < 1.0 ? 1.0 : 0.3 + 0.7 * Math.exp(-(t - 0.55) * 3.0);
    // Java tests clientRelease > 0L (System.nanoTime() is never 0); the simulated clock can be 0, so test >= 0.
    const released = e.clientRelease >= 0;
    if (released) {
      if (!e.clientReleaseFired) {
        e.clientReleaseFired = true;
        shakeAt(env, e.position(), 0.6, radius + 8.0);
      }

      const k = clamp((now - e.clientRelease) / 1.0e9 / 0.45, 0.0, 1.0);
      r *= 1.0 - k * k;
      alpha = Math.max(alpha, 0.85);
    }

    if (!(r < 0.1)) {
      const cam = env.camera ? env.camera.getPosition() : e.getPosition(partialTick);
      const pos = e.getPosition(partialTick);
      const m = ps.last().pose();
      const trans = buf.getBuffer(RenderUtil.vfxTranslucent());
      const lon = 36;
      const lat = 18;

      for (let i = 0; i < lat; i++) {
        const th0 = Math.PI * i / lat;
        const th1 = Math.PI * (i + 1) / lat;

        for (let j = 0; j < lon; j++) {
          const ph0 = (Math.PI * 2) * j / lon;
          const ph1 = (Math.PI * 2) * (j + 1) / lon;
          shellVertexQuad(trans, m, pos, cam, r, alpha, th0, th1, ph0, ph1, 11839743, 110.0);
        }
      }

      const glow = buf.getBuffer(RenderUtil.vfxGlow());
      const hw = 0.05 / Math.max(1.0, r) + 0.003;

      for (let k = 0; k < 12; k++) {
        const ph = (Math.PI * 2) * k / 12.0;

        for (let i = 0; i < lat; i++) {
          const th0 = Math.PI * i / lat;
          const th1 = Math.PI * (i + 1) / lat;
          ribQuad(glow, m, r, th0, th1, ph - hw, ph + hw, argb(T((k % 3 === 0 ? 120 : 70) * alpha), 14866687));
        }
      }

      for (let j = 0; j < lon; j++) {
        const ph0 = (Math.PI * 2) * j / lon;
        const ph1 = (Math.PI * 2) * (j + 1) / lon;
        ribQuad(glow, m, r, (Math.PI / 2) - hw, (Math.PI / 2) + hw, ph0, ph1, argb(T(110.0 * alpha), 16770984));
      }

      if (grow < 1.0 || released) {
        const floorY = -0.95;
        const floorR = Math.sqrt(Math.max(0.0, r * r - floorY * floorY));
        const k = released ? 0.8 : 1.0 - grow * 0.3;
        band(glow, m, floorY, 0.0, 360.0, Math.max(0.0, floorR - 1.4), floorR, argb(0, 16770984), argb(T(230.0 * k), 16773840), 3.0);

        for (let s = 0; s < 12; s++) {
          spoke(glow, m, floorY + 0.01, s * 30.0, Math.max(0.0, floorR - 0.9), floorR + 0.3, 0.12, argb(T(230.0 * k), 16777215));
        }
      }
    }
  }

  sigil(e, age, ps, buf) {
    const life = e.getLife();
    const pop = easeOutBack(clamp(age / 9.0, 0.0, 1.0));
    const out = clamp((life - age) / 10.0, 0.0, 1.0);
    const alpha = Math.min(clamp(age / 6.0, 0.0, 1.0), out);
    this.drawSigil(e.getYawDeg(), e.getRadius() * pop, alpha, age, ps, buf);
  }

  /**
   * Starpower spent: the sigil snaps open in front of the player (in three ticks, not nine), spins fast and is gone
   * by the end of the parry window; a ring of light runs out over the ground at their feet. Their own first-person
   * view skips it — their screen has its own burst.
   */
  stance(e, age, ps, buf) {
    const env = this._env(e);
    const player = env.player;
    if (player != null && e.getFlag() === player.getId() && isFirstPerson(env)) {
      return;
    }
    const life = Math.max(4.0, e.getLife());
    const pop = easeOutBack(clamp(age / 3.0, 0.0, 1.0));
    const a = Math.min(clamp(age / 1.5, 0.0, 1.0), clamp((life - age) / 5.0, 0.0, 1.0));
    if (a <= 0.0) {
      return;
    }
    this.drawSigil(e.getYawDeg(), e.getRadius() * pop, a, age * 4.0, ps, buf);
    // the ring along the ground, centred on the player (0.75 behind the sigil, at their feet)
    const t = clamp(age / life, 0.0, 1.0);
    const r = 0.45 + 1.9 * easeOut(t);
    const ga = (1.0 - t) * (1.0 - t);
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-e.getYawDeg()));
    ps.translate(0.0, -1.0, -0.75);
    ps.mulPose(Axis.XP.rotationDegrees(90.0));
    const m = ps.last().pose();
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    const parry = e.getArc() === 2.0; // ChronoGauge.USE_PARRY
    const gold = 16770984, violet = 11832575;
    bandXY(glow, m, 0.0, 0.0, 360.0, r * 0.86, r, argb(0, parry ? violet : gold), argb(T(210.0 * ga), parry ? violet : gold), 6.0);
    bandXY(glow, m, 0.0, 0.0, 360.0, r, r * 1.05, argb(T(240.0 * ga), 16777215), argb(0, 16777215), 6.0);
    ps.popPose();
  }

  drawSigil(yawDeg, radius, alpha, t, ps, buf) {
    if (!(alpha <= 0.0)) {
      const r = radius;
      ps.pushPose();
      ps.mulPose(Axis.YP.rotationDegrees(-yawDeg));
      const m = ps.last().pose();
      ps.pushPose();
      ps.mulPose(Axis.ZP.rotationDegrees(t * 0.6));
      const face = buf.getBuffer(RenderUtil.vfxTranslucent(SIGIL_FACE));
      RenderUtil.quadXY(face, ps.last(), -r, -r, r, r, 0.0, 0.0, 0.0, 1.0, 1.0, FULL_BRIGHT, T(235.0 * alpha));
      const faceGlow = buf.getBuffer(RenderUtil.vfxGlow(SIGIL_FACE));
      const r2 = r * 1.04;
      RenderUtil.quadXY(faceGlow, ps.last(), -r2, -r2, r2, r2, -0.01, 0.0, 0.0, 1.0, 1.0, FULL_BRIGHT, T(135.0 * alpha));
      ps.popPose();
      const g = buf.getBuffer(RenderUtil.vfxGlow());
      bandXY(g, m, 0.02, 0.0, 360.0, r * 1.08, r * 1.12, argb(T(220.0 * alpha), 16770984), argb(T(220.0 * alpha), 16770984), 4.0);
      bandXY(g, m, 0.02, 0.0, 360.0, r * 1.22, r * 1.24, argb(T(150.0 * alpha), 11832575), argb(T(150.0 * alpha), 11832575), 4.0);

      for (let i = 0; i < 60; i++) {
        const ang = i * 6.0 + t * 1.5;
        spokeXY(g, m, 0.025, ang, r * 1.12, r * (i % 5 === 0 ? 1.21 : 1.17), r * 0.006, argb(T(200.0 * alpha), 16773320));
      }

      for (let i = 0; i < 12; i++) {
        const ang = i * 30.0 - t * 0.8;
        diamondXY(
          g,
          m,
          Mth.sin(ang * (Math.PI / 180.0)) * r * 1.32,
          Mth.cos(ang * (Math.PI / 180.0)) * r * 1.32,
          r * 0.05,
          argb(T(220.0 * alpha), i % 3 === 0 ? 16777215 : 16765562),
        );
      }

      for (let i = 0; i < 16; i++) {
        const ang = i * 22.5 + t * 0.4;
        const len = r * (1.6 + 0.4 * Mth.sin(t * 0.2 + i));
        spokeXYGrad(g, m, -0.02, ang, r * 1.0, len, r * 0.05, argb(T(90.0 * alpha), 16770984));
      }

      spokeXY(g, m, 0.03, t * 24.0, -r * 0.08, r * 0.82, r * 0.018, argb(T(255.0 * alpha), 16777215));
      spokeXY(g, m, 0.03, t * 2.0 + 90.0, -r * 0.06, r * 0.55, r * 0.03, argb(T(255.0 * alpha), 16770984));
      diamondXY(g, m, 0.0, 0.0, r * 0.06, argb(T(255.0 * alpha), 8378623));
      ps.popPose();
    }
  }

  beam(e, age, ps, buf) {
    const life = Math.max(2.0, e.getLife());
    const grow = clamp(age / 2.0, 0.0, 1.0);
    const fade = 1.0 - clamp((age - 2.0) / (life - 2.0), 0.0, 1.0);
    if (!(fade <= 0.0)) {
      const ex = e.getYawDeg() * grow;
      const ey = e.getArc() * grow;
      const ez = e.getRadius() * grow;
      const len = Mth.sqrt(ex * ex + ey * ey + ez * ez);
      if (!(len < 0.001)) {
        const fx = ex / len;
        const fy = ey / len;
        const fz = ez / len;
        let sx;
        let sy;
        let sz;
        if (Math.abs(fy) < 0.9) {
          sx = fz;
          sy = 0.0;
          sz = -fx;
        } else {
          sx = 1.0;
          sy = 0.0;
          sz = 0.0;
        }

        const sl = Mth.sqrt(sx * sx + sy * sy + sz * sz);
        sx /= sl;
        sy /= sl;
        sz /= sl;
        // second side vector: forward x side
        const ux = fy * sz - fz * sy;
        const uy = fz * sx - fx * sz;
        const uz = fx * sy - fy * sx;
        const m = ps.last().pose();
        const glow = buf.getBuffer(RenderUtil.vfxGlow());

        for (let layerIdx = 0; layerIdx < 2; layerIdx++) {
          const w = layerIdx === 0 ? 0.16 : 0.05;
          const core = argb(T((layerIdx === 0 ? 110 : 255) * fade), layerIdx === 0 ? 16762976 : 16777215);
          const clear = argb(0, 16762976);

          for (let side = 0; side < 2; side++) {
            const px = side === 0 ? sx : ux;
            const py = side === 0 ? sy : uy;
            const pz = side === 0 ? sz : uz;
            quad(
              glow,
              m,
              -px * w,
              -py * w,
              -pz * w,
              clear,
              px * w * 0.0,
              0.0,
              0.0,
              core,
              ex,
              ey,
              ez,
              core,
              ex - px * w,
              ey - py * w,
              ez - pz * w,
              clear,
            );
            quad(
              glow,
              m,
              0.0,
              0.0,
              0.0,
              core,
              px * w,
              py * w,
              pz * w,
              clear,
              ex + px * w,
              ey + py * w,
              ez + pz * w,
              clear,
              ex,
              ey,
              ez,
              core,
            );
          }
        }

        ps.pushPose();
        ps.translate(ex, ey, ez);
        ps.mulPose(cameraOrientation(this._env(e)));
        const s = 0.35 * fade;
        const mm = ps.last().pose();
        const white = argb(T(255.0 * fade), 16777215);
        quad(glow, mm, -s, 0.0, 0.0, argb(0, 16777215), 0.0, s, 0.0, white, s, 0.0, 0.0, argb(0, 16777215), 0.0, -s, 0.0, white);
        ps.popPose();
      }
    }
  }

  flash(e, age, ps, buf) {
    const life = Math.max(4.0, e.getLife());
    const t = clamp(age / life, 0.0, 1.0);
    const k = (1.0 - t) * (1.0 - t);
    if (!(k <= 0.0)) {
      const r = e.getRadius() * easeOut(clamp(age / 5.0, 0.0, 1.0));
      const glow = buf.getBuffer(RenderUtil.vfxGlow());
      ps.pushPose();
      ps.mulPose(cameraOrientation(this._env(e)));
      const m = ps.last().pose();
      const core = r * 0.9 * (1.0 - t * 0.5);
      const white = argb(T(240.0 * k), 16777215);
      const clear = argb(0, 16773320);

      for (let i = 0; i < 8; i++) {
        const a0 = i * 45.0 * (Math.PI / 180.0);
        const a1 = (i + 1) * 45.0 * (Math.PI / 180.0);
        quad(
          glow,
          m,
          0.0,
          0.0,
          0.0,
          white,
          Mth.cos(a0) * core,
          Mth.sin(a0) * core,
          0.0,
          clear,
          Mth.cos(a1) * core,
          Mth.sin(a1) * core,
          0.0,
          clear,
          0.0,
          0.0,
          0.0,
          white,
        );
      }

      const rayLen = r * 2.2;

      for (let i = 0; i < 4; i++) {
        const ang = (i * 90.0 + 45.0 * (i % 2)) * (Math.PI / 180.0) + t;
        const hw = r * 0.08;
        const c = Mth.cos(ang);
        const s = Mth.sin(ang);
        quad(
          glow,
          m,
          -s * hw,
          c * hw,
          0.0,
          white,
          c * rayLen,
          s * rayLen,
          0.0,
          clear,
          s * hw,
          -c * hw,
          0.0,
          white,
          0.0,
          0.0,
          0.0,
          white,
        );
      }

      ps.popPose();

      for (let i = 0; i < 3; i++) {
        ps.pushPose();
        ps.mulPose(Axis.XP.rotationDegrees(i * 60.0 + 20.0));
        ps.mulPose(Axis.ZP.rotationDegrees(i * 37.0));
        const rr = r * (1.2 + 0.5 * i);
        band(
          glow,
          ps.last().pose(),
          0.0,
          0.0,
          360.0,
          rr * 0.92,
          rr,
          argb(0, 16770984),
          argb(T(220.0 * k), i === 1 ? 11832575 : 16770984),
          6.0,
        );
        ps.popPose();
      }
    }
  }

  /**
   * The arena's wall of light: a ring of light rising from the floor, faint where you look through it,
   * with twelve brighter hour ribs and bands of light drifting upward. Rises when the arena opens,
   * sinks when it closes.
   */
  arenaWall(e, age, ps, buffers) {
    const env = this._env(e);
    const r = e.getRadius();
    let rise = clamp(age / 24.0, 0.0, 1.0);
    rise = 1.0 - (1.0 - rise) * (1.0 - rise) * (1.0 - rise);
    // Java tests clientRelease > 0L; see dome()
    if (e.clientRelease >= 0) {
      const now = env.nanoTime ? env.nanoTime() : 0;
      const k = clamp((now - e.clientRelease) / 1.0e9 / 0.6, 0.0, 1.0);
      rise *= 1.0 - k;
    }
    if (rise <= 0.01) {
      return;
    }
    const h = 12.0 * rise;
    const m = ps.last().pose();
    const segs = 120;
    // a tinted veil, so the wall reads as a wall even against a bright sky
    const veil = buffers.getBuffer(RenderUtil.vfxTranslucent());
    const veilBase = argb(T(95.0 * rise), 0x6A4FC8);
    const veilTop = argb(T(30.0 * rise), 0x8C6CFF);
    for (let i = 0; i < segs; i++) {
      const a0 = 360.0 * i / segs, a1 = 360.0 * (i + 1) / segs;
      const rr = r + 0.03;
      quad(veil, m, dx(a0) * rr, 0.0, dz(a0) * rr, veilBase, dx(a1) * rr, 0.0, dz(a1) * rr, veilBase,
        dx(a1) * rr, h, dz(a1) * rr, veilTop, dx(a0) * rr, h, dz(a0) * rr, veilTop);
    }
    const vc = buffers.getBuffer(RenderUtil.vfxGlow());
    const pulse = 0.85 + 0.15 * Mth.sin(age * 0.08);
    const base = argb(T(185.0 * rise * pulse), 0xFFD27A);
    const top = argb(T(45.0 * rise), 0xB48CFF);
    for (let i = 0; i < segs; i++) {
      const a0 = 360.0 * i / segs, a1 = 360.0 * (i + 1) / segs;
      const x0 = dx(a0) * r, z0 = dz(a0) * r, x1 = dx(a1) * r, z1 = dz(a1) * r;
      quad(vc, m, x0, 0.0, z0, base, x1, 0.0, z1, base, x1, h, z1, top, x0, h, z0, top);
    }
    // bands of light drifting upward
    for (let b = 0; b < 5; b++) {
      const y = (age * 0.06 + b * 2.4) % 12.0;
      if (y > h) continue;
      const f = 1.0 - y / 12.0;
      const col = argb(T(225.0 * f * rise), 0xFFF0C8);
      for (let i = 0; i < segs; i++) {
        const a0 = 360.0 * i / segs, a1 = 360.0 * (i + 1) / segs;
        const rr = r - 0.02;
        quad(vc, m, dx(a0) * rr, y, dz(a0) * rr, col, dx(a1) * rr, y, dz(a1) * rr, col,
          dx(a1) * rr, y + 0.2, dz(a1) * rr, col, dx(a0) * rr, y + 0.2, dz(a0) * rr, col);
      }
    }
    // a rim of light along its top edge
    const rim = argb(T(150.0 * rise), 0xD8C8FF);
    for (let i = 0; i < segs; i++) {
      const a0 = 360.0 * i / segs, a1 = 360.0 * (i + 1) / segs;
      const rr = r - 0.03;
      quad(vc, m, dx(a0) * rr, h - 0.15, dz(a0) * rr, rim, dx(a1) * rr, h - 0.15, dz(a1) * rr, rim,
        dx(a1) * rr, h, dz(a1) * rr, argb(0, 0xD8C8FF), dx(a0) * rr, h, dz(a0) * rr, argb(0, 0xD8C8FF));
    }
    // twelve hour ribs
    for (let k = 0; k < 12; k++) {
      const a = k * 30.0;
      const w = (k % 3 === 0 ? 0.75 : 0.45) / r * Mth.RAD_TO_DEG;
      const rib = argb(T((k % 3 === 0 ? 255.0 : 190.0) * rise), 0xFFE7A8);
      const ribTop = argb(T(40.0 * rise), 0xFFE7A8);
      const rr = r - 0.04;
      quad(vc, m, dx(a - w) * rr, 0.0, dz(a - w) * rr, rib, dx(a + w) * rr, 0.0, dz(a + w) * rr, rib,
        dx(a + w) * rr, h * 1.15, dz(a + w) * rr, ribTop, dx(a - w) * rr, h * 1.15, dz(a - w) * rr, ribTop);
    }
    // glowing seam along the floor
    band(vc, m, 0.06, 0.0, 360.0, r - 0.8, r, argb(0, 0xFFD27A), argb(T(255.0 * rise), 0xFFF0C8), 3.0);
  }
}

// ------------------------------------------------------------------ module helpers (private statics in Java)

/** ClientShake.addAt(pos, strength, radius). */
function shakeAt(env, pos, strength, radius) {
  if (env && typeof env.shake === 'function') env.shake(strength, pos, radius);
}

/** mc.options.getCameraType().isFirstPerson(); the viewer's free camera is never the player's first-person view. */
function isFirstPerson(env) {
  return !!(env && typeof env.isFirstPerson === 'function' && env.isFirstPerson());
}

/** EntityRenderDispatcher.cameraOrientation() == Camera.rotation() (1.21: rotationYXZ(PI - yRot, -xRot, 0)). */
function cameraOrientation(env) {
  const cam = env && env.camera;
  const yRot = cam ? cam.getYRot() : 0.0;
  const xRot = cam ? cam.getXRot() : 0.0;
  return Quaternionf.rotationYXZ(Math.PI - yRot * DEG, -xRot * DEG, 0.0);
}

/** A textured quad in the XY plane (y up), u/v from the top-left. */
function texQuad(c, m, x0, y0, x1, y1, z, u0, v0, u1, v1, rgb, a) {
  texV(c, m, x0, y1, z, u0, v0, rgb, a);
  texV(c, m, x0, y0, z, u0, v1, rgb, a);
  texV(c, m, x1, y0, z, u1, v1, rgb, a);
  texV(c, m, x1, y1, z, u1, v0, rgb, a);
}

/** One of the clock's hand sprites, pivoting on the centre, pointing {@code deg} clockwise from XII. */
function handSprite(c, m, spr, deg, scale, z, rgb, a) {
  const w = spr[2] * scale, h = spr[3] * scale, piv = spr[4] * scale;
  const t = deg * Mth.DEG_TO_RAD;
  const ux = Mth.sin(t), uy = Mth.cos(t), rx = Mth.cos(t), ry = -Mth.sin(t);
  const u0 = spr[0] / 256.0, v0 = spr[1] / 256.0, u1 = (spr[0] + spr[2]) / 256.0, v1 = (spr[1] + spr[3]) / 256.0;
  const p = [[-w / 2.0, piv], [-w / 2.0, piv - h], [w / 2.0, piv - h], [w / 2.0, piv]];
  const uvs = [[u0, v0], [u0, v1], [u1, v1], [u1, v0]];
  for (let i = 0; i < 4; i++) {
    const x = rx * p[i][0] + ux * p[i][1], y = ry * p[i][0] + uy * p[i][1];
    texV(c, m, x, y, z, uvs[i][0], uvs[i][1], rgb, a);
  }
}

function texV(c, m, x, y, z, u, v, rgb, a) {
  c.addVertex(m, x, y, z)
    .setColor((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, clamp(a, 0, 255))
    .setUv(u, v)
    .setOverlay(655360)
    .setLight(FULL_BRIGHT)
    .setNormal(0.0, 0.0, 1.0);
}

/**
 * One piece of a strip bent round a circle, from angle a0 to a1 at radius r and heights y0, y1: plane 0 spreads it
 * up and down by the given offsets, plane 1 in and out. Corners: (a0, lo0), (a1, lo1), (a1, hi1), (a0, hi0).
 */
function slab(vc, m, plane, a0, a1, r, y0, y1, lo0, lo1, hi0, hi1, c0, c1, c2, c3) {
  const x0 = dx(a0), z0 = dz(a0), x1 = dx(a1), z1 = dz(a1);
  if (plane === 0) {
    quad(vc, m, x0 * r, y0 + lo0, z0 * r, c0, x1 * r, y1 + lo1, z1 * r, c1, x1 * r, y1 + hi1, z1 * r, c2, x0 * r, y0 + hi0, z0 * r, c3);
  } else {
    quad(vc, m, x0 * (r + lo0), y0, z0 * (r + lo0), c0, x1 * (r + lo1), y1, z1 * (r + lo1), c1,
      x1 * (r + hi1), y1, z1 * (r + hi1), c2, x0 * (r + hi0), y0, z0 * (r + hi0), c3);
  }
}

function cutLens(u) {
  return Math.pow(Math.max(0.0, 1.0 - u * u), 0.6);
}

function cutHash(v) {
  let h = Math.imul(v | 0, 0x27d4eb2d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b | 0);
  h ^= h >>> 13;
  return (h & 0xFFFF) / 65535.0;
}

/** A four-pointed star of light lying in the slash plane, with a soft halo. */
function star(vc, m, x, z, size, core, halo) {
  const l = size;
  const w = size * 0.13;
  const clear = core & 0xFFFFFF;
  quad(vc, m, x - l, 0.0, z, clear, x, 0.0, z - w, core, x + l, 0.0, z, clear, x, 0.0, z + w, core);
  quad(vc, m, x, 0.0, z - l, clear, x + w, 0.0, z, core, x, 0.0, z + l, clear, x - w, 0.0, z, core);
  quad(vc, m, x, -l * 0.8, 0.0 + z, clear, x + w, 0.0, z, core, x, l * 0.8, z, clear, x - w, 0.0, z, core);
  diamond(vc, m, x, z, size * 0.4, halo);
}

function crescentSlice(vc, m, a0, a1, r, w0, w1, al0, al1, depth) {
  layer(vc, m, a0, a1, r, depth, w0, w1, al0 * 0.8, al1 * 0.8, 16771512, 16752704);
  layer(vc, m, a0, a1, r, depth * 0.4, w0, w1, al0 * 0.7, al1 * 0.7, 16762976, 16762976);
  const ro = r + 0.05;
  const ri = r - 0.07;
  quad(
    vc,
    m,
    dx(a0) * ro,
    0.0,
    dz(a0) * ro,
    argb(T(255.0 * al0), 16777215),
    dx(a1) * ro,
    0.0,
    dz(a1) * ro,
    argb(T(255.0 * al1), 16777215),
    dx(a1) * ri,
    0.0,
    dz(a1) * ri,
    argb(T(255.0 * al1), 16777215),
    dx(a0) * ri,
    0.0,
    dz(a0) * ri,
    argb(T(255.0 * al0), 16777215),
  );
}

function layer(vc, m, a0, a1, r, depth, w0, w1, al0, al1, cOuter, cInner) {
  const in0 = r - depth * w0;
  const in1 = r - depth * w1;
  quad(
    vc,
    m,
    dx(a0) * r,
    0.0,
    dz(a0) * r,
    argb(T(255.0 * al0), cOuter),
    dx(a1) * r,
    0.0,
    dz(a1) * r,
    argb(T(255.0 * al1), cOuter),
    dx(a1) * in1,
    0.0,
    dz(a1) * in1,
    argb(0, cInner),
    dx(a0) * in0,
    0.0,
    dz(a0) * in0,
    argb(0, cInner),
  );
}

function width(t) {
  return Math.pow(Math.sin(Math.PI * t), 0.7);
}

function shellVertexQuad(vc, m, pos, cam, r, alpha, th0, th1, ph0, ph1, rgb, maxA) {
  const p0 = sph(th0, ph0);
  const p1 = sph(th0, ph1);
  const p2 = sph(th1, ph1);
  const p3 = sph(th1, ph0);
  const c0 = shellCol(p0, pos, cam, r, alpha, rgb, maxA);
  const c1 = shellCol(p1, pos, cam, r, alpha, rgb, maxA);
  const c2 = shellCol(p2, pos, cam, r, alpha, rgb, maxA);
  const c3 = shellCol(p3, pos, cam, r, alpha, rgb, maxA);
  if (((c0 >>> 24) | (c1 >>> 24) | (c2 >>> 24) | (c3 >>> 24)) > 2) {
    quad(
      vc,
      m,
      p0[0] * r,
      p0[1] * r,
      p0[2] * r,
      c0,
      p1[0] * r,
      p1[1] * r,
      p1[2] * r,
      c1,
      p2[0] * r,
      p2[1] * r,
      p2[2] * r,
      c2,
      p3[0] * r,
      p3[1] * r,
      p3[2] * r,
      c3,
    );
  }
}

function ribQuad(vc, m, r, th0, th1, ph0, ph1, c) {
  const p0 = sph(th0, ph0);
  const p1 = sph(th0, ph1);
  const p2 = sph(th1, ph1);
  const p3 = sph(th1, ph0);
  const rr = r * 1.002;
  quad(
    vc,
    m,
    p0[0] * rr,
    p0[1] * rr,
    p0[2] * rr,
    c,
    p1[0] * rr,
    p1[1] * rr,
    p1[2] * rr,
    c,
    p2[0] * rr,
    p2[1] * rr,
    p2[2] * rr,
    c,
    p3[0] * rr,
    p3[1] * rr,
    p3[2] * rr,
    c,
  );
}

function sph(theta, phi) {
  const s = Mth.sin(theta);
  return [s * Mth.cos(phi), Mth.cos(theta), s * Mth.sin(phi)];
}

/** Shell vertex colour: faint where you look straight through the dome, bright along its silhouette. */
function shellCol(dir, pos, cam, r, alpha, rgb, maxA) {
  const vx = pos.x + dir[0] * r - cam.x;
  const vy = pos.y + dir[1] * r - cam.y;
  const vz = pos.z + dir[2] * r - cam.z;
  const d = Math.sqrt(vx * vx + vy * vy + vz * vz);
  const facing = d < 1.0e-4 ? 1.0 : Math.abs((dir[0] * vx + dir[1] * vy + dir[2] * vz) / d);
  const g = 1.0 - facing;
  return argb(T(maxA * g * g * g * g * alpha), rgb);
}

function dx(deg) {
  return -Mth.sin(deg * (Math.PI / 180.0));
}

function dz(deg) {
  return Mth.cos(deg * (Math.PI / 180.0));
}

function argb(a, rgb) {
  return (clamp(a, 0, 255) << 24) | (rgb & 16777215);
}

function v(vc, m, x, y, z, c) {
  RenderUtil.v(vc, m, x, y, z, c);
}

function quad(vc, m, x0, y0, z0, c0, x1, y1, z1, c1, x2, y2, z2, c2, x3, y3, z3, c3) {
  v(vc, m, x0, y0, z0, c0);
  v(vc, m, x1, y1, z1, c1);
  v(vc, m, x2, y2, z2, c2);
  v(vc, m, x3, y3, z3, c3);
}

function band(vc, m, y, a0, a1, ri, ro, ci, co, step) {
  const n = Math.max(1, T(Math.ceil(Math.abs(a1 - a0) / step)));

  for (let i = 0; i < n; i++) {
    const b0 = a0 + (a1 - a0) * i / n;
    const b1 = a0 + (a1 - a0) * (i + 1) / n;
    quad(
      vc,
      m,
      dx(b0) * ri,
      y,
      dz(b0) * ri,
      ci,
      dx(b0) * ro,
      y,
      dz(b0) * ro,
      co,
      dx(b1) * ro,
      y,
      dz(b1) * ro,
      co,
      dx(b1) * ri,
      y,
      dz(b1) * ri,
      ci,
    );
  }
}

function spoke(vc, m, y, ang, r0, r1, w, c) {
  const px = dz(ang) * w;
  const pz = -dx(ang) * w;
  const x0 = dx(ang) * r0;
  const z0 = dz(ang) * r0;
  const x1 = dx(ang) * r1;
  const z1 = dz(ang) * r1;
  quad(
    vc,
    m,
    x0 - px,
    y,
    z0 - pz,
    c,
    x1 - px,
    y,
    z1 - pz,
    c,
    x1 + px,
    y,
    z1 + pz,
    c,
    x0 + px,
    y,
    z0 + pz,
    c,
  );
}

function diamond(vc, m, x, z, s, c) {
  quad(vc, m, x - s, 0.0, z, c, x, 0.0, z - s, c, x + s, 0.0, z, c, x, 0.0, z + s, c);
}

function bandXY(vc, m, z, a0, a1, ri, ro, ci, co, step) {
  const n = Math.max(1, T(Math.ceil(Math.abs(a1 - a0) / step)));

  for (let i = 0; i < n; i++) {
    const b0 = (a0 + (a1 - a0) * i / n) * (Math.PI / 180.0);
    const b1 = (a0 + (a1 - a0) * (i + 1) / n) * (Math.PI / 180.0);
    quad(
      vc,
      m,
      Mth.sin(b0) * ri,
      Mth.cos(b0) * ri,
      z,
      ci,
      Mth.sin(b0) * ro,
      Mth.cos(b0) * ro,
      z,
      co,
      Mth.sin(b1) * ro,
      Mth.cos(b1) * ro,
      z,
      co,
      Mth.sin(b1) * ri,
      Mth.cos(b1) * ri,
      z,
      ci,
    );
  }
}

function spokeXY(vc, m, z, ang, r0, r1, w, c) {
  const a = ang * (Math.PI / 180.0);
  const s = Mth.sin(a);
  const co = Mth.cos(a);
  const px = co * w;
  const py = -s * w;
  quad(
    vc,
    m,
    s * r0 - px,
    co * r0 - py,
    z,
    c,
    s * r1 - px,
    co * r1 - py,
    z,
    c,
    s * r1 + px,
    co * r1 + py,
    z,
    c,
    s * r0 + px,
    co * r0 + py,
    z,
    c,
  );
}

function spokeXYGrad(vc, m, z, ang, r0, r1, w, c) {
  const a = ang * (Math.PI / 180.0);
  const s = Mth.sin(a);
  const co = Mth.cos(a);
  const px = co * w;
  const py = -s * w;
  const clear = c & 16777215;
  quad(
    vc,
    m,
    s * r0 - px,
    co * r0 - py,
    z,
    c,
    s * r1 - px * 2.0,
    co * r1 - py * 2.0,
    z,
    clear,
    s * r1 + px * 2.0,
    co * r1 + py * 2.0,
    z,
    clear,
    s * r0 + px,
    co * r0 + py,
    z,
    c,
  );
}

function diamondXY(vc, m, x, y, s, c) {
  quad(vc, m, x - s, y, 0.03, c, x, y + s, 0.03, c, x + s, y, 0.03, c, x, y - s, 0.03, c);
}

function easeOut(t) {
  const u = 1.0 - t;
  return 1.0 - u * u * u;
}

function easeOutBack(t) {
  const c1 = 1.7;
  const c3 = c1 + 1.0;
  return 1.0 + c3 * Math.pow(t - 1.0, 3.0) + c1 * Math.pow(t - 1.0, 2.0);
}

// ------------------------------------------------------------------ standalone previews
//
// One preset per kind, using the numbers AbsoluteEntity / Arena / ChronoGauge spawn it with.
// y = height above the ground the effect is placed at (the Java spawn offset); release = tick to call
// entity.release() (dome / arena wall shrink away on release), or null. For BEAM, yaw/arc/radius is the
// offset vector from the start to the far end.
export const VFX_PRESETS = [
  // tickBlinkSlash: tell on the stand spot, phase-1 timing (14 ticks), 150° x 3.8
  { kind: 0, label: '베기 예고', yaw: 0, arc: 150, radius: 3.8, life: 14, flag: 0, release: null, y: 0.01 },
  // tickBlinkSlash: the stroke itself, 11 ticks, flag = combo index % 2 (direction)
  { kind: 1, label: '베기', yaw: 0, arc: 150, radius: 3.8, life: 11, flag: 0, release: null, y: 0 },
  // tickBlinkSlash finisher: the great sword's full-circle tell, phase 1 (22 ticks), radius 4.2
  { kind: 2, label: '회전베기 예고', yaw: 0, arc: 150, radius: 4.2, life: 22, flag: 0, release: null, y: 0.01 },
  // tickBlinkSlash finisher: the spin, 18 ticks, radius 4.2
  { kind: 3, label: '회전베기', yaw: 0, arc: 150, radius: 4.2, life: 18, flag: 0, release: null, y: 0 },
  // stopTime(false, 62, 40): dome radius 40, life 62 + 60, released when the stop ends (action tick 78 - 20)
  { kind: 4, label: '시간정지 돔', yaw: 0, arc: 0, radius: 40, life: 122, flag: 0, release: 58, y: 1.0 },
  // openSigil(2.8, 58): 1.5 up, one block behind her
  { kind: 5, label: '시계 문장', yaw: 0, arc: 0, radius: 2.8, life: 58, flag: 0, release: null, y: 1.5 },
  // phaseTwoShow: an hour line struck out 7 blocks over the floor, 12 ticks
  { kind: 6, label: '광선', yaw: 0, arc: 0, radius: 7, life: 12, flag: 0, release: null, y: 0.15 },
  // a flash at her chest (radius 2.0, 10 ticks)
  { kind: 7, label: '섬광', yaw: 0, arc: 0, radius: 2.0, life: 10, flag: 0, release: null, y: 1.35 },
  // Arena.ensureWall: radius RADIUS + 0.6 = 24.6, 1 up, life 20*60*60; released when the arena closes
  { kind: 8, label: '아레나 벽', yaw: 0, arc: 0, radius: 24.6, life: 72000, flag: 0, release: 120, y: 1.0 },
  // cutSpace: through a victim's chest, roll -70..70, length 10..18, 22 ticks
  { kind: 9, label: '공간 절단', yaw: 30, arc: 20, radius: 14, life: 22, flag: 0, release: null, y: 1.0 },
  // a shatter at her chest (radius 3.4, 16 ticks)
  { kind: 10, label: '시간 파쇄', yaw: 0, arc: 0, radius: 3.4, life: 16, flag: 0, release: null, y: 1.35 },
  // tickSync: 9 up over the arena centre, radius 3.4, 104 ticks; flag = 3 hands | II<<2 | VII<<6 | X<<10
  { kind: 11, label: '홀로 시계', yaw: 0, arc: 0, radius: 3.4, life: 104, flag: 3 | (2 << 2) | (7 << 6) | (10 << 10), release: null, y: 9.0 },
  // ChronoGauge.useFx (parry): 1.05 up, arc = USE_PARRY (2), radius 0.85, life PARRY_WINDOW + 6; flag = player id
  { kind: 12, label: '패리 자세', yaw: 0, arc: 2, radius: 0.85, life: 9, flag: 0, release: null, y: 1.05 },
  // tickReap: REAP_ARC 120, REAP_OUT 13, phase-1 tell 22 ticks, flag = REAP_IN * 100
  { kind: 13, label: '낫 예고', yaw: 0, arc: 120, radius: 13, life: 22, flag: 280, release: null, y: 0.01 },
  // reapCut forehand: from = yaw, arc 120, rOut 13, 22 ticks, flag = round(2.8 * 100) << 1 | leftward
  { kind: 14, label: '낫 휘두르기', yaw: 0, arc: 120, radius: 13, life: 22, flag: (280 << 1) | 1, release: null, y: 0 },
  // reapCut fan: the long rift along its reach (span 120 * 1.06, r = 13 - 0.5, h 1.1, rise -0.35, no delay)
  { kind: 15, label: '낫 균열', yaw: 0, arc: 127.2, radius: 12.5, life: 30, flag: 0 | (83 << 4), release: null, y: 1.1 },
];
