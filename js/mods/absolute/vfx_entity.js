// Port of com.absolute.entity.VfxEntity: a short-lived effect entity (kind 0..15) that the
// boss spawns and the VfxRenderer draws. Synced data fields become plain properties.
import { BaseEntity } from '../world.js';

export class VfxEntity extends BaseEntity {
  static SLASH_TELL = 0;
  static SLASH = 1;
  static SPIN_TELL = 2;
  static SPIN = 3;
  static DOME = 4;
  static SIGIL = 5;
  static BEAM = 6;
  static FLASH = 7;
  static ARENA_WALL = 8;
  static SPACE_CUT = 9;
  static SHATTER = 10;
  static HOLO_CLOCK = 11;
  static STANCE = 12;
  static REAP_TELL = 13;
  static REAP_SWEEP = 14;
  static REAP_RIFT = 15;

  /** new VfxEntity(level, pos, kind, yaw, arc, radius, life, flag) — same order as the Java constructor. */
  constructor(level, pos, kind = 1, yaw = 0, arc = 150, radius = 3.5, life = 10, flag = 0) {
    super(level, 'absolute:vfx', 0.5, 0.5);
    this.noPhysics = true;
    if (pos) this.moveTo(pos.x, pos.y, pos.z);
    this.kind = kind;
    this.yawDeg = yaw;
    this.arc = arc;
    this.radius = radius;
    this.life = life;
    this.flag = flag;
    this.releaseTick = -1;
    // client-side bookkeeping used by the renderer (nanoTime values come from the viewer clock)
    this.clientBorn = level && level.env && level.env.nanoTime ? level.env.nanoTime() : 0;
    this.clientRelease = -1;
    this.clientFired = false;
    this.clientReleaseFired = false;
  }

  getKind() { return this.kind; }
  getLife() { return this.life; }
  getFlag() { return this.flag; }
  setFlag(f) { this.flag = f; }
  getRelease() { return this.releaseTick; }
  getYawDeg() { return this.yawDeg; }
  getArc() { return this.arc; }
  getRadius() { return this.radius; }

  ignoresTimeStop() {
    const k = this.kind;
    return k === 4 || k === 5 || k === 6 || k === 7 || k === 8 || k === 10 || k === 11 || k === VfxEntity.STANCE;
  }

  /** VfxEntity.beam(level, from, to, life): yaw/arc/radius carry the offset to the far end. */
  static beam(level, from, to, life) {
    const d = to.subtract(from);
    return new VfxEntity(level, from, 6, d.x, d.y, d.z, life, 0);
  }

  release() {
    if (this.releaseTick < 0) {
      this.releaseTick = this.tickCount;
      const env = this.level() && this.level().env;
      if (this.clientRelease < 0) this.clientRelease = env && env.nanoTime ? env.nanoTime() : 0;
    }
  }

  tick() {
    super.tick();
    const rel = this.releaseTick;
    if (this.tickCount > this.life || (rel >= 0 && this.tickCount > rel + 12)) this.discard();
  }
}
