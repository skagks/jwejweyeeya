// Port of com.absolute.entity.ClockFieldEntity (a clock face on the ground: the slowing circle, the
// hastening circle, or a decoration/marker) and com.absolute.client.ClockFieldRenderer.
//
// Combined simulation: tick() runs the client branch (its sparks) and then the server branch.
// The status effects it gives (TIME_DILATION / TIME_HASTE) are passed to the entities' own
// addEffect/removeEffect, which are no-ops on the viewer's DummyPlayer.
import { Mth, Axis, RenderUtil } from '../mc.js';
import { BaseEntity, AABB, RandomSource } from '../world.js';
import { VfxEntity } from './vfx_entity.js';
import { ClockHandEntity, isAbsoluteEntity, isLivingEntity, isPlayer } from './clock_hand.js';

const TIME_DILATION = 'absolute:time_dilation';
const TIME_HASTE = 'absolute:time_haste';

/** new MobEffectInstance(effect, duration, amplifier, ambient, visible, showIcon) as a plain object. */
function effectInstance(effect, duration, amplifier, ambient, visible, showIcon) {
  return { effect, duration, amplifier, ambient, visible, showIcon };
}

export class ClockFieldEntity extends BaseEntity {
  static KIND_SLOW = 0;
  static KIND_DECOR = 1;
  static KIND_FAST = 2;

  /** new ClockFieldEntity(level, pos, radius, life, kind, owner) — the Java constructor's order. */
  constructor(level, pos = null, radius = 6.0, life = 200, kind = 0, owner = null) {
    super(level, 'absolute:clock_field', 1.0, 0.1);
    this.noPhysics = true;
    this.random = new RandomSource();
    // synched data defaults (defineSynchedData)
    this.dataTint = -1;
    this.dataRadius = 6.0;
    this.dataLife = 200;
    this.dataKind = 0;
    this.ownerId = null;
    if (pos) {
      this.setPos(pos.x, pos.y + 0.02, pos.z);
      // the client copy is created where the server put it (spawn packet -> moveTo), so no lerp from the origin
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      this.dataRadius = radius;
      this.dataLife = life;
      this.dataKind = kind;
      this.ownerId = owner == null ? null : owner.getUUID();
    }
  }

  /** A colour for the circle (the party patterns' coloured places), or -1 for its own. */
  withTint(rgb) { this.dataTint = rgb; return this; }
  getTint() { return this.dataTint; }
  getRadius() { return this.dataRadius; }
  getLife() { return this.dataLife; }
  getKind() { return this.dataKind; }

  fade(pt) {
    const t = this.tickCount + pt;
    const fadeIn = Math.min(1.0, t / 10.0);
    const fadeOut = Math.min(1.0, (this.getLife() - t) / 15.0);
    return Math.max(0.0, Math.min(fadeIn, fadeOut));
  }

  tick() {
    super.tick();
    const r = this.getRadius();
    // client branch: sparks round the rim
    if (this.tickCount % 2 === 0) {
      const a = this.random.nextDouble() * Math.PI * 2.0;
      this.level().addParticle(this.getKind() === 0 ? 'absolute:clock_spark' : 'absolute:star',
        this.getX() + Math.cos(a) * r, this.getY() + 0.1, this.getZ() + Math.sin(a) * r, 0.0, 0.03, 0.0);
    }
    // server branch
    const level = this.level();
    if (this.tickCount >= this.getLife()) {
      this.discard();
    } else if (this.getKind() === 2) {
      const box = new AABB(this.getX() - r, this.getY() - 1.0, this.getZ() - r, this.getX() + r, this.getY() + 4.0, this.getZ() + r);
      if (this.tickCount % 2 === 0) {
        for (const p of level.getEntitiesOfClass(BaseEntity, box, (x) => isPlayer(x) && this.inside(x, r))) {
          if (!(p.isSpectator && p.isSpectator()) && p.addEffect) p.addEffect(effectInstance(TIME_HASTE, 12, 0, false, true, true));
        }
      }
      this.releaseLeavers(ClockFieldEntity.KIND_FAST, null);
    } else if (this.getKind() === 0) {
      const box = new AABB(this.getX() - r, this.getY() - 1.0, this.getZ() - r, this.getX() + r, this.getY() + 4.0, this.getZ() + r);
      this.releaseLeavers(ClockFieldEntity.KIND_SLOW, null);
      if (this.tickCount % 2 === 0) {
        for (const e of level.getEntitiesOfClass(BaseEntity, box, (x) => isLivingEntity(x) && this.inside(x, r))) {
          if (!isAbsoluteEntity(e) && e.getUUID() !== this.ownerId) {
            if (isPlayer(e) && e.isSpectator && e.isSpectator()) continue;
            if (e.addEffect) e.addEffect(effectInstance(TIME_DILATION, 30, 0, false, true, true));
          }
        }
      }
      // other projectiles are slowed in it (not her own clock hands)
      for (const p of level.getEntitiesOfClass(BaseEntity, box, (x) => x.isProjectile === true && this.inside(x, r))) {
        if (!(p instanceof ClockHandEntity)) {
          p.setDeltaMovement(p.getDeltaMovement().scale(0.82));
          p.hasImpulse = true;
        }
      }
    }
  }

