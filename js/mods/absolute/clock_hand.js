// Port of com.absolute.entity.ClockHandEntity (a clock hand she freezes in the air and then fires)
// and com.absolute.client.ClockHandRenderer (the gold blade, its glow and its light trail).
//
// Combined simulation: tick() runs the server branch and then the client branch of the Java tick.
// The client copy's own step (setPos(pos + deltaMovement)) is not repeated: on a real client it only
// predicts the server's step (clock hands are synced every tick), so doing both would move it twice.
// Damage, the gauge and the parry go through the owner's (ported) methods when they exist and are
// otherwise no-ops; the sounds, sparks and flash that go with a hit are kept.
import { Mth, Vec3, Axis, RenderType, RenderUtil, FULL_BRIGHT } from '../mc.js';
import { BaseEntity, AABB, RandomSource, DummyPlayer } from '../world.js';
import { VfxEntity } from './vfx_entity.js';

// ---------------------------------------------------------------- shared helpers (also used by clock_field.js)
/** `e instanceof AbsoluteEntity` (AbsoluteEcho extends it) without importing the boss port. */
export function isAbsoluteEntity(e) {
  if (!e) return false;
  for (let p = Object.getPrototypeOf(e); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    if (p.constructor && p.constructor.name === 'AbsoluteEntity') return true;
  }
  return e.type === 'absolute:absolute' || e.type === 'absolute:absolute_echo';
}

/** `e instanceof LivingEntity` for the JS entities (players, the boss and other mobs). */
export function isLivingEntity(e) {
  return !!e && (e instanceof DummyPlayer || isAbsoluteEntity(e) || typeof e.getHealth === 'function' || typeof e.hasEffect === 'function');
}

/** `e instanceof ServerPlayer`. */
export function isPlayer(e) {
  return e instanceof DummyPlayer || (!!e && e.type === 'player');
}

/** Entity.isPickable(): entities say so themselves; living things are pickable, plain entities are not. */
function isPickable(e) {
  if (typeof e.isPickable === 'function') return e.isPickable();
  return isLivingEntity(e) && !e.isRemoved();
}

/** AABB.distanceToSqr(Vec3). */
function aabbDistanceToSqr(b, v) {
  const dx = Math.max(Math.max(b.minX - v.x, v.x - b.maxX), 0);
  const dy = Math.max(Math.max(b.minY - v.y, v.y - b.maxY), 0);
  const dz = Math.max(Math.max(b.minZ - v.z, v.z - b.maxZ), 0);
  return dx * dx + dy * dy + dz * dz;
}

/** AABB.clip(from, to): where the segment enters the box from outside, or null (vanilla AABB.getDirection/clipPoint). */
function aabbClip(b, from, to) {
  const best = [1.0];
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  let hit = false;
  const clipPoint = (dSide, dA, dB, side, minA, maxA, minB, maxB, sSide, sA, sB) => {
    const t = (side - sSide) / dSide;
    const a = sA + t * dA;
    const c = sB + t * dB;
    if (0.0 < t && t < best[0] && minA - 1.0e-7 < a && a < maxA + 1.0e-7 && minB - 1.0e-7 < c && c < maxB + 1.0e-7) {
      best[0] = t;
      hit = true;
    }
  };
  if (dx > 1.0e-7) clipPoint(dx, dy, dz, b.minX, b.minY, b.maxY, b.minZ, b.maxZ, from.x, from.y, from.z);
  else if (dx < -1.0e-7) clipPoint(dx, dy, dz, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, from.x, from.y, from.z);
  if (dy > 1.0e-7) clipPoint(dy, dz, dx, b.minY, b.minZ, b.maxZ, b.minX, b.maxX, from.y, from.z, from.x);
  else if (dy < -1.0e-7) clipPoint(dy, dz, dx, b.maxY, b.minZ, b.maxZ, b.minX, b.maxX, from.y, from.z, from.x);
  if (dz > 1.0e-7) clipPoint(dz, dx, dy, b.minZ, b.minX, b.maxX, b.minY, b.maxY, from.z, from.x, from.y);
  else if (dz < -1.0e-7) clipPoint(dz, dx, dy, b.maxZ, b.minX, b.maxX, b.minY, b.maxY, from.z, from.x, from.y);
  if (!hit) return null;
  const t = best[0];
  return new Vec3(from.x + t * dx, from.y + t * dy, from.z + t * dz);
}

