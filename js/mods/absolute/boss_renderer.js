// Port of the boss's client rendering: AbsolutePose (animation sampling + blending + smoothing),
// AbsoluteModel (slim player model posed by 7 bones), and AbsoluteRenderer (body, halo with clock
// hands, after-image ghosts, Future/Past echo holograms, summon materialisation).
// The animations themselves come from the mod's AbsoluteAnimations.java (see animations.js).
import { Mth, Axis, PoseStack, RenderType, RenderUtil, OverlayTexture, FULL_BRIGHT, createPlayerModel, Vec3 } from '../mc.js';
import { localTime, sampleTrack } from './animations.js';

const DEG = Math.PI / 180;
const SKIN = 'absolute:textures/entity/absolute.png';
const HALO = 'absolute:textures/entity/absolute_halo.png';
const HAND = 'absolute:textures/entity/clock_hand.png';

function hash01(i) {
  let h = Math.imul(i | 0, 0x27d4eb2d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b | 0);
  h ^= h >>> 13;
  return (h & 0xffff) / 65535;
}

// ------------------------------------------------------------------ AbsolutePose
export class AbsolutePose {
  constructor() { this.v = Array.from({ length: 7 }, () => [0, 0, 0]); }
  static REST = new AbsolutePose();

  static compute(anims, e, pt) {
    const pose = new AbsolutePose();
    const t = e.tickCount + pt;
    let fixed = true, acting = false;
    if (e.isDeadOrDying()) {
      apply(pose, anims.get('DEATH'), (e.getDeathTicks() + pt) / 20);
    } else if (e.isSummoning()) {
      apply(pose, anims.get('SUMMON'), (306 - e.getSummonTicks() + pt) / 20);
    } else {
      fixed = false;
      const secs = t / 20;
      if (e.getAction() === 8) {
        apply(pose, anims.get('STAGGER'), secs);
        acting = true;
      } else {
        apply(pose, anims.get('IDLE'), secs);
        const w = Mth.clamp(e.walkAnimation.speed(pt) / 0.22, 0, 1);
        if (w > 0.001) applyBlend(pose, anims.get('WALK'), secs, w);
      }
      if (e.clientAnimId !== 0) {
        const anim = anims.byId(e.clientAnimId);
        const at = (t - e.clientAnimStart) / 20;
        if (anim && at >= 0 && at < anim.length) {
          acting = true;
          const id = e.clientAnimId;
          const fadeIn = id === 1 || id === 6 || id === 7 || id === 10 || id === 13 || id === 15 || id === 16 ? 0.03 : 0.07;
          const fadeOut = 0.15;
          let k = 1;
          if (at < fadeIn) k = at / fadeIn;
          else if (anim.length - at < fadeOut) k = (anim.length - at) / fadeOut;
          k = Mth.clamp(k, 0, 1);
          k = k * k * (3 - 2 * k);
          applyBlend(pose, anim, at, k);
        }
      }
    }
    const cache = e.clientPoseCache;
    const follow = fixed ? 1 : acting ? 0.72 : 0.42;
    for (let b = 0; b < 7; b++) {
      for (let c = 0; c < 3; c++) {
        const i = b * 3 + c;
        if (!e.clientPoseInit) cache[i] = pose.v[b][c];
        cache[i] += (pose.v[b][c] - cache[i]) * follow;
        pose.v[b][c] = cache[i];
      }
    }
    e.clientPoseInit = true;
    return pose;
  }
}

function apply(pose, anim, t) {
  if (!anim) return;
  const lt = localTime(anim, t);
  const out = [0, 0, 0];
  for (const tr of anim.tracks) { sampleTrack(tr, lt, out); pose.v[tr.bone][0] = out[0]; pose.v[tr.bone][1] = out[1]; pose.v[tr.bone][2] = out[2]; }
}