  /** The circle's effect, by kind (only the slowing and the hastening circles have one). */
  static effectOf(kind) {
    return kind === ClockFieldEntity.KIND_SLOW ? TIME_DILATION : kind === ClockFieldEntity.KIND_FAST ? TIME_HASTE : null;
  }

  /** Is this entity standing in some circle of this kind (other than `except`)? */
  static inAnyField(e, kind, except) {
    const fields = e.level().getEntitiesOfClass(ClockFieldEntity, e.getBoundingBox().inflate(20.0, 5.0, 20.0),
      (f) => f !== except && f.isAlive() && f.getKind() === kind);
    for (const f of fields) {
      if (f.contains(e)) return true;
    }
    return false;
  }

  /**
   * Only the circles give these effects, and only while you stand in one: whoever nearby still carries it without
   * standing in any circle of this kind loses it at once.
   */
  releaseLeavers(kind, except) {
    const eff = ClockFieldEntity.effectOf(kind);
    if (eff == null) return;
    const r = this.getRadius();
    const near = this.level().getEntitiesOfClass(BaseEntity, this.getBoundingBox().inflate(r + 8.0, 5.0, r + 8.0),
      (x) => isLivingEntity(x) && typeof x.hasEffect === 'function' && x.hasEffect(eff));
    for (const e of near) {
      if (!ClockFieldEntity.inAnyField(e, kind, except) && e.removeEffect) e.removeEffect(eff);
    }
  }

  /** Entity.remove(RemovalReason): the circle is gone, so is its hold on whoever stood in it. */
  remove(reason = 'discarded') {
    if (reason !== 'unloaded_to_chunk' && reason !== 'unloaded_with_player' && this.level()) {
      this.releaseLeavers(this.getKind(), this);
    }
    super.remove(reason);
  }
  discard() { this.remove('discarded'); }
  kill() { this.remove('killed'); }

  expireSoon() {
    if (this.getLife() - this.tickCount > 15) this.dataLife = this.tickCount + 15;
  }

  isOwnedBy(e) {
    return this.ownerId != null && this.ownerId === e.getUUID();
  }