// ---------------------------------------------------------------- the entity
export class ClockHandEntity extends BaseEntity {
  /**
   * The viewer's world has no blocks, only its floor: a hand that would fly into the ground stops there
   * (Projectile hit on a block). Set to null to let hands fly through.
   */
  static GROUND_Y = 0;

  /** new ClockHandEntity(level, owner, pos, aim, damage) — the Java constructor's order. */
  constructor(level, owner = null, pos = null, aim = null, damage = 4.0) {
    super(level, 'absolute:clock_hand', 0.4, 0.4);
    this.random = new RandomSource();
    this.isProjectile = true;
    // synched data (defineSynchedData)
    this.dataFrozen = true;
    this.dataScale = 1.0;
    // Projectile
    this.ownerUUID = null;
    this.cachedOwner = null;
    this.hasImpulse = false;
    // fields
    this.aimPoint = Vec3.ZERO;
    this.launchDelay = -1;
    this.speed = 1.0;
    this.damage = 4.0;
    this.frozenAge = 0;
    this.flightAge = 0;
    /** Fired together with others: only the first one makes the launch sound. */
    this.quiet = false;
    /** Players this hand has brushed past (closest distance so far); they earn gauge once it has gone by. */
    this.grazing = new Map();
    /** Stops where it was aimed (the moment the player stood in) instead of flying on. */
    this.pin = false;
    /** Only for show (the giant minute hand): it hits nothing. (Java field `harmless`; the name is taken by the method.) */
    this.harmlessHand = false;
    /** Whose ring this hand belongs to (stopped moment), or null. (Java field `target`.) */
    this.targetId = null;

    if (pos) {
      this.setOwner(owner);
      this.setPos(pos.x, pos.y, pos.z);
      // the client copy is created where the server put it (spawn packet -> moveTo), so no lerp from the origin
      this.xo = this.x; this.yo = this.y; this.zo = this.z;
      this.damage = damage;
      this.aimPoint = aim;
      this.faceDirection(aim.subtract(pos));
    }
  }

  // Projectile owner
  setOwner(e) {
    this.cachedOwner = e || null;
    this.ownerUUID = e ? e.getUUID() : null;
  }
  getOwner() {
    if (this.cachedOwner && !this.cachedOwner.isRemoved()) return this.cachedOwner;
    if (this.ownerUUID && this.level()) {
      const found = this.level().getEntities().find((x) => x.getUUID() === this.ownerUUID);
      if (found) { this.cachedOwner = found; return found; }
    }
    return null;
  }

  getScale() { return this.dataScale; }
  withScale(s) { this.dataScale = s; return this; }
  isFrozenHand() { return this.dataFrozen; }
  harmless() { this.harmlessHand = true; return this; }
  pinning() { this.pin = true; return this; }
  targeting(id) { this.targetId = id; return this; }
  target() { return this.targetId; }
  getAimPoint() { return this.aimPoint; }

  /** launch(aim, delay, speed[, loud = true]) */
  launch(aim, delay, speed, loud = true) {
    this.aimPoint = aim;
    this.launchDelay = Math.max(0, delay);
    this.speed = speed;
    this.quiet = !loud;
  }

  faceDirection(d) {
    const h = d.horizontalDistance();
    this.setYRot(Math.atan2(d.x, d.z) * 180.0 / Math.PI);
    this.setXRot(Math.atan2(d.y, h) * 180.0 / Math.PI);
    this.yRotO = this.getYRot();
    this.xRotO = this.getXRot();
  }

  tick() {
    super.tick();
    this.serverTick();
    if (this.isRemoved()) return;
    this.clientTick();
  }

  /** The level().isClientSide() branch: the sparks it sheds (its own position step is the server's, see the header). */
  clientTick() {
    const level = this.level();
    if (this.isFrozenHand()) {
      if (this.random.nextInt(8) === 0) {
        level.addParticle('absolute:clock_spark', this.getX(), this.getY(), this.getZ(), 0.0, 0.0, 0.0);
      }
    } else {
      level.addParticle('absolute:clock_spark', this.getX(), this.getY(), this.getZ(), 0.0, 0.0, 0.0);
    }
  }