function applyBlend(pose, anim, t, k) {
  if (!anim) return;
  const lt = localTime(anim, t);
  const out = [0, 0, 0];
  for (const tr of anim.tracks) {
    sampleTrack(tr, lt, out);
    const v = pose.v[tr.bone];
    v[0] += (out[0] - v[0]) * k; v[1] += (out[1] - v[1]) * k; v[2] += (out[2] - v[2]) * k;
  }
}

/** Pose sampled from a single animation for the "animation only" preview (no entity state). */
export function previewPose(anims, name, secs, cache, overIdle = true) {
  const pose = new AbsolutePose();
  const anim = anims.get(name);
  if (overIdle && name !== 'SUMMON' && name !== 'DEATH') {
    apply(pose, anims.get('IDLE'), secs);
    if (anim && name !== 'IDLE') {
      const at = anim.mode === 1 ? secs : Math.min(secs, anim.length);
      let k = 1;
      if (anim.mode !== 1) {
        if (at < 0.07) k = at / 0.07;
        else if (anim.length - at < 0.15) k = Math.max(0, (anim.length - at) / 0.15);
        k = k * k * (3 - 2 * k);
      }
      applyBlend(pose, anim, at, k);
    }
  } else apply(pose, anim, secs);
  if (cache) {
    for (let b = 0; b < 7; b++) for (let c = 0; c < 3; c++) {
      const i = b * 3 + c;
      if (!cache.init) cache.v[i] = pose.v[b][c];
      cache.v[i] += (pose.v[b][c] - cache.v[i]) * 0.72;
      pose.v[b][c] = cache.v[i];
    }
    cache.init = true;
  }
  return pose;
}

// ------------------------------------------------------------------ AbsoluteModel
export class AbsoluteModel {
  constructor() {
    Object.assign(this, createPlayerModel(true));
    this.pose = AbsolutePose.REST;
    this.young = false;
    this.riding = false;
    this.attackTime = 0;
  }
  prepareMobModel() {}
  /** HumanoidModel.setupAnim (only what survives AbsoluteModel's overrides) + AbsoluteModel.setupAnim. */
  setupAnim(e, walkPos, walkSpeed, age, netHead, pitch) {
    this.head.yRot = netHead * DEG;
    this.head.xRot = pitch * DEG;
    this.head.y = 0; this.body.y = 0;
    this.rightArm.x = -5; this.rightArm.y = 2; this.rightArm.z = 0;
    this.leftArm.x = 5; this.leftArm.y = 2; this.leftArm.z = 0;
    this.rightLeg.y = 12; this.leftLeg.y = 12; this.rightLeg.z = 0.1; this.leftLeg.z = 0.1;
    const v = this.pose.v;
    set(this.rightArm, v[3]);
    set(this.leftArm, v[4]);
    set(this.rightLeg, v[5]);
    set(this.leftLeg, v[6]);
    this.head.zRot = v[2][2] * DEG;
    if (e && (e.isSummoning() || e.isDeadOrDying())) {
      this.head.xRot = v[2][0] * DEG;
      this.head.yRot = v[2][1] * DEG;
    } else {
      this.head.xRot = Mth.clamp(this.head.xRot + v[2][0] * DEG, -1.25, 1.25);
      this.head.yRot = this.head.yRot + v[2][1] * DEG;
    }
    this.body.xRot = 0; this.body.yRot = 0; this.body.zRot = 0;
    this.hat.copyFrom(this.head);
    this.jacket.copyFrom(this.body);
    this.rightSleeve.copyFrom(this.rightArm);
    this.leftSleeve.copyFrom(this.leftArm);
    this.rightPants.copyFrom(this.rightLeg);
    this.leftPants.copyFrom(this.leftLeg);
  }
}
function set(part, v) { part.xRot = v[0] * DEG; part.yRot = v[1] * DEG; part.zRot = v[2] * DEG; }

// ------------------------------------------------------------------ AbsoluteRenderer
export class AbsoluteRenderer {
  /** blade: { update(e), render(e, model, ps, buf, alpha, glowTint), layer?(ps, buf, light, e, ...) } from chrono_blade.js */
  constructor(env, anims, blade = null) {
    this.env = env;
    this.anims = anims;
    this.blade = blade;
    this.model = new AbsoluteModel();
    this.ghosts = new WeakMap();
    this.shadowRadius = 0.45;
  }