  /** Broken by a player's chrono gauge: the circle bursts into light and is gone. */
  shatter() {
    const level = this.level();
    if (!level || this.isRemoved()) return;
    const r = this.getRadius();
    for (let i = 0; i < 48; i++) {
      const a = Math.PI * 2.0 * i / 48.0;
      const x = this.getX() + Math.cos(a) * r, z = this.getZ() + Math.sin(a) * r;
      level.sendParticles(i % 2 === 0 ? 'absolute:star' : 'absolute:clock_spark', x, this.getY() + 0.3, z, 2, 0.1, 0.2, 0.1, 0.08);
    }
    level.sendParticles('absolute:clock_spark', this.getX(), this.getY() + 0.5, this.getZ(), 40, r * 0.4, 0.3, r * 0.4, 0.15);
    level.addFreshEntity(new VfxEntity(level, this.position().add(0.0, 0.6, 0.0), VfxEntity.FLASH, 0.0, 0.0, Math.max(2.0, r * 0.45), 12, 0));
    level.addFreshEntity(new VfxEntity(level, this.position().add(0.0, 0.5, 0.0), VfxEntity.SHATTER, 0.0, 0.0, Math.min(3.5, r * 0.5), 14, 0));
    level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:shatter', 'hostile', 2.4, 0.95 + this.random.nextFloat() * 0.1);
    level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:time_break', 'hostile', 1.5, 1.3);
    if (this.getKind() === ClockFieldEntity.KIND_SLOW) {
      for (const e of level.getEntitiesOfClass(BaseEntity, this.getBoundingBox().inflate(r, 3.0, r), (x) => isLivingEntity(x) && this.inside(x, r + 0.5))) {
        if (e.removeEffect) e.removeEffect(TIME_DILATION);
      }
    }
    this.discard();
  }

  contains(e) { return this.inside(e, this.getRadius()); }

  inside(e, r) {
    const dx = e.getX() - this.getX();
    const dz = e.getZ() - this.getZ();
    return dx * dx + dz * dz <= r * r;
  }

  isPickable() { return false; }
  isAttackable() { return false; }
  shouldRenderAtSqrDistance(d) { return d < 16384.0; }
  getBoundingBoxForCulling() {
    const g = Math.max(4.0, this.getRadius()) + 1.5;
    return this.getBoundingBox().inflate(g, 3.0, g);
  }
}

// ---------------------------------------------------------------- the renderer
const FACE = 'absolute:textures/entity/clock_field.png';
const HAND = 'absolute:textures/entity/clock_hand.png';

export class ClockFieldRenderer {
  constructor(env) {
    this.env = env;
    this.shadowRadius = 0.0;
  }

  shouldRender() { return true; }

  getTextureLocation() { return FACE; }