  /** The server branch. */
  serverTick() {
    if (this.isFrozenHand()) {
      this.frozenAge++;
      if (this.launchDelay >= 0) {
        if (this.launchDelay-- <= 0) this.fire();
      } else if (this.frozenAge > 600) {
        this.discard();
      }
    } else if (++this.flightAge > 100) {
      this.payGrazes();
      this.discard();
    } else {
      let meets = false;
      if (this.pin && this.aimPoint.distanceToSqr(this.position()) <= this.speed * this.speed) {
        this.setDeltaMovement(this.aimPoint.subtract(this.position()));
        meets = true;
      }
      const hit = this.getHitResultOnMoveVector();
      if (hit.type !== 'MISS') {
        this.onHit(hit);
        if (this.isRemoved()) return;
      }
      const d = this.getDeltaMovement();
      this.setPos(this.getX() + d.x, this.getY() + d.y, this.getZ() + d.z);
      this.watchGrazes();
      if (meets) this.meet();
    }
  }

  /** All the hands of a ring arrive together; the loud one rings for them all. */
  meet() {
    this.sparks();
    const level = this.level();
    if (!this.quiet) {
      level.sendParticles('absolute:star', this.getX(), this.getY(), this.getZ(), 10, 0.25, 0.25, 0.25, 0.04);
      level.addFreshEntity(new VfxEntity(level, this.position(), 7, 0.0, 0.0, 1.2, 8, 0));
      level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:tick', 'hostile', 1.1, 0.7);
      level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:shatter', 'hostile', 0.85, 1.35);
    }
    this.payGrazes();
    this.discard();
  }

  /** A hand that flies close by without hitting fills that player's chrono gauge once it has passed. */
  watchGrazes() {
    const boss = this.getOwner();
    if (this.harmlessHand || !isAbsoluteEntity(boss)) return;
    const level = this.level();
    const players = level.getEntitiesOfClass(BaseEntity, this.getBoundingBox().inflate(3.0),
      (x) => isPlayer(x) && x.isAlive() && !(x.isSpectator && x.isSpectator()));
    for (const sp of players) {
      const d = Math.sqrt(aabbDistanceToSqr(sp.getBoundingBox(), this.position()));
      const id = sp.getUUID();
      const closest = this.grazing.has(id) ? this.grazing.get(id) : null;
      if (d <= 1.3) {
        this.grazing.set(id, closest == null ? d : Math.min(closest, d));
      } else if (closest != null && closest >= 0.0 && d > 2.2) {
        graze(boss, sp, closest);
        this.grazing.set(id, -1.0); // paid out
      }
    }
  }

  payGrazes() {
    const boss = this.getOwner();
    if (!isAbsoluteEntity(boss)) return;
    const level = this.level();
    for (const [id, v] of this.grazing) {
      const sp = level.players().find((p) => p.getUUID() === id);
      if (v >= 0.0 && sp) graze(boss, sp, v);
    }
    this.grazing.clear();
  }

  fire() {
    let d = this.aimPoint.subtract(this.position());
    if (d.lengthSqr() < 1.0e-4) d = new Vec3(0.0, -1.0, 0.0);
    d = d.normalize();
    this.setDeltaMovement(d.scale(this.speed));
    this.faceDirection(d);
    this.dataFrozen = false;
    this.hasImpulse = true;
    if (this.quiet) return;
    const level = this.level();
    level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:hand_launch', 'hostile', 1.2, 0.95 + this.random.nextFloat() * 0.15);
    level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:slash', 'hostile', 0.48, 1.55 + this.random.nextFloat() * 0.25);
  }

  /** Projectile.canHitEntity + this class's override. */
  canHitEntity(e) {
    if (this.harmlessHand) return false;
    if (e === this || !e.isAlive() || !isPickable(e)) return false; // Entity.canBeHitByProjectile
    if (isPlayer(e) && e.isSpectator && e.isSpectator()) return false;
    return !isAbsoluteEntity(e) && !(e instanceof ClockHandEntity);
  }