  setupRotations(e, ps, age, bodyRot, pt, scale) {
    ps.mulPose(Axis.YP.rotationDegrees(180 - bodyRot));
    const v = this.model.pose.v;
    ps.translate(v[0][0] / 16, v[0][1] / 16, v[0][2] / 16);
    ps.translate(0, 0.75, 0);
    ps.mulPose(Axis.YP.rotationDegrees(-v[1][1]));
    ps.mulPose(Axis.XP.rotationDegrees(-v[1][0]));
    ps.mulPose(Axis.ZP.rotationDegrees(v[1][2]));
    ps.translate(0, -0.75, 0);
  }

  scale() {}

  render(e, entityYaw, pt, ps, buf, light = FULL_BRIGHT) {
    const pose = AbsolutePose.compute(this.anims, e, pt);
    this.model.pose = pose;
    if (this.blade && this.blade.update) this.blade.update(e);
    if (e.isEcho() && e.isInvisible()) { e.bladeEvent = 0; this.shadowRadius = 0; return; }
    const arrive = e.isSummoning() ? 306 - e.getSummonTicks() + pt : 9999;
    const TEAR = e.constructor.SUMMON_TEAR ?? 0, FORMED = e.constructor.SUMMON_FORMED ?? 0;
    const unseen = arrive < TEAR + 3;
    this.shadowRadius = unseen ? 0 : 0.45;
    if (unseen) return;
    if (arrive < FORMED) {
      const p = Mth.clamp((arrive - TEAR - 3) / (FORMED - TEAR - 3), 0, 1);
      const body = p * p * (3 - 2 * p);
      const glow = Math.sin(p * Math.PI) * 0.85 + (1 - p) * 0.25;
      this.renderTinted(e, pt, ps, buf, light, 0xffffff, body, 0xe2d4ff, glow);
      if (p > 0.6) this.renderHalo(e, pt, ps, buf);
      return;
    }
    if (e.isEcho()) this.renderEcho(e, pt, ps, buf, light);
    else this.renderLiving(e, pt, ps, buf, light);
    this.renderHalo(e, pt, ps, buf);
    this.renderGhosts(e, pose, pt, ps, buf);
    this.model.pose = pose;
  }

  /** LivingEntityRenderer.render: the normal solid body plus its layers (the blade). */
  renderLiving(e, pt, ps, buf, light) {
    const m = this.model;
    ps.pushPose();
    const bodyRot = Mth.rotLerp(pt, e.yBodyRotO, e.yBodyRot);
    const headRot = Mth.rotLerp(pt, e.yHeadRotO, e.yHeadRot);
    const netHead = Mth.wrapDegrees(headRot - bodyRot);
    const pitch = Mth.lerp(pt, e.xRotO, e.getXRot());
    const age = e.tickCount + pt;
    const scale = e.getScale ? e.getScale() : 1;
    ps.scale(scale, scale, scale);
    this.setupRotations(e, ps, age, bodyRot, pt, scale);
    ps.scale(-1, -1, 1);
    ps.translate(0, -1.501, 0);
    let walkSpeed = 0, walkPos = 0;
    if (e.isAlive() && !e.isDeadOrDying()) {
      walkSpeed = Math.min(1, e.walkAnimation.speed(pt));
      walkPos = e.walkAnimation.position(pt);
    }
    m.setupAnim(e, walkPos, walkSpeed, age, netHead, pitch);
    m.renderToBuffer(ps, buf.getBuffer(RenderType.entityTranslucent(SKIN)), light, OverlayTexture.NO_OVERLAY, 0xffffffff);
    if (this.blade && this.blade.layer) this.blade.layer(ps, buf, light, e, walkPos, walkSpeed, pt, age, netHead, pitch, m);
    ps.popPose();
  }