  /** poseStack is already translated to the entity's interpolated position. */
  render(e, _entityYaw, pt, ps, buf, _packedLight) {
    const fade = e.fade(pt);
    if (fade <= 0.0) return;
    const r = e.getRadius() * (0.6 + 0.4 * fade);
    const t = e.tickCount + pt;
    const kind = e.getKind();
    const slow = kind === 0;
    const fast = kind === 2;
    const a = Math.trunc(fade * (slow ? 200 : 230));
    const ga = Math.trunc(fade * (slow ? 105 : 135));
    const light = 15728880;
    const faceSpin = slow ? 0.5 : (fast ? -6.0 : 2.5);
    const minuteSpin = slow ? 1.5 : (fast ? 36.0 : 12.0);
    const hourSpin = slow ? 0.12 : (fast ? 3.0 : 1.0);
    const col = e.getTint() >= 0 ? e.getTint() : (fast ? 9234175 : 16777215);

    ps.pushPose();
    ps.translate(0.0, 0.03, 0.0);
    ps.mulPose(Axis.YP.rotationDegrees(t * faceSpin));
    const face = buf.getBuffer(RenderUtil.vfxTranslucent(FACE));
    RenderUtil.quadXZ(face, ps.last(), -r, -r, r, r, 0.0, 0.0, 0.0, 1.0, 1.0, light, a, col);
    const faceGlow = buf.getBuffer(RenderUtil.vfxGlow(FACE));
    RenderUtil.quadXZ(faceGlow, ps.last(), -r, -r, r, r, 0.002, 0.0, 0.0, 1.0, 1.0, light, ga, col);
    const hands = buf.getBuffer(RenderUtil.vfxTranslucent(HAND));
    if (fast) {
      // the hastening circle's minute hand leaves after-images behind it
      for (let i = 3; i >= 1; i--) {
        ps.pushPose();
        ps.mulPose(Axis.YP.rotationDegrees(-(t - i * 0.35) * minuteSpin));
        RenderUtil.quadXZAlongZ(hands, ps.last(), r * 0.05, -r * 0.08, r * 0.82, 0.01, light, Math.trunc(a / (i + 2)), col);
        ps.popPose();
      }
    }
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-t * minuteSpin));
    RenderUtil.quadXZAlongZ(hands, ps.last(), r * 0.05, -r * 0.08, r * 0.82, 0.012, light, a, col);
    ps.popPose();
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-t * hourSpin + 120.0));
    RenderUtil.quadXZAlongZ(hands, ps.last(), r * 0.07, -r * 0.06, r * 0.55, 0.02, light, a, col);
    ps.popPose();
    const handsGlow = buf.getBuffer(RenderUtil.vfxGlow(HAND));
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-t * minuteSpin));
    RenderUtil.quadXZAlongZ(handsGlow, ps.last(), r * 0.055, -r * 0.08, r * 0.82, 0.014, light, ga, col);
    ps.popPose();
    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(-t * hourSpin + 120.0));
    RenderUtil.quadXZAlongZ(handsGlow, ps.last(), r * 0.075, -r * 0.06, r * 0.55, 0.022, light, ga, col);
    ps.popPose();
    ps.popPose();

    // the rim: a bright ring, a soft inner band, and three comets of light running round it
    const glow = buf.getBuffer(RenderUtil.vfxGlow());
    const m = ps.last().pose();
    const rimCol = e.getTint() >= 0 ? e.getTint() : (fast ? 9234175 : (slow ? 10259711 : 16770984));
    const pulse = 0.7 + 0.3 * Math.sin(t * (fast ? 0.9 : 0.25));
    const rimA = Math.trunc(fade * 200.0 * pulse);
    ring(glow, m, 0.05, 0.0, 360.0, r * 0.97, r * 1.02, rimA, rimA, rimCol);
    ring(glow, m, 0.045, 0.0, 360.0, r * 0.82, r * 0.97, 0, Math.trunc(fade * 70.0), rimCol);
    const cometSpeed = fast ? 9.0 : (slow ? 0.6 : 2.0);
    for (let k = 0; k < 3; k++) {
      const head = t * cometSpeed * (fast ? 1.0 : -1.0) + k * 120.0;
      const len = fast ? 70.0 : 40.0;
      for (let j = 0; j < 12; j++) {
        const f0 = j / 12.0;
        const f1 = (j + 1) / 12.0;
        const d0 = head - len + len * f0;
        const d1 = head - len + len * f1;
        ring(glow, m, 0.06, d0, d1, r * 1.03, r * 1.09, Math.trunc(fade * 230.0 * f0), Math.trunc(fade * 230.0 * f1), 16777215);
      }
    }
  }
}

/** An arc of the ring between two angles (degrees), alpha fading from a0 to a1 along it, at height y. */
function ring(vc, m, y, deg0, deg1, rIn, rOut, a0, a1, rgb) {
  const n = Math.max(1, Math.trunc(Math.ceil(Math.abs(deg1 - deg0) / 4.0)));
  const c = rgb & 16777215;
  for (let i = 0; i < n; i++) {
    const f0 = i / n;
    const f1 = (i + 1) / n;
    const t0 = (deg0 + (deg1 - deg0) * f0) * (Math.PI / 180.0);
    const t1 = (deg0 + (deg1 - deg0) * f1) * (Math.PI / 180.0);
    const c0 = (Mth.clamp(Math.trunc(a0 + (a1 - a0) * f0), 0, 255) << 24) | c;
    const c1 = (Mth.clamp(Math.trunc(a0 + (a1 - a0) * f1), 0, 255) << 24) | c;
    const s0 = Math.sin(t0), k0 = Math.cos(t0), s1 = Math.sin(t1), k1 = Math.cos(t1);
    RenderUtil.v(vc, m, s0 * rIn, y, k0 * rIn, c0);
    RenderUtil.v(vc, m, s0 * rOut, y, k0 * rOut, c0);
    RenderUtil.v(vc, m, s1 * rOut, y, k1 * rOut, c1);
    RenderUtil.v(vc, m, s1 * rIn, y, k1 * rIn, c1);
  }
}