  /**
   * ProjectileUtil.getHitResultOnMoveVector(this, this::canHitEntity): the block hit along the step (here: the floor),
   * then the nearest entity whose box (grown by 0.3) the step passes through.
   */
  getHitResultOnMoveVector() {
    const from = this.position();
    const delta = this.getDeltaMovement();
    let to = from.add(delta);
    let result = { type: 'MISS', location: to, entity: null };
    const g = ClockHandEntity.GROUND_Y;
    if (g != null && from.y >= g && to.y < g) {
      const t = (from.y - g) / (from.y - to.y);
      to = new Vec3(from.x + delta.x * t, g, from.z + delta.z * t);
      result = { type: 'BLOCK', location: to, entity: null };
    }
    const bb = this.getBoundingBox();
    const sweep = new AABB(
      Math.min(bb.minX, bb.minX + delta.x), Math.min(bb.minY, bb.minY + delta.y), Math.min(bb.minZ, bb.minZ + delta.z),
      Math.max(bb.maxX, bb.maxX + delta.x), Math.max(bb.maxY, bb.maxY + delta.y), Math.max(bb.maxZ, bb.maxZ + delta.z),
    ).inflate(1.0);
    let bestD = Infinity, best = null, bestAt = null;
    for (const e of this.level().getEntitiesOfClass(BaseEntity, sweep, (x) => x !== this && this.canHitEntity(x))) {
      const at = aabbClip(e.getBoundingBox().inflate(0.3), from, to);
      if (at) {
        const d = from.distanceToSqr(at);
        if (d < bestD) { best = e; bestD = d; bestAt = at; }
      }
    }
    if (best) result = { type: 'ENTITY', location: bestAt, entity: best };
    return result;
  }

  onHit(hit) {
    if (hit.type === 'ENTITY') this.onHitEntity(hit);
    else if (hit.type === 'BLOCK') this.onHitBlock(hit);
  }

  onHitEntity(hit) {
    const e = hit.entity;
    this.grazing.delete(e.getUUID()); // a hit is not a close call
    const owner = this.getOwner();
    const level = this.level();
    if (isPlayer(e) && isAbsoluteEntity(owner) && owner.gauge && typeof owner.gauge.consumeParry === 'function'
        && owner.gauge.consumeParry(e) && typeof owner.parryHandHit === 'function') {
      owner.parryHandHit(level, e, this); // met in time: it breaks on the parry
      return;
    }
    // the blow itself (strike / hurt) and the gauge drain are not simulated: the viewer's player takes no damage
    level.playSound(null, this.getX(), this.getY(), this.getZ(), 'absolute:tick', 'hostile', 0.85, 1.35 + this.random.nextFloat() * 0.2);
    this.sparks();
    this.discard();
  }

  onHitBlock(_hit) {
    this.sparks();
    this.payGrazes();
    this.discard();
  }

  sparks() {
    this.level().sendParticles('absolute:clock_spark', this.getX(), this.getY(), this.getZ(), 8, 0.15, 0.15, 0.15, 0.08);
  }

  isPickable() { return false; }
  shouldRenderAtSqrDistance(d) { return d < 9216.0; }
}

/** boss.gauge.graze(player, closest) when the boss port has a gauge; otherwise nothing (it only fills the player's gauge). */
function graze(boss, sp, closest) {
  if (boss.gauge && typeof boss.gauge.graze === 'function') boss.gauge.graze(sp, closest);
}

// ---------------------------------------------------------------- the renderer
const TEXTURE = 'absolute:textures/entity/clock_hand.png';
const TRAILS = new WeakMap();
const FIRST_SEEN = new WeakMap();

export class ClockHandRenderer {
  constructor(env) {
    this.env = env;
    this.shadowRadius = 0.0;
  }

  shouldRender() { return true; }

  getTextureLocation() { return TEXTURE; }