  static echoTint(e) { return e.getVariant() === (e.constructor.V_FUTURE ?? 1) ? 0x7fc4ff : 0xffa458; }

  renderEcho(e, pt, ps, buf, light) {
    const tint = AbsoluteRenderer.echoTint(e);
    const time = e.tickCount + pt;
    const id = e.getId();
    let flick = 1;
    const slot = Math.trunc(time / 2.5);
    if (hash01(id * 31 + slot) < 0.1) flick = 0.4 + 0.35 * hash01(slot * 7 + id);
    const dying = e.isDeadOrDying();
    this.renderTinted(e, pt, ps, buf, light, tint, 0.52 * flick, tint, 0.42 * flick);
    if (dying) return;
    const cam = this.env.camera.getPosition();
    const rel = cam.subtract(e.getPosition(pt));
    let toCam = new Vec3(rel.x, 0, rel.z);
    toCam = toCam.lengthSqr() < 1e-4 ? new Vec3(0, 0, 1) : toCam.normalize();
    const right = new Vec3(-toCam.z, 0, toCam.x);
    const gslot = Math.trunc(time / 4);
    if (hash01(id * 17 + gslot) < 0.22 && time - gslot * 4 < 1.4) {
      const off = 0.05 + 0.06 * hash01(gslot * 13 + id);
      const future = e.getVariant() === (e.constructor.V_FUTURE ?? 1);
      const c1 = future ? 0x6fffff : 0xffe36f;
      const c2 = future ? 0x8c6cff : 0xff5a6f;
      ps.pushPose(); ps.translate(right.x * off, 0.015, right.z * off);
      this.renderTinted(e, pt, ps, buf, light, c1, 0, c1, 0.3);
      ps.popPose();
      ps.pushPose(); ps.translate(-right.x * off, -0.015, -right.z * off);
      this.renderTinted(e, pt, ps, buf, light, c2, 0, c2, 0.3);
      ps.popPose();
    }
    this.holoField(ps, buf, tint, time, flick, toCam, right);
  }

  holoField(ps, buf, tint, time, flick, toCam, right) {
    const g = buf.getBuffer(RenderUtil.vfxGlow());
    const m = ps.last().pose();
    const hw = 0.44;
    const fx = toCam.x * 0.36, fz = toCam.z * 0.36;
    const rx = right.x * hw, rz = right.z * hw;
    const lineA = Math.trunc(30 * flick);
    for (let y = 0.06; y < 2; y += 0.085) holoBar(g, m, fx, fz, rx, rz, y, y + 0.022, tint, lineA);
    const sweep = (time * 0.045) % 1.25;
    if (sweep < 1) {
      const y = sweep * 2;
      holoBar(g, m, fx, fz, rx, rz, y, y + 0.07, tint, Math.trunc(120 * flick));
      holoBar(g, m, fx, fz, rx, rz, y - 0.12, y, tint, Math.trunc(35 * flick));
    }
    const n = 28;
    for (let i = 0; i < n; i++) {
      const a0 = Mth.TWO_PI * i / n + time * 0.02, a1 = Mth.TWO_PI * (i + 1) / n + time * 0.02;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const ra = i % 4 === 0 ? 60 : 190;
      RenderUtil.v(g, m, c0 * 0.6, 0.03, s0 * 0.6, (ra << 24) | tint);
      RenderUtil.v(g, m, c0 * 0.68, 0.03, s0 * 0.68, (ra << 24) | tint);
      RenderUtil.v(g, m, c1 * 0.68, 0.03, s1 * 0.68, (ra << 24) | tint);
      RenderUtil.v(g, m, c1 * 0.6, 0.03, s1 * 0.6, (ra << 24) | tint);
      RenderUtil.v(g, m, 0, 0.025, 0, (50 << 24) | tint);
      RenderUtil.v(g, m, c0 * 0.6, 0.025, s0 * 0.6, (18 << 24) | tint);
      RenderUtil.v(g, m, c1 * 0.6, 0.025, s1 * 0.6, (18 << 24) | tint);
      RenderUtil.v(g, m, 0, 0.025, 0, (50 << 24) | tint);
    }
    for (let k = 0; k < 2; k++) {
      const ax = k === 0 ? right.x : toCam.x, az = k === 0 ? right.z : toCam.z;
      RenderUtil.v(g, m, -ax * 0.55, 0.03, -az * 0.55, (Math.trunc(48 * flick) << 24) | tint);
      RenderUtil.v(g, m, ax * 0.55, 0.03, az * 0.55, (Math.trunc(48 * flick) << 24) | tint);
      RenderUtil.v(g, m, ax * 0.4, 2.1, az * 0.4, tint);
      RenderUtil.v(g, m, -ax * 0.4, 2.1, -az * 0.4, tint);
    }
  }

