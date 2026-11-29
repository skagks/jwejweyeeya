// Minimal stand-ins for Minecraft's Level / Entity / RandomSource so server-side mod logic and
// client-side renderers ported from Java can run together in the browser (one combined "side").
//
// Conventions for ported code:
//  - entities extend BaseEntity and keep the Java field/method names (tickCount, position(), getId(), discard() ...)
//  - level.isClientSide() returns false (server logic runs); client-only effects are called explicitly
//  - sounds and particles go through the level: level.playSound(null, x, y, z, 'absolute:slash', 'hostile', vol, pitch),
//    level.sendParticles('minecraft:end_rod', x, y, z, count, dx, dy, dz, speed), level.addParticle(type, x, y, z, vx, vy, vz)
//  - resource ids are plain strings 'namespace:path'
import { Vec3 } from './mc.js';

export class RandomSource {
  constructor(seed) { this.s = (seed ?? (Math.random() * 2 ** 31)) | 0; }
  _next() { // mulberry32
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  nextFloat() { return this._next(); }
  nextDouble() { return this._next(); }
  nextBoolean() { return this._next() < 0.5; }
  /** nextInt(n) in [0, n) or nextInt(a, b) in [a, b). */
  nextInt(a, b) { if (b === undefined) return a <= 0 ? 0 : Math.floor(this._next() * a); return a + Math.floor(this._next() * (b - a)); }
  nextIntBetweenInclusive(a, b) { return a + Math.floor(this._next() * (b - a + 1)); }
  nextGaussian() { let u = 0, v = 0; while (!u) u = this._next(); while (!v) v = this._next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  triangle(c, w) { return c + w * (this._next() - this._next()); }
}

export class AABB {
  constructor(x0, y0, z0, x1, y1, z1) {
    this.minX = Math.min(x0, x1); this.minY = Math.min(y0, y1); this.minZ = Math.min(z0, z1);
    this.maxX = Math.max(x0, x1); this.maxY = Math.max(y0, y1); this.maxZ = Math.max(z0, z1);
  }
  static ofSize(c, w, h, d) { return new AABB(c.x - w / 2, c.y - h / 2, c.z - d / 2, c.x + w / 2, c.y + h / 2, c.z + d / 2); }
  inflate(x, y = x, z = x) { return new AABB(this.minX - x, this.minY - y, this.minZ - z, this.maxX + x, this.maxY + y, this.maxZ + z); }
  move(x, y, z) { if (x instanceof Vec3) { z = x.z; y = x.y; x = x.x; } return new AABB(this.minX + x, this.minY + y, this.minZ + z, this.maxX + x, this.maxY + y, this.maxZ + z); }
  intersects(o) { return this.minX < o.maxX && this.maxX > o.minX && this.minY < o.maxY && this.maxY > o.minY && this.minZ < o.maxZ && this.maxZ > o.minZ; }
  contains(v) { return v.x >= this.minX && v.x < this.maxX && v.y >= this.minY && v.y < this.maxY && v.z >= this.minZ && v.z < this.maxZ; }
  getCenter() { return new Vec3((this.minX + this.maxX) / 2, (this.minY + this.maxY) / 2, (this.minZ + this.maxZ) / 2); }
}

let NEXT_ID = 1;

export class BaseEntity {
  constructor(level, type = 'entity', width = 0.6, height = 1.8) {
    this._level = level;
    this.type = type;
    this.id = NEXT_ID++;
    this.uuid = `e-${this.id}`;
    this.tickCount = 0;
    this.x = 0; this.y = 0; this.z = 0;
    this.xo = 0; this.yo = 0; this.zo = 0;
    this.yRot = 0; this.xRot = 0; this.yRotO = 0; this.xRotO = 0;
    this.yBodyRot = 0; this.yBodyRotO = 0; this.yHeadRot = 0; this.yHeadRotO = 0;
    this.deltaMovement = new Vec3(0, 0, 0);
    this.width = width; this.height = height;
    this.removed = false;
    this.noPhysics = true;
    this.noGravity = true;
    this.invisible = false;
    this.data = {};
  }
  level() { return this._level; }
  getId() { return this.id; }
  getUUID() { return this.uuid; }
  getType() { return this.type; }
  position() { return new Vec3(this.x, this.y, this.z); }
  getX() { return this.x; } getY() { return this.y; } getZ() { return this.z; }
  getPosition(pt) { return new Vec3(this.xo + (this.x - this.xo) * pt, this.yo + (this.y - this.yo) * pt, this.zo + (this.z - this.zo) * pt); }
  getEyeHeight() { return this.height * 0.85; }
  getEyePosition(pt) { const p = pt === undefined ? this.position() : this.getPosition(pt); return p.add(0, this.getEyeHeight(), 0); }
  getBbWidth() { return this.width; }
  getBbHeight() { return this.height; }
  getBoundingBox() { const w = this.width / 2; return new AABB(this.x - w, this.y, this.z - w, this.x + w, this.y + this.height, this.z + w); }
  setPos(x, y, z) { if (x instanceof Vec3) { z = x.z; y = x.y; x = x.x; } this.x = x; this.y = y; this.z = z; }
  moveTo(x, y, z, yRot, xRot) { this.setPos(x, y, z); this.xo = this.x; this.yo = this.y; this.zo = this.z; if (yRot !== undefined) { this.yRot = this.yRotO = yRot; } if (xRot !== undefined) { this.xRot = this.xRotO = xRot; } }
  teleportTo(x, y, z) { this.setPos(x, y, z); }
  getYRot() { return this.yRot; } setYRot(v) { this.yRot = v; }
  getXRot() { return this.xRot; } setXRot(v) { this.xRot = v; }
  getLookAngle() { return Vec3.directionFromRotation(this.xRot, this.yRot); }
  getViewVector(pt) { return Vec3.directionFromRotation(this.xRot, this.yRot); }
  getDeltaMovement() { return this.deltaMovement; }
  setDeltaMovement(x, y, z) { this.deltaMovement = x instanceof Vec3 ? x : new Vec3(x, y, z); }
  distanceTo(e) { return this.position().distanceTo(e.position()); }
  distanceToSqr(e) { return e instanceof Vec3 ? this.position().distanceToSqr(e) : this.position().distanceToSqr(e.position()); }
  isAlive() { return !this.removed; }
  isRemoved() { return this.removed; }
  discard() { this.removed = true; }
  kill() { this.removed = true; }
  remove() { this.removed = true; }
  isInvisible() { return this.invisible; }
  setInvisible(v) { this.invisible = v; }
  setNoGravity(v) { this.noGravity = v; }
  isNoGravity() { return this.noGravity; }
  onGround() { return this.y <= 0.0001; }
  /** Called by the level before tick() (ServerLevel.tickNonPassenger: setOldPosAndRot, then ++tickCount, then tick()). */
  setOldPosAndRot() {
    this.xo = this.x; this.yo = this.y; this.zo = this.z;
    this.yRotO = this.yRot; this.xRotO = this.xRot;
    this.yBodyRotO = this.yBodyRot; this.yHeadRotO = this.yHeadRot;
  }
  baseTick() {}
  tick() { this.baseTick(); }
}

/** The viewer's stand-in player: stands at its spot, never moves, never takes damage. */
export class DummyPlayer extends BaseEntity {
  constructor(level) {
    super(level, 'player', 0.6, 1.8);
    this.name = 'Player';
  }
  getEyeHeight() { return 1.62; }
  isSpectator() { return false; }
  isCreative() { return false; }
  isDeadOrDying() { return false; }
  getHealth() { return 20; }
  getMaxHealth() { return 20; }
  getName() { return { getString: () => this.name }; }
  hurt() { return false; }
  hasEffect() { return false; }
  addEffect() { return true; }
  removeEffect() { return true; }
  displayClientMessage() {}
  sendSystemMessage() {}
  isShiftKeyDown() { return false; }
  isUsingItem() { return false; }
}

/**
 * The level: owns entities, ticks them at 20 TPS and forwards sounds/particles/shakes to the viewer.
 * `env` = { playSound(id, x, y, z, volume, pitch), addParticle(type, x, y, z, vx, vy, vz), shake(strength, pos, radius) }
 */
export class ModWorld {
  constructor(env) {
    this.env = env;
    this.entities = [];
    this.random = new RandomSource();
    this.gameTime = 0;
    this.frozen = null; // optional (entity) => boolean, set by the host from the mod's time-stop state
    this.player = new DummyPlayer(this);
    this.entities.push(this.player);
  }
  isClientSide() { return false; }
  getGameTime() { return this.gameTime; }
  getRandom() { return this.random; }
  players() { return [this.player]; }
  getNearestPlayer() { return this.player; }
  addFreshEntity(e) { e._level = this; this.entities.push(e); if (e.onAddedToWorld) e.onAddedToWorld(); return true; }
  getEntity(id) { return this.entities.find((e) => e.id === id) || null; }
  getEntities() { return this.entities.filter((e) => !e.removed); }
  /** getEntitiesOfClass(Class, aabb?, predicate?) */
  getEntitiesOfClass(cls, box, pred) {
    return this.entities.filter((e) => !e.removed && e instanceof cls && (!box || box.intersects(e.getBoundingBox())) && (!pred || pred(e)));
  }
  playSound(_player, x, y, z, sound, _source, volume = 1, pitch = 1) {
    if (x instanceof Vec3) { pitch = _source; volume = sound; sound = y; z = x.z; y = x.y; x = x.x; }
    this.env.playSound(typeof sound === 'string' ? sound : sound && sound.id, x, y, z, volume, pitch);
  }
  playLocalSound(x, y, z, sound, _source, volume = 1, pitch = 1) { this.playSound(null, x, y, z, sound, _source, volume, pitch); }
  addParticle(type, x, y, z, vx = 0, vy = 0, vz = 0) { this.env.addParticle(type, x, y, z, vx, vy, vz); }
  addAlwaysVisibleParticle(type, _force, x, y, z, vx, vy, vz) { this.env.addParticle(type, x, y, z, vx, vy, vz); }
  /** ServerLevel.sendParticles semantics: count 0 → one particle with velocity delta*speed, else gaussian spread. */
  sendParticles(type, x, y, z, count, dx, dy, dz, speed) {
    const r = this.random;
    if (count === 0) { this.env.addParticle(type, x, y, z, dx * speed, dy * speed, dz * speed); return 1; }
    for (let i = 0; i < count; i++) {
      this.env.addParticle(type, x + r.nextGaussian() * dx, y + r.nextGaussian() * dy, z + r.nextGaussian() * dz, r.nextGaussian() * speed, r.nextGaussian() * speed, r.nextGaussian() * speed);
    }
    return count;
  }
  shake(strength, pos = null, radius = 16) { if (this.env.shake) this.env.shake(strength, pos, radius); }
  tick() {
    this.gameTime++;
    for (const e of this.entities.slice()) {
      if (e.removed) continue;
      if (this.frozen && this.frozen(e)) continue; // stopped time: frozen entities do not tick at all
      e.setOldPosAndRot();
      e.tickCount++;
      e.tick();
    }
    this.entities = this.entities.filter((e) => !e.removed);
  }
}

/** `ModSounds.SLASH` → 'absolute:slash'; works for any constant name. */
export function soundRegistry(ns) {
  return new Proxy({}, { get: (_, k) => (typeof k === 'string' ? `${ns}:${k.toLowerCase()}` : undefined) });
}