  /** poseStack is already translated to the entity's interpolated position. */
  render(e, _entityYaw, pt, ps, buf, _packedLight) {
    const now = this.env.nanoTime();
    let first = FIRST_SEEN.get(e);
    if (first == null) {
      first = now;
      FIRST_SEEN.set(e, first);
    }
    const t = Math.max(e.tickCount + pt, (now - first) / 5.0e7);
    const frozen = e.isFrozenHand();
    const pop = frozen ? easeOutBack(Mth.clamp(t / 5.0, 0.0, 1.0)) : 1.0;
    const s = e.getScale() * 1.35 * pop;

    const pos = e.getPosition(pt);
    let trail = TRAILS.get(e);
    if (!trail) { trail = []; TRAILS.set(e, trail); }
    if (frozen) {
      trail.length = 0;
    } else {
      if (trail.length === 0 || trail[trail.length - 1].distanceToSqr(pos) > 0.04) trail.push(pos);
      while (trail.length > 10) trail.shift();
      drawTrail(trail, pos, ps, buf, e.getScale());
    }

    ps.pushPose();
    ps.mulPose(Axis.YP.rotationDegrees(Mth.lerp(pt, e.yRotO, e.getYRot()) - 90.0));
    ps.mulPose(Axis.ZP.rotationDegrees(Mth.lerp(pt, e.xRotO, e.getXRot())));
    if (frozen) {
      const wobble = Math.sin(t * 2.1) * 0.6;
      ps.mulPose(Axis.XP.rotationDegrees(wobble));
    }
    ps.scale(s, s, s);
    const light = 15728880;
    drawBlades(buf.getBuffer(RenderType.entityCutoutNoCull(TEXTURE)), ps.last(), 1.0, light, 255);
    let glow = frozen ? 0.55 + 0.25 * Math.sin(t * 0.6) : 0.9;
    if (frozen && t < 6.0) glow += (6.0 - t) / 6.0;
    drawBlades(buf.getBuffer(RenderUtil.vfxGlow(TEXTURE)), ps.last(), 1.22, light, Math.trunc(Math.min(1.0, glow) * 255.0));
    ps.popPose();
  }
}

/** Two crossed quads (XY and XZ planes) along the hand's length. */
function drawBlades(vc, pose, k, light, alpha) {
  const x0 = -0.75 * k;
  const x1 = 0.45 * k;
  const w = 0.11 * k;
  RenderUtil.vertex(vc, pose, x0, -w, 0.0, 0.0, 1.0, light, alpha, 0.0, 0.0, 1.0);
  RenderUtil.vertex(vc, pose, x1, -w, 0.0, 1.0, 1.0, light, alpha, 0.0, 0.0, 1.0);
  RenderUtil.vertex(vc, pose, x1, w, 0.0, 1.0, 0.0, light, alpha, 0.0, 0.0, 1.0);
  RenderUtil.vertex(vc, pose, x0, w, 0.0, 0.0, 0.0, light, alpha, 0.0, 0.0, 1.0);
  RenderUtil.vertex(vc, pose, x0, 0.0, -w, 0.0, 1.0, light, alpha, 0.0, 1.0, 0.0);
  RenderUtil.vertex(vc, pose, x1, 0.0, -w, 1.0, 1.0, light, alpha, 0.0, 1.0, 0.0);
  RenderUtil.vertex(vc, pose, x1, 0.0, w, 1.0, 0.0, light, alpha, 0.0, 1.0, 0.0);
  RenderUtil.vertex(vc, pose, x0, 0.0, w, 0.0, 0.0, light, alpha, 0.0, 1.0, 0.0);
}

/** The light trail: three crossed strips through the last positions, thin and faint at the old end. */
function drawTrail(points, cur, ps, buf, scale) {
  if (points.length < 2) return;
  const vc = buf.getBuffer(RenderUtil.vfxGlow());
  const m = ps.last().pose();
  const n = points.length;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i].subtract(cur);
    const b = points[i + 1].subtract(cur);
    const fa = i / (n - 1);
    const fb = (i + 1) / (n - 1);
    const wa = 0.16 * scale * fa;
    const wb = 0.16 * scale * fb;
    const ca = (Math.trunc(200.0 * fa) << 24) | 16770984;
    const cb = (Math.trunc(200.0 * fb) << 24) | 16770984;
    strip(vc, m, a, b, 0.0, wa, 0.0, 0.0, wb, 0.0, ca, cb);
    strip(vc, m, a, b, wa, 0.0, 0.0, wb, 0.0, 0.0, ca, cb);
    strip(vc, m, a, b, 0.0, 0.0, wa, 0.0, 0.0, wb, ca, cb);
  }
}

function strip(vc, m, a, b, ax, ay, az, bx, by, bz, ca, cb) {
  RenderUtil.v(vc, m, a.x - ax, a.y - ay, a.z - az, ca);
  RenderUtil.v(vc, m, b.x - bx, b.y - by, b.z - bz, cb);
  RenderUtil.v(vc, m, b.x + bx, b.y + by, b.z + bz, cb);
  RenderUtil.v(vc, m, a.x + ax, a.y + ay, a.z + az, ca);
}

function easeOutBack(x) {
  const c1 = 1.9;
  const c3 = c1 + 1.0;
  return 1.0 + c3 * Math.pow(x - 1.0, 3.0) + c1 * Math.pow(x - 1.0, 2.0);
}