  renderTinted(e, pt, ps, buf, light, tint, bodyA, glowTint, glowA) {
    const m = this.model;
    ps.pushPose();
    const bodyRot = Mth.rotLerp(pt, e.yBodyRotO, e.yBodyRot);
    const headRot = Mth.rotLerp(pt, e.yHeadRotO, e.yHeadRot);
    const netHead = Mth.wrapDegrees(headRot - bodyRot);
    const pitch = Mth.lerp(pt, e.xRotO, e.getXRot());
    const age = e.tickCount + pt;
    const scale = e.getScale ? e.getScale() : 1;
    ps.scale(scale, scale, scale);
    this.setupRotations(e, ps, age, bodyRot, pt, scale);
    ps.scale(-1, -1, 1);
    ps.translate(0, -1.501, 0);
    const walkSpeed = e.walkAnimation.speed(pt), walkPos = e.walkAnimation.position(pt);
    m.setupAnim(e, walkPos, walkSpeed, age, netHead, pitch);
    const ba = Math.trunc(Mth.clamp(bodyA, 0, 1) * 255);
    if (ba > 3) m.renderToBuffer(ps, buf.getBuffer(RenderType.entityTranslucent(SKIN)), light, OverlayTexture.NO_OVERLAY, ((ba << 24) | tint) >>> 0);
    const ga = Math.trunc(Mth.clamp(glowA, 0, 1) * 255);
    if (ga > 3) m.renderToBuffer(ps, buf.getBuffer(RenderUtil.vfxGlow(SKIN)), FULL_BRIGHT, OverlayTexture.NO_OVERLAY, ((ga << 24) | glowTint) >>> 0);
    if (this.blade && this.blade.render) this.blade.render(e, m, ps, buf, Mth.clamp(bodyA, 0, 1), glowTint === 0xffffff ? 0xb89cff : glowTint);
    ps.popPose();
  }

  renderGhosts(e, pose, pt, ps, buf) {
    let st = this.ghosts.get(e);
    if (!st) { st = { ghosts: [], lastPos: null, lastPose: null, lastYaw: 0, lastCapture: 0 }; this.ghosts.set(e, st); }
    const now = this.env.nanoTime();
    const pos = e.getPosition(pt);
    const yaw = Mth.rotLerp(pt, e.yBodyRotO, e.yBodyRot);
    const frozen = this.env.timeState && this.env.timeState.isFrozen ? this.env.timeState.isFrozen(e) : false;
    if (!frozen) {
      if (st.lastPos && st.lastPos.distanceToSqr(pos) > 1.96 && !e.isDeadOrDying()) {
        st.ghosts.push({ x: st.lastPos.x, y: st.lastPos.y, z: st.lastPos.z, bodyYaw: st.lastYaw, pose: st.lastPose, born: now, blink: true });
      }
      const action = e.getAction();
      const id = e.clientAnimId;
      const swinging = (id === 1 || id === 6 || id === 7 || id === 13 || id === 15 || id === 16) && e.tickCount + pt - e.clientAnimStart < 10;
      if ((action === 7 || action === 5 || swinging) && now - st.lastCapture > 45000000) {
        st.ghosts.push({ x: pos.x, y: pos.y, z: pos.z, bodyYaw: yaw, pose, born: now, blink: action === 5 });
        st.lastCapture = now;
      }
    }
    st.lastPos = pos; st.lastPose = pose; st.lastYaw = yaw;
    st.ghosts = st.ghosts.filter((g) => now - g.born <= (g.blink ? 550000000 : 330000000));
    while (st.ghosts.length > 16) st.ghosts.shift();
    for (const g of st.ghosts) {
      const life = (now - g.born) / (g.blink ? 550000000 : 330000000);
      if (!(g.blink || now - g.born >= 25000000)) continue;
      const a = (g.blink ? 0.55 : 0.42) * (1 - life) * (1 - life);
      if (a < 0.02) continue;
      const tint = e.isEcho() ? AbsoluteRenderer.echoTint(e) : g.blink ? 16771504 : 8378623;
      ps.pushPose();
      ps.translate(g.x - pos.x, g.y - pos.y, g.z - pos.z);
      this.model.pose = g.pose;
      const s = e.getScale ? e.getScale() : 1;
      ps.scale(s, s, s);
      this.setupRotations(e, ps, 0, g.bodyYaw, pt, s);
      ps.scale(-1, -1, 1);
      ps.translate(0, -1.501, 0);
      this.model.setupAnim(e, 0, 0, e.tickCount + pt, 0, 0);
      this.model.renderToBuffer(ps, buf.getBuffer(RenderUtil.vfxTranslucent(SKIN)), FULL_BRIGHT, OverlayTexture.NO_OVERLAY, ((Math.trunc(a * 255) << 24) | tint) >>> 0);
      this.model.renderToBuffer(ps, buf.getBuffer(RenderUtil.vfxGlow(SKIN)), FULL_BRIGHT, OverlayTexture.NO_OVERLAY, ((Math.trunc(a * 115) << 24) | tint) >>> 0);
      ps.popPose();
    }
  }

  renderHalo(e, pt, ps, buf) {
    const action = e.getAction();
    const casting = action >= 1 && action <= 14;
    const on = (casting || e.isSummoning()) && !e.isDeadOrDying();
    e.haloAlpha += ((on ? 1 : 0) - e.haloAlpha) * 0.14;
    if (e.haloAlpha < 0.02) return;
    const t = e.tickCount + pt;
    let size;
    switch (action) { case 1: size = 1.25; break; case 3: size = 2.0; break; case 4: size = 2.6; break; case 6: size = 1.9; break; case 7: size = 1.6; break; case 8: size = 1.35; break; default: size = 1.4; }
    let spin;
    switch (action) { case 1: spin = 420; break; case 2: spin = 8; break; case 4: spin = 300; break; case 5: spin = -900; break; case 7: spin = 2200; break; case 8: spin = -680; break; default: spin = 60; }
    if (e.clientAnimId === 10 && t - e.clientAnimStart < 33) spin = -1400;
    else if (this.env.timeState && this.env.timeState.timeStopped && this.env.timeState.timeStopped()) spin = 0;
    e.haloSpin += spin * this.env.frameDelta();
    const alpha = Math.trunc(e.haloAlpha * 220);
    ps.pushPose();
    const bodyRot = Mth.rotLerp(pt, e.yBodyRotO, e.yBodyRot);
    ps.mulPose(Axis.YP.rotationDegrees(180 - bodyRot));
    const v = this.model.pose.v;
    ps.translate(v[0][0] / 16, v[0][1] / 16, v[0][2] / 16);
    ps.translate(0, 0.75, 0);
    ps.mulPose(Axis.YP.rotationDegrees(-v[1][1]));
    ps.mulPose(Axis.XP.rotationDegrees(-v[1][0]));
    ps.mulPose(Axis.ZP.rotationDegrees(v[1][2]));
    ps.translate(0, -0.75, 0);
    ps.translate(0, 1.45, 0.42);
    ps.scale(size * e.haloAlpha, size * e.haloAlpha, 1);
    ps.mulPose(Axis.ZP.rotationDegrees(e.haloSpin * 0.01));
    RenderUtil.quadXY(buf.getBuffer(RenderUtil.vfxTranslucent(HALO)), ps.last(), -0.5, -0.5, 0.5, 0.5, 0, 0, 0, 1, 1, FULL_BRIGHT, alpha);
    RenderUtil.quadXY(buf.getBuffer(RenderUtil.vfxGlow(HALO)), ps.last(), -0.51, -0.51, 0.51, 0.51, -0.002, 0, 0, 1, 1, FULL_BRIGHT, Math.trunc(alpha * 3 / 5));
    const hand = buf.getBuffer(RenderUtil.vfxTranslucent(HAND));
    drawHand(hand, ps, e.haloSpin, 0.4, 0.035, alpha);
    drawHand(hand, ps, e.haloSpin / 12 + 90, 0.27, 0.045, alpha);
    const handGlow = buf.getBuffer(RenderUtil.vfxGlow(HAND));
    drawHand(handGlow, ps, e.haloSpin, 0.4, 0.038, Math.trunc(alpha * 3 / 5));
    drawHand(handGlow, ps, e.haloSpin / 12 + 90, 0.27, 0.048, Math.trunc(alpha * 3 / 5));
    ps.popPose();
  }
}

function holoBar(g, m, fx, fz, rx, rz, y0, y1, tint, a) {
  if (a <= 2) return;
  RenderUtil.v(g, m, fx - rx, y0, fz - rz, (a << 24) | tint);
  RenderUtil.v(g, m, fx + rx, y0, fz + rz, (a << 24) | tint);
  RenderUtil.v(g, m, fx + rx, y1, fz + rz, (a << 24) | tint);
  RenderUtil.v(g, m, fx - rx, y1, fz - rz, (a << 24) | tint);
}

function drawHand(vc, ps, deg, len, w, a) {
  ps.pushPose();
  ps.mulPose(Axis.ZP.rotationDegrees(-deg));
  ps.translate(0, 0, -0.01);
  const p = ps.last();
  RenderUtil.vertex(vc, p, -w, -0.06, 0, 0, 1, FULL_BRIGHT, a, 0, 0, 1);
  RenderUtil.vertex(vc, p, w, -0.06, 0, 0, 0, FULL_BRIGHT, a, 0, 0, 1);
  RenderUtil.vertex(vc, p, w, len, 0, 1, 0, FULL_BRIGHT, a, 0, 0, 1);
  RenderUtil.vertex(vc, p, -w, len, 0, 1, 1, FULL_BRIGHT, a, 0, 0, 1);
  ps.popPose();
}

/**
 * A stand-alone poseable figure for the "animation only" previews: draws the boss body with a pose
 * computed by previewPose(), facing `yaw`, standing at `pos`.
 */
export function renderPosedFigure(model, pose, pos, yaw, ps, buf, opts = {}) {
  model.pose = pose;
  ps.pushPose();
  ps.translate(pos.x, pos.y, pos.z);
  ps.mulPose(Axis.YP.rotationDegrees(180 - yaw));
  const v = pose.v;
  ps.translate(v[0][0] / 16, v[0][1] / 16, v[0][2] / 16);
  ps.translate(0, 0.75, 0);
  ps.mulPose(Axis.YP.rotationDegrees(-v[1][1]));
  ps.mulPose(Axis.XP.rotationDegrees(-v[1][0]));
  ps.mulPose(Axis.ZP.rotationDegrees(v[1][2]));
  ps.translate(0, -0.75, 0);
  ps.scale(-1, -1, 1);
  ps.translate(0, -1.501, 0);
  model.setupAnim(opts.fixedHead ? { isSummoning: () => true, isDeadOrDying: () => false } : null, 0, 0, 0, 0, 0);
  model.renderToBuffer(ps, buf.getBuffer(RenderType.entityTranslucent(SKIN)), FULL_BRIGHT, OverlayTexture.NO_OVERLAY, 0xffffffff);
  if (opts.after) opts.after(ps, model);
  ps.popPose();
}

export { PoseStack };
