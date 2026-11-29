// Port of com.absolute.entity.AbsoluteEntity (and AbsoluteEcho): the boss's server AI with every VFX entity,
// clock field, clock hand, sound, particle, animation and blade cue it produces, plus the client-side bits the
// renderers read (clientAnimId/clientAnimStart, halo, blade and pose caches, walkAnimation).
//
// Preview rules (see the report in the integrator's notes):
//  - nothing is ever hurt: hurt/strike/sectorHit/bandHit/erase deal no damage (their VFX and sounds stay);
//  - boss bar, packets, arena building, encounter/death-count bookkeeping, music, drops, advancements, TaCZ: gone;
//    payloads become calls on env.timeState (TimeStopPayload, CinematicPayload, DoomPayload, BossBarPayload);
//  - the world is a flat floor at y = 0 (blocks below 0 are solid); the target is the level's DummyPlayer;
//  - vanilla Mob behaviour the AI leans on (PathNavigation.moveTo/stop, MoveControl, LookControl,
//    BodyRotationControl, LookAtPlayerGoal, RandomLookAroundGoal, LivingEntity.travel and WalkAnimationState)
//    is emulated below with vanilla constants.
import { Vec3, Mth } from '../mc.js';
import { BaseEntity, AABB, RandomSource, DummyPlayer } from '../world.js';
import { VfxEntity } from './vfx_entity.js';
import { ClockFieldEntity } from './clock_field.js';
import { ClockHandEntity } from './clock_hand.js';
import { TimeState, TimeStopPayload, CinematicPayload, BossBarPayload, DoomPayload, Effects } from './time_state.js';

// ------------------------------------------------------------------ registries
const ModSounds = {
  TICK: 'absolute:tick',
  TIME_STOP: 'absolute:time_stop',
  TIME_RESUME: 'absolute:time_resume',
  CHIME: 'absolute:chime',
  BLINK: 'absolute:blink',
  SLASH: 'absolute:slash',
  PARRY: 'absolute:parry',
  SHATTER: 'absolute:shatter',
  TIME_BREAK: 'absolute:time_break',
  SPACE_CUT: 'absolute:space_cut',
  REWIND: 'absolute:rewind',
  SLOW_FIELD: 'absolute:slow_field',
  BLADE_DRAW: 'absolute:blade_draw',
  BLADE_VANISH: 'absolute:blade_vanish',
  HAND_LAUNCH: 'absolute:hand_launch',
  ECHO_APPEAR: 'absolute:echo_appear',
  ECHO_MERGE: 'absolute:echo_merge',
  CIRCLE_MARK: 'absolute:circle_mark',
  CIRCLE_RESOLVE: 'absolute:circle_resolve',
  DOOM_BELL: 'absolute:doom_bell',
  SCYTHE_SLASH: 'absolute:scythe_slash',
  GREATSWORD_SLASH: 'absolute:greatsword_slash',
};
const SoundEvents = {
  ILLUSIONER_MIRROR_MOVE: 'minecraft:entity.illusioner.mirror_move',
  HOSTILE_DEATH: 'minecraft:entity.hostile.death',
};
const ModParticles = { STAR: 'absolute:star', CLOCK_SPARK: 'absolute:clock_spark' };
const POOF = 'minecraft:poof';
const DUST = 'minecraft:dust';
const { CHRONO_LOCK, TIME_DILATION, TIME_HASTE } = Effects;

// ------------------------------------------------------------------ small helpers
const DEG = Math.PI / 180;
const toRadians = (d) => d * DEG;
const toDegrees = (r) => r / DEG;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
/** Java int division. */
const idiv = (a, b) => Math.trunc(a / b);
/** Java Math.round(float). */
const jround = (v) => Math.floor(v + 0.5);
const wrapDegrees = (d) => Mth.wrapDegrees(d);
const degreesDifference = (a, b) => wrapDegrees(b - a);
function rotateIfNecessary(current, target, max) {
  const f = degreesDifference(current, target);
  return target - clamp(f, -max, max);
}
function rotateTowards(from, to, max) {
  return from + clamp(wrapDegrees(to - from), -max, max);
}
const boxAt = (c) => new AABB(c.x, c.y, c.z, c.x, c.y, c.z);
const isPlayer = (e) => e instanceof DummyPlayer || (e && e.type === 'player');
const isSpectator = (e) => !!(e && typeof e.isSpectator === 'function' && e.isSpectator());
const FALLBACK_TS = new TimeState();
const FLOOR_Y = 0;

/** ServerLevel.sendParticles for dust options (the level's sendParticles only takes plain particle types). */
function sendDust(level, rgb, scale, x, y, z, count, dx, dy, dz, speed) {
  const env = level.env;
  const opts = { color: rgb, scale };
  const emit = (px, py, pz, vx, vy, vz) => {
    if (env && typeof env.addParticleWithOptions === 'function') env.addParticleWithOptions(DUST, opts, px, py, pz, vx, vy, vz);
    else level.addParticle(DUST, px, py, pz, vx, vy, vz);
  };
  if (count === 0) { emit(x, y, z, dx * speed, dy * speed, dz * speed); return; }
  const r = level.random;
  for (let i = 0; i < count; i++) {
    emit(x + r.nextGaussian() * dx, y + r.nextGaussian() * dy, z + r.nextGaussian() * dz, r.nextGaussian() * speed, r.nextGaussian() * speed, r.nextGaussian() * speed);
  }
}

/** Collections.shuffle with the boss's random. */
function shuffle(list, random) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = random.nextInt(i + 1);
    const t = list[i]; list[i] = list[j]; list[j] = t;
  }
}

// ------------------------------------------------------------------ the gauge (no players to fill it here)
/** ChronoGauge constants and its one pure helper. */
export const ChronoGauge = {
  MAX: 100,
  COST_RESIST: 100, COST_PARRY: 15, COST_REWIND: 35, COST_FIELD: 25,
  DRAIN_SLASH: 15, DRAIN_HAND: 8, DRAIN_WAVE: 8, DRAIN_SHARE: 20,
  missMargin(dist, reach, angle, half) {
    if (angle <= half) return dist - reach;
    const e = toRadians(Math.min(angle - half, 90.0));
    const along = dist * Math.cos(e), across = dist * Math.sin(e);
    const edge = along <= reach ? across : Math.sqrt((along - reach) * (along - reach) + across * across);
    return edge - 0.3;
  },
};

/**
 * Stand-in for the boss's ChronoGauge (Starpower). The dummy player never parries, grazes or spends it; a preview
 * can arm a parry with armParry() so the next blow (or hand) that reaches the player is parried.
 */
export class PreviewGauge {
  constructor(boss) { this.boss = boss; this.parryArmed = 0; }
  armParry(n = 1) { this.parryArmed = Math.max(this.parryArmed, n | 0); }
  get() { return 0; }
  graze() {}
  drain() {}
  tickRegen() {}
  tickParries() {}
  consumeParry() {
    if (this.parryArmed > 0) { this.parryArmed--; return true; }
    return false;
  }
  sync() {}
  reset() { this.parryArmed = 0; }
}

// ------------------------------------------------------------------ vanilla mob plumbing
/** net.minecraft.world.entity.WalkAnimationState */
export class WalkAnimationState {
  constructor() { this.speedOld = 0; this._speed = 0; this._position = 0; }
  setSpeed(s) { this._speed = s; }
  update(movement, multiplier) {
    this.speedOld = this._speed;
    this._speed += (movement - this._speed) * multiplier;
    this._position += this._speed;
  }
  speed(pt) { return pt === undefined ? this._speed : Mth.lerp(pt, this.speedOld, this._speed); }
  position(pt) { return pt === undefined ? this._position : this._position - this._speed * (1 - pt); }
  isMoving() { return this._speed > 1.0e-5; }
}

class LookControl {
  constructor(mob) {
    this.mob = mob;
    this.wantedX = 0; this.wantedY = 0; this.wantedZ = 0;
    this.yMaxRotSpeed = 0; this.xMaxRotAngle = 0;
    this.lookAtCooldown = 0;
  }
  /** setLookAt(entity, yMax, xMax) | setLookAt(Vec3) | setLookAt(x, y, z, yMax = 10, xMax = 40) */
  setLookAt(a, b, c, d, e) {
    if (a instanceof Vec3) { this.setLookAt(a.x, a.y, a.z); return; }
    if (a && typeof a === 'object') {
      const y = typeof a.getEyePosition === 'function' ? a.getEyePosition().y : a.getY();
      this.setLookAt(a.getX(), y, a.getZ(), b, c);
      return;
    }
    this.wantedX = a; this.wantedY = b; this.wantedZ = c;
    this.yMaxRotSpeed = d === undefined ? this.mob.getHeadRotSpeed() : d;
    this.xMaxRotAngle = e === undefined ? this.mob.getMaxHeadXRot() : e;
    this.lookAtCooldown = 2;
  }
  tick() {
    const m = this.mob;
    m.setXRot(0.0);
    if (this.lookAtCooldown > 0) {
      this.lookAtCooldown--;
      const dx = this.wantedX - m.getX(), dz = this.wantedZ - m.getZ();
      if (Math.sqrt(dx * dx + dz * dz) > 1.0e-5) {
        m.yHeadRot = rotateTowards(m.yHeadRot, toDegrees(Math.atan2(dz, dx)) - 90.0, this.yMaxRotSpeed);
      }
      const dy = this.wantedY - m.getEyeY(), h = Math.sqrt(dx * dx + dz * dz);
      if (Math.abs(dy) > 1.0e-5 || Math.abs(h) > 1.0e-5) {
        m.setXRot(rotateTowards(m.getXRot(), -toDegrees(Math.atan2(dy, h)), this.xMaxRotAngle));
      }
    } else {
      m.yHeadRot = rotateTowards(m.yHeadRot, m.yBodyRot, 10.0);
    }
    if (!m.getNavigation().isDone()) m.yHeadRot = rotateIfNecessary(m.yHeadRot, m.yBodyRot, m.getMaxHeadYRot());
  }
}

class MoveControl {
  constructor(mob) { this.mob = mob; this.wantedX = 0; this.wantedY = 0; this.wantedZ = 0; this.speedModifier = 0; this.operation = 0; }
  setWantedPosition(x, y, z, speed) { this.wantedX = x; this.wantedY = y; this.wantedZ = z; this.speedModifier = speed; this.operation = 1; }
  hasWanted() { return this.operation === 1; }
  tick() {
    const m = this.mob;
    if (this.operation === 1) {
      this.operation = 0;
      const dx = this.wantedX - m.getX(), dy = this.wantedY - m.getY(), dz = this.wantedZ - m.getZ();
      if (dx * dx + dy * dy + dz * dz < 2.5000003e-7) { m.zza = 0; return; }
      const yaw = toDegrees(Math.atan2(dz, dx)) - 90.0;
      m.setYRot(MoveControl.rotlerp(m.getYRot(), yaw, 90.0));
      m.setSpeed(this.speedModifier * m.getMovementSpeed());
    } else {
      m.zza = 0;
    }
  }
  static rotlerp(from, to, max) {
    let f = wrapDegrees(to - from);
    if (f > max) f = max;
    if (f < -max) f = -max;
    let r = from + f;
    if (r < 0) r += 360;
    else if (r > 360) r -= 360;
    return r;
  }
}

/** Ground navigation on the flat floor: a straight path to a node next to the target, followed until reached. */
class PathNavigation {
  constructor(mob) { this.mob = mob; this.path = null; this.speedModifier = 1; }
  moveTo(t, speed) {
    const m = this.mob;
    const p = t instanceof Vec3 ? t : t.position();
    // createPath(entity, accuracy 1): the path ends on the node beside the target, on her side
    const d = new Vec3(m.getX() - p.x, 0, m.getZ() - p.z);
    const back = d.lengthSqr() > 1.0e-4 ? d.normalize() : new Vec3(0, 0, 0);
    const end = t instanceof Vec3 ? p : p.add(back.scale(1.0));
    this.path = { x: end.x, y: Math.max(FLOOR_Y, p.y), z: end.z, dx: end.x - m.getX(), dz: end.z - m.getZ() };
    this.speedModifier = speed;
    return true;
  }
  stop() { this.path = null; }
  isDone() { return this.path == null; }
  tick() {
    const p = this.path;
    if (!p) return;
    const m = this.mob;
    const dx = p.x - m.getX(), dz = p.z - m.getZ();
    // maxDistanceToWaypoint = 0.75 - width / 2 for her 0.6 wide box; or she ran past the node
    if (dx * dx + dz * dz < 0.45 * 0.45 || dx * p.dx + dz * p.dz < 0) { this.path = null; return; }
    m.moveControl.setWantedPosition(p.x, p.y, p.z, this.speedModifier);
  }
}

class BodyRotationControl {
  constructor(mob) { this.mob = mob; this.headStableTime = 0; this.lastStableYHeadRot = 0; }
  clientTick() {
    const m = this.mob;
    if (this.isMoving()) {
      m.yBodyRot = m.getYRot();
      m.yHeadRot = rotateIfNecessary(m.yHeadRot, m.yBodyRot, m.getMaxHeadYRot());
      this.lastStableYHeadRot = m.yHeadRot;
      this.headStableTime = 0;
    } else if (Math.abs(m.yHeadRot - this.lastStableYHeadRot) > 15.0) {
      this.headStableTime = 0;
      this.lastStableYHeadRot = m.yHeadRot;
      m.yBodyRot = rotateIfNecessary(m.yBodyRot, m.yHeadRot, m.getMaxHeadYRot());
    } else {
      this.headStableTime++;
      if (this.headStableTime > 10) {
        const f = clamp((this.headStableTime - 10) / 10.0, 0.0, 1.0);
        m.yBodyRot = rotateIfNecessary(m.yBodyRot, m.yHeadRot, m.getMaxHeadYRot() * (1.0 - f));
      }
    }
  }
  isMoving() {
    const m = this.mob;
    const dx = m.getX() - m.xo, dz = m.getZ() - m.zo;
    return dx * dx + dz * dz > 2.5000003e-7;
  }
}

// ------------------------------------------------------------------ the boss
const CUT_HEIGHTS = [0.1, 0.9, -0.5, 0.5, 1.3, -0.2, 0.7, 0.3];
const SPOT_TINT = [0xffd27a, 0xbfe6ff, 0xff6a6a]; // hour, minute, second
const REAP_IN = 2.8, REAP_OUT = 13.0, REAP_NEAR = 3.6, REAP_ARC = 120.0;
const SLASH_ARC = 150.0, SLASH_RADIUS = 3.8, SPIN_RADIUS = 4.2;
const CAGE_RADIUS = 3.6;
const RING_R = 7.5;
const RING_PARRY_FROM = 72;
const FALL_R = 3.2;
const ECHO_HEALTH = 0.6;
const MERGE_TICKS = 12, SPLIT_TICKS = 14;
const HISTORY = 100;
const BASE_HEALTH = 800.0, HEALTH_MULT = 10.0;
const ARENA_RADIUS = 24;
const HEALTH_CAP = 1024.0;

export class AbsoluteEntity extends BaseEntity {
  static MAX_HP = 800.0;
  static SUMMON_TICKS = 306;
  static BLOW_MIN = 66.0;
  static BLOW_MAX = 70.0;
  static PIERCE = 0.2;
  static ARMOR_WEAR = 2.0;
  static SHIELD_WEAR = 4.0;
  static INTRO_HUD_TICKS = 130;
  static A_NONE = 0;
  static A_BLINK_SLASH = 1;
  static A_SLOW_FIELD = 2;
  static A_STOPPED_MOMENT = 3;
  static A_THE_WORLD = 4;
  static A_REWIND = 5;
  static A_PHASE = 6;
  static A_ACCEL = 7;
  static A_STAGGER = 8;
  static A_FORESIGHT = 9;
  static A_PAST_TRAIL = 10;
  static A_SYNC = 11;
  static A_MINUTE_FALL = 12;
  static A_TRINITY = 13;
  static A_REAP = 14;
  static ANIM_SLASH = 1;
  static ANIM_CAST = 2;
  static ANIM_CAST_WORLD = 3;
  static ANIM_REWIND = 4;
  static ANIM_PHASE = 5;
  static ANIM_SLASH_ALT = 6;
  static ANIM_SLASH_SPIN = 7;
  static ANIM_SLASH_CHARGE = 8;
  static ANIM_HAND_CAST = 9;
  static ANIM_TIME_BREAK = 10;
  static ANIM_STAGGER = 11;
  static ANIM_RING_CAST = 12;
  static ANIM_REAP = 13;
  static ANIM_REAP_CHARGE = 14;
  static ANIM_REAP_BACK = 15;
  static ANIM_REAP_SPIN = 16;
  static ANIM_REAP_CHARGE_BACK = 17;
  static BLADE_NONE = 0;
  static BLADE_SWORD = 1;
  static BLADE_GREAT = 2;
  static BLADE_SCYTHE = 3;
  static DOOM_NORMAL = 60.0;
  static DOOM_HASTE = 300.0;
  static DOOM_SLOW = 15.0;
  static DOOM_REWIND = -180.0;
  static DOOM_PERIOD = 43200.0 / 11.0;
  static DOOM_START = 6.0 * 3600.0;
  static DOOM_WARN = (43200.0 / 11.0) * 30.0 / 360.0;
  static V_FUTURE = 1;
  static V_PAST = 2;
  /** Summon ticks at which space tears open, and by which she has fully taken shape (see AbsoluteRenderer). */
  static SUMMON_TEAR = 58;
  static SUMMON_FORMED = 140;

  constructor(level, type = 'absolute:absolute') {
    super(level, type, 0.6, 1.95);
    this.isAbsoluteBoss = true;
    this.noPhysics = false;
    this.noGravity = false;
    this.random = new RandomSource();
    // ---- synced data
    this._phase = 1;
    this._action = 0;
    this._summon = AbsoluteEntity.SUMMON_TICKS;
    this._anim = 0;
    this._variant = 0;
    this._blade = AbsoluteEntity.BLADE_NONE;
    // ---- LivingEntity / Mob state
    this.maxHealth = AbsoluteEntity.MAX_HP;
    this.health = AbsoluteEntity.MAX_HP;
    this.dead = false;
    this.speed = 0;
    this.xxa = 0;
    this.zza = 0;
    this.baseMovementSpeed = 0.3;
    this.hasAccelModifier = false;
    this.fallDistance = 0;
    this.hasImpulse = false;
    this._onGround = true;
    this.walkAnimation = new WalkAnimationState();
    this.lookControl = new LookControl(this);
    this.moveControl = new MoveControl(this);
    this.navigation = new PathNavigation(this);
    this.bodyRotationControl = new BodyRotationControl(this);
    this.target = null;
    this._lookGoal = null;
    // ---- AbsoluteEntity fields
    this.gauge = new PreviewGauge(this);
    this.staggerTicks = 0;
    this.doomPending = false;
    this.doomActive = false;
    this.doomClocks = new Map();
    this.doomStruck = new Set();
    this.worldCaught = [];
    this.doomSyncTick = 0;
    this.hpScale = 1.0;
    this.animCounter = 0;
    this.actionTicks = 0;
    this.globalCooldown = 40;
    this.slowFieldCd = 120;
    this.stoppedCd = 100;
    this.worldCd = 80;
    this.accelCd = 140;
    this.reapCd = 160;
    this.reapAt = null;
    this.reapYaw = 0;
    this.reapStart = 0;
    this.comboIndex = 0;
    this.comboLen = 0;
    this.stepTick = 0;
    this.slashAt = Vec3.ZERO;
    this.slashYaw = 0;
    this.dome = null;
    this.rewindUsedThisPhase = false;
    this.pendingPhase = false;
    this.bypassPhaseLock = false;
    this.loading = false;
    this.deathTicks = 0;
    this.posHistory = new Array(HISTORY).fill(null);
    this.hpHistory = new Float64Array(HISTORY);
    this.historyIndex = 0;
    this.historyCount = 0;
    this.rewindPath = null;
    this.rewindHeal = 0;
    this.lockedPlayers = [];
    this.placedHands = [];
    this.storedDamage = new Map();
    this.lockedAt = new Map();
    this.lockRoundRobin = 0;
    this.timeStopped = false;
    this.accelField = null;
    this.cageMain = null;
    this.launchStagger = 1;
    this.handDelay = 2;
    this.cageTurn = 0;
    this.handSpeed = 0.95;
    this.gapMarks = [];
    this.handParry = new Set();
    this.ringParried = false;
    this.nightHold = -1;
    this.skipShow = 0;
    // phase 4 / party patterns
    this.syncCd = 300;
    this.fallCd = 240;
    this.trinityCd = 400;
    this.partyProps = [];
    this.holo = null;
    this.syncAt = [0, 0, 0];
    this.syncMarks = [null, null, null];
    this.syncCount = 0;
    this.fallAt = null;
    this.fallShare = 0;
    this.trinityRole = new Map();
    this.trinityZone = [null, null, null];
    this.partySize = 1;
    this.futureId = null;
    this.pastId = null;
    this.futureDown = false;
    this.pastDown = false;
    this.echoWait = 0;
    this.masterId = null;
    this.assignedId = null;
    this.echoCd = 60;
    this.mergeState = 0;
    this.mergeTick = 0;
    this.mergeFrom = null;
    this.splitTo = null;
    this.trail = [];
    this.echoMarks = [null, null, null, null, null];
    // ---- client-side state the renderers keep on her
    this.haloAlpha = 0;
    /** Client: how far her sword is drawn (0 sheathed in light .. 1 in hand). */
    this.bladeAlpha = 0;
    this.bladeWield = false;
    this.bladeEvent = 0;
    this.bladeGone = 0;
    this.bladeSeen = -100;
    this.bladeKind = AbsoluteEntity.BLADE_SWORD;
    this.bladeOldKind = AbsoluteEntity.BLADE_SWORD;
    this.haloSpin = 0;
    this.clientAnimId = 0;
    this.clientAnimStart = 0;
    this.clientPoseCache = new Float32Array(21);
    this.clientPoseInit = false;
    // ---- preview controls
    /** true: her own AI picks attacks (the game); false: she only moves/looks until an action is forced. */
    this.autoMode = true;
    /** Auto mode only: every this many fighting ticks her phase floor "breaks" (0 = never, as without damage). */
    this.autoPhaseEvery = 0;
    this._autoPhaseTicks = 0;
    /** Forced action an echo starts as soon as it is free. */
    this.queuedAction = 0;
    this._hooks = [];
    /** Optional arena centre (the altar block centre + 1 up, as Arena.center() + (0.5, 1, 0.5)); null = none. */
    this.arenaCenterPos = null;
  }

  onAddedToWorld() {
    this.ts().install(this.level());
    if (!this.isEcho()) this.ts().onBossBar(new BossBarPayload(this.getUUID(), this.getPhase(), false));
  }

  // ================================================================ entity plumbing
  ts() {
    const env = this.level() && this.level().env;
    return (env && env.timeState) || FALLBACK_TS;
  }
  getRandom() { return this.random; }
  getScale() { return 1.0; }
  getHeadRotSpeed() { return 10; }
  getMaxHeadXRot() { return 40; }
  getMaxHeadYRot() { return 75; }
  getMovementSpeed() { return this.baseMovementSpeed * (this.hasAccelModifier ? 2.5 : 1.0); }
  setSpeed(s) { this.speed = s; this.zza = s; }
  getEyeY() { return this.getY() + this.getEyeHeight(); }
  getNavigation() { return this.navigation; }
  getLookControl() { return this.lookControl; }
  getMoveControl() { return this.moveControl; }
  getTarget() { return this.target; }
  setTarget(t) { this.target = t; }
  onGround() { return this._onGround; }
  getRandomX(s) { return this.getX() + this.getBbWidth() * (2.0 * this.random.nextDouble() - 1.0) * s; }
  getRandomY() { return this.getY() + this.getBbHeight() * this.random.nextDouble(); }
  getRandomZ(s) { return this.getZ() + this.getBbWidth() * (2.0 * this.random.nextDouble() - 1.0) * s; }
  getBoundingBoxForCulling() { return this.getBoundingBox().inflate(1.0, this.isSummoning() ? 5.0 : 1.0, 1.0); }
  causeFallDamage() { return false; }
  removeWhenFarAway() { return false; }
  hurt() { return false; }
  isInvulnerableTo() { return true; }

  getHealth() { return this.health; }
  getMaxHealth() { return this.maxHealth; }
  isDeadOrDying() { return this.health <= 0; }
  isAlive() { return !this.removed && this.health > 0; }

  setHealth(v) {
    if (!this.bypassPhaseLock && !this.loading && !this.isEcho()) {
      const floor = this.phaseFloor(this.getPhase());
      if (floor > 0 && v < floor && this.getHealth() >= floor) {
        v = floor;
        this.pendingPhase = true;
      }
    }
    this.health = clamp(v, 0, this.getMaxHealth());
  }

  barProgress() {
    const q = this.getMaxHealth() / 4.0;
    const top = this.getMaxHealth() - q * (this.getPhase() - 1);
    const p = clamp((this.getHealth() - (top - q)) / q, 0.0, 1.0);
    return this.getAction() === 6 ? p * clamp((this.actionTicks - 10) / 30.0, 0.0, 1.0) : p;
  }

  phaseFloor(ph) {
    // four phases, a quarter of her health each
    return ph >= 1 && ph <= 3 ? (this.getMaxHealth() * (4 - ph)) / 4.0 : 0.0;
  }

  getVariant() { return this._variant; }
  /** One of the two that split off from her in phase 4 (see AbsoluteEcho). */
  isEcho() { return false; }
  getPhase() { return this._phase; }
  getAction() { return this._action; }
  getSummonTicks() { return this._summon; }
  isSummoning() { return this.getSummonTicks() > 0; }
  getBladeKind() { return this._blade; }
  getDeathTicks() { return this.deathTicks; }

  /** Takes up (or puts away) a blade; the client draws it out of light, swaps it, or lets it vanish. */
  wield(kind) { this._blade = kind; }

  playAnim(id) {
    this.animCounter = (this.animCounter + 1) & 8388607;
    this._anim = (this.animCounter << 5) | id;
    this.onSyncedDataUpdated('anim');
  }

  /** The client's reaction to synced data (here run straight away). */
  onSyncedDataUpdated(key) {
    if (key === 'anim') {
      this.clientAnimId = this._anim & 31;
      this.clientAnimStart = this.tickCount;
    }
  }

  // ================================================================ LivingEntity.tick
  tick() {
    super.tick();
    if (this.isDeadOrDying()) this.tickDeath();
    if (!this.removed) this.aiStep();
    if (!this.removed) {
      this.bodyRotationControl.clientTick();
      this.normalizeRotO();
      // client side of AbsoluteEntity.tick()
      this.clientEffects();
    }
    this.runHooks();
  }

  aiStep() {
    const v = this.getDeltaMovement();
    this.setDeltaMovement(Math.abs(v.x) < 0.003 ? 0 : v.x, Math.abs(v.y) < 0.003 ? 0 : v.y, Math.abs(v.z) < 0.003 ? 0 : v.z);
    if (this.isDeadOrDying()) {
      this.xxa = 0;
      this.zza = 0;
    } else {
      this.serverAiStep();
    }
    this.xxa *= 0.98;
    this.zza *= 0.98;
    this.travel();
  }

  serverAiStep() {
    this.tickLookGoals();
    this.navigation.tick();
    this.customServerAiStep();
    this.moveControl.tick();
    this.lookControl.tick();
  }

  /** LookAtPlayerGoal(Player, 32) at priority 8, RandomLookAroundGoal at 9. */
  tickLookGoals() {
    const g = this._lookGoal;
    if (g) {
      if (g.kind === 'player') {
        const p = g.target;
        if (!p.isAlive() || this.distanceToSqr(p) > 32.0 * 32.0 || g.time <= 0) this._lookGoal = null;
        else { this.lookControl.setLookAt(p.getX(), p.getEyePosition().y, p.getZ()); g.time--; }
      } else if (g.time <= 0) {
        this._lookGoal = null;
      } else {
        this.lookControl.setLookAt(this.getX() + g.rx, this.getEyeY(), this.getZ() + g.rz);
        g.time--;
      }
    }
    if ((!this._lookGoal || this._lookGoal.kind === 'random') && this.random.nextFloat() < 0.02) {
      const t = this.getTarget() || this.nearestPlayer(32.0);
      if (t) this._lookGoal = { kind: 'player', target: t, time: 40 + this.random.nextInt(40) };
    }
    if (!this._lookGoal && this.random.nextFloat() < 0.02) {
      const a = Math.PI * 2 * this.random.nextDouble();
      this._lookGoal = { kind: 'random', rx: Math.cos(a), rz: Math.sin(a), time: 20 + this.random.nextInt(20) };
    }
  }

  /** LivingEntity.travel on the flat floor, then calculateEntityAnimation (walkAnimation). */
  travel() {
    const blockFriction = 0.6;
    const onGround = this._onGround;
    const keep = onGround ? blockFriction * 0.91 : 0.91;
    const amount = onGround ? this.speed * (0.21600002 / (blockFriction * blockFriction * blockFriction)) : 0.02;
    let v = this.getDeltaMovement();
    const ix = this.xxa, iz = this.zza;
    const l2 = ix * ix + iz * iz;
    if (l2 >= 1.0e-7) {
      const n = l2 > 1.0 ? 1 / Math.sqrt(l2) : 1;
      const sx = ix * n * amount, sz = iz * n * amount;
      const s = Math.sin(this.getYRot() * DEG), c = Math.cos(this.getYRot() * DEG);
      v = v.add(sx * c - sz * s, 0, sz * c + sx * s);
    }
    v = this.move(v);
    let vy = v.y;
    if (!this.isNoGravity()) vy -= 0.08;
    this.setDeltaMovement(v.x * keep, vy * 0.98, v.z * keep);
    const dx = this.getX() - this.xo, dz = this.getZ() - this.zo;
    this.walkAnimation.update(Math.min(Math.sqrt(dx * dx + dz * dz) * 4.0, 1.0), 0.4);
  }

  /** Entity.move(SELF): the only collision is the floor at y = 0. Returns the movement after collision. */
  move(v) {
    if (this.noPhysics) {
      this.setPos(this.getX() + v.x, this.getY() + v.y, this.getZ() + v.z);
      return v;
    }
    let cy = v.y;
    if (cy < 0 && this.getY() + cy < FLOOR_Y) cy = Math.min(0, FLOOR_Y - this.getY());
    const vertical = cy !== v.y;
    this._onGround = vertical && v.y < 0;
    this.setPos(this.getX() + v.x, this.getY() + cy, this.getZ() + v.z);
    if (this._onGround) this.fallDistance = 0;
    return vertical ? new Vec3(v.x, 0, v.z) : v;
  }

  normalizeRotO() {
    while (this.yRot - this.yRotO < -180) this.yRotO -= 360;
    while (this.yRot - this.yRotO >= 180) this.yRotO += 360;
    while (this.yBodyRot - this.yBodyRotO < -180) this.yBodyRotO -= 360;
    while (this.yBodyRot - this.yBodyRotO >= 180) this.yBodyRotO += 360;
    while (this.xRot - this.xRotO < -180) this.xRotO -= 360;
    while (this.xRot - this.xRotO >= 180) this.xRotO += 360;
    while (this.yHeadRot - this.yHeadRotO < -180) this.yHeadRotO -= 360;
    while (this.yHeadRot - this.yHeadRotO >= 180) this.yHeadRotO += 360;
  }

  // ================================================================ world queries
  nearestPlayer(range, pred = (p) => p.isAlive() && !isSpectator(p)) {
    let best = null, bd = Infinity;
    for (const p of this.level().players()) {
      if (pred && !pred(p)) continue;
      const d = this.distanceToSqr(p);
      if ((range < 0 || d < range * range) && d < bd) { bd = d; best = p; }
    }
    return best;
  }
  playerByUUID(id) {
    if (id == null) return null;
    for (const p of this.level().players()) if (p.getUUID() === id) return p;
    return null;
  }
  entityByUUID(id) {
    if (id == null) return null;
    return this.level().getEntities().find((e) => e.getUUID() === id) || null;
  }
  playersNear(range) {
    return this.level().players().filter((p) => p.distanceToSqr(this) < range * range);
  }
  /** Is this the player whose screen the viewer shows? (Packets "sent to" a player reach env.timeState.) */
  isClientPlayer(p) {
    const env = this.level().env;
    const me = (env && env.player) || this.level().player;
    return !!p && (p === me || (!me && isPlayer(p)));
  }
  hasEffectOn(e, id) {
    return this.ts().hasEffect(e, id) || (typeof e.hasEffect === 'function' && e.hasEffect(id) === true);
  }
  addEffectOn(e, id, duration) {
    this.ts().addEffect(e, id, duration);
    if (typeof e.addEffect === 'function') e.addEffect({ effect: id, duration, amplifier: 0, ambient: false, visible: true, showIcon: true });
  }
  removeEffectOn(e, id) {
    this.ts().removeEffect(e, id);
    if (typeof e.removeEffect === 'function') e.removeEffect(id);
  }
  /** Player.playNotifySound: only that player hears it (here: played at the player). */
  playNotifySound(p, sound, vol, pitch) {
    this.level().playSound(null, p.getX(), p.getY(), p.getZ(), sound, 'hostile', vol, pitch);
  }

  // ================================================================ server AI
  customServerAiStep() {
    const level = this.level();
    const held = this.getAction();
    if (held !== AbsoluteEntity.A_BLINK_SLASH && held !== 4 && held !== AbsoluteEntity.A_ACCEL && held !== AbsoluteEntity.A_FORESIGHT
      && held !== AbsoluteEntity.A_REAP && this.getBladeKind() !== AbsoluteEntity.BLADE_NONE) {
      this.wield(AbsoluteEntity.BLADE_NONE); // out of her cutting patterns: the blade is put away
    }
    if (this.isEcho()) {
      this.tickEcho(level);
      return;
    }
    this.holdNight(level);
    const summon = this.getSummonTicks();
    if (summon > 0) {
      this.tickSummon(level, summon);
      this._summon = summon - 1;
      return;
    }
    this.recordHistory();
    this.tickDoom(level);
    this.gauge.tickRegen(this.fighters());
    this.gauge.tickParries(level);
    this.tickEchoes(level);
    if (this.autoMode && this.doomPending && this.getPhase() >= 3 && this.staggerTicks <= 0) {
      const a = this.getAction();
      if (a === 1 || a === 2 || a === 3 || a === 7 || a === AbsoluteEntity.A_SYNC || a === AbsoluteEntity.A_MINUTE_FALL
        || a === AbsoluteEntity.A_TRINITY || a === AbsoluteEntity.A_REAP) {
        if (a === 3) this.stoppedCd = Math.max(this.stoppedCd, 200);
        this.interruptAction(); // the hour has come: whatever she was doing stops
      }
    }
    if (this.slowFieldCd > 0) this.slowFieldCd--;
    if (this.stoppedCd > 0) this.stoppedCd--;
    if (this.worldCd > 0) this.worldCd--;
    if (this.reapCd > 0) this.reapCd--;
    if (this.accelCd > 0) this.accelCd--;
    if (this.syncCd > 0) this.syncCd--;
    if (this.fallCd > 0) this.fallCd--;
    if (this.trinityCd > 0) this.trinityCd--;

    // preview: without damage her phase floors never break; auto mode can break one every autoPhaseEvery ticks
    if (this.autoMode && this.autoPhaseEvery > 0 && this.getPhase() < 4 && this.getAction() !== 6) {
      if (++this._autoPhaseTicks >= this.autoPhaseEvery) {
        this._autoPhaseTicks = 0;
        this.pendingPhase = true;
      }
    }

    if (this.pendingPhase && this.getAction() !== 6) {
      this.pendingPhase = false;
      this.interruptAction();
      this.startAction(6);
    }

    let t = this.getTarget();
    if (t != null && (!t.isAlive() || (isPlayer(t) && isSpectator(t)) || t.distanceToSqr(this) > 4096.0)) {
      this.setTarget(null);
      t = null;
    }
    if (t == null) {
      const p = this.nearestPlayer(40.0);
      if (p != null) {
        this.setTarget(p);
        t = p;
      }
    }

    if (this.staggerTicks > 0 && this.getAction() !== 0 && this.getAction() !== 8) {
      this.staggerTicks = 0; // a phase change outranks reeling
    }

    if (this.staggerTicks > 0) {
      this.tickStagger(level);
    } else {
      switch (this.getAction()) {
        case 0:
        case 8:
          if (this.getAction() === 8) this._action = 0;
          this.tickIdle(level, t);
          break;
        case 1: this.tickBlinkSlash(level, t); break;
        case 2: this.tickSlowField(level, t); break;
        case 3: this.tickStoppedMoment(level); break;
        case 4: this.tickTheWorld(level); break;
        case 5: this.tickRewind(level); break;
        case 6: this.tickPhase(level); break;
        case 7: this.tickAccel(level, t); break;
        case AbsoluteEntity.A_SYNC: this.tickSync(level); break;
        case AbsoluteEntity.A_MINUTE_FALL: this.tickMinuteFall(level); break;
        case AbsoluteEntity.A_TRINITY: this.tickTrinity(level); break;
        case AbsoluteEntity.A_REAP: this.tickReap(level, t); break;
        default: this.startAction(0);
      }
    }
    this.actionTicks++;
  }

  tickIdle(level, t) {
    if (t == null) {
      this.getNavigation().stop();
      return;
    }
    this.getLookControl().setLookAt(t, 30.0, 30.0);
    const d = this.distanceTo(t);
    if (d > 3.0) this.getNavigation().moveTo(t, 1.0);
    else this.getNavigation().stop();
    if (!this.autoMode) return; // preview: she waits for a forced action

    const ph = this.getPhase();
    if (ph >= 3 && this.doomPending) {
      this.doomPending = false;
      this.startAction(4);
    } else if (ph >= 2 && !this.rewindUsedThisPhase && this.recentDamage() >= this.getMaxHealth() * 0.08) {
      this.startAction(5);
    } else if (this.globalCooldown > 0) {
      this.globalCooldown--;
    } else if (!this.pickPartyPattern(ph)) {
      if (ph >= 2 && this.stoppedCd <= 0) this.startAction(3);
      else if (this.reapCd <= 0 && this.random.nextFloat() < 0.45) this.startAction(AbsoluteEntity.A_REAP);
      else if (this.accelCd <= 0 && this.random.nextFloat() < 0.5) this.startAction(7);
      else if (this.slowFieldCd <= 0 && this.random.nextFloat() < 0.55) this.startAction(2);
      else this.startAction(1);
    }
  }

  startAction(a) {
    this._action = a;
    this.actionTicks = 0;
    if (a === AbsoluteEntity.A_REAP) this.reapAt = null; // set up on its first tick, whichever tick number that is
    this.getNavigation().stop();
    switch (a) {
      case 1:
        this.comboLen = this.getPhase() + 1;
        this.comboIndex = 0;
        this.stepTick = 0;
        break;
      case 2:
      case 3:
        this.playAnim(2);
        this.sound(ModSounds.TICK, 2.0, 1.0);
        break;
      case 4:
        this.playAnim(3);
        this.sound(ModSounds.TICK, 2.8, 0.55);
        break;
      case 5:
        this.beginRewind();
        break;
      case 6:
        this.beginPhaseChange();
        break;
      case 7:
        this.playAnim(2);
        this.sound(ModSounds.TICK, 1.5, 1.8);
        break;
      default:
        break;
    }
  }

  endAction(cd) {
    this._action = 0;
    this.actionTicks = 0;
    this.globalCooldown = this.getPhase() >= 3 ? idiv(cd * 2, 3) : cd;
    if (this.isEcho()) this.globalCooldown += 25; // three of them at once: each one breathes a little longer
  }

  interruptAction() {
    this.clearParty();
    this.removeAccel();
    this.land();
    const a = this.getAction();
    if (a === 3 || a === 4) this.releaseTimeStop(false);
    this._action = 0;
  }

  // ================================================================ the scythe
  /**
   * Her scythe. She steps to the scythe's length from you and reaps a wide crescent band round herself; from phase 2
   * the blade comes round close straight after, from phase 3 the band is reaped once more, aimed where you are then.
   */
  tickReap(level, t) {
    const ph = this.getPhase();
    if (t == null) {
      this.endAction(20);
      return;
    }
    const first = this.reapAt == null;
    if (first) this.reapStart = this.actionTicks;
    const at = this.actionTicks - this.reapStart;
    const tell = ph >= 3 ? 16 : ph === 2 ? 19 : 22;
    const nearTell = ph >= 3 ? 13 : 16;
    const near = tell + 6;
    const again = near + nearTell + 5;
    const againTell = 12;
    const out = ph === 1 ? 12.0 : ph === 2 ? 13.0 : 14.0;
    if (first) {
      let away = new Vec3(this.getX() - t.getX(), 0.0, this.getZ() - t.getZ());
      away = away.lengthSqr() < 1.0e-4 ? Vec3.directionFromRotation(0.0, t.getYRot()) : away.normalize();
      const spot = this.findStandSpot(level, t.position().add(away.scale(5.0)));
      if (spot != null) this.blinkInstant(level, spot);
      this.faceTowards(t);
      this.reapAt = this.position();
      this.reapYaw = AbsoluteEntity.yawTo(this.reapAt, t.position());
      this.wield(AbsoluteEntity.BLADE_SCYTHE);
      this.playAnim(AbsoluteEntity.ANIM_REAP_CHARGE);
      level.addFreshEntity(new VfxEntity(level, this.reapAt.add(0.0, 0.01, 0.0), VfxEntity.REAP_TELL, this.reapYaw, REAP_ARC, REAP_OUT, tell, jround(REAP_IN * 100.0)));
      this.sound(ModSounds.TICK, 1.4, 0.6);
      this.sound(ModSounds.SCYTHE_SLASH, 0.7, 0.55);
    } else if (at === tell - 3) {
      this.playAnim(AbsoluteEntity.ANIM_REAP);
    } else if (at === tell) {
      this.reapCut(level, this.reapYaw, REAP_ARC, REAP_IN, REAP_OUT, out, false);
    }
    if (ph >= 2) {
      if (at === near) {
        this.playAnim(AbsoluteEntity.ANIM_REAP_CHARGE_BACK);
        level.addFreshEntity(new VfxEntity(level, this.reapAt.add(0.0, 0.01, 0.0), VfxEntity.SPIN_TELL, this.getYRot(), 360.0, REAP_NEAR, nearTell, 0));
        this.sound(ModSounds.TICK, 1.3, 0.9);
      } else if (at === near + nearTell - 3) {
        this.playAnim(AbsoluteEntity.ANIM_REAP_SPIN);
      } else if (at === near + nearTell) {
        this.reapCut(level, this.getYRot(), 360.0, 0.0, REAP_NEAR, out - 1.0, true);
      }
    }
    if (ph >= 3) {
      if (at === again) {
        this.reapYaw = AbsoluteEntity.yawTo(this.reapAt, t.position());
        this.faceTowards(t);
        this.playAnim(AbsoluteEntity.ANIM_REAP_CHARGE_BACK);
        level.addFreshEntity(new VfxEntity(level, this.reapAt.add(0.0, 0.01, 0.0), VfxEntity.REAP_TELL, this.reapYaw, REAP_ARC, REAP_OUT, againTell, jround(REAP_IN * 100.0)));
        this.sound(ModSounds.TICK, 1.4, 0.75);
      } else if (at === again + againTell - 3) {
        this.playAnim(AbsoluteEntity.ANIM_REAP_BACK);
      } else if (at === again + againTell) {
        this.reapCut(level, this.reapYaw, REAP_ARC, REAP_IN, REAP_OUT, out, true);
      }
    }
    this.getNavigation().stop();
    if (this.reapAt != null && this.position().distanceToSqr(this.reapAt) > 0.25) {
      this.teleportTo(this.reapAt.x, this.reapAt.y, this.reapAt.z); // the scythe is swung from where she stands
    }
    const end = ph >= 3 ? again + againTell + 8 : ph === 2 ? near + nearTell + 8 : tell + 10;
    if (at >= end) {
      this.reapCd = ph >= 3 ? 300 : 380;
      this.endAction(35);
    }
  }

  /** A curved cut in space round where she swings (radius r, centred at angle mid, span degrees, height h, rise, delay). */
  reapRift(level, mid, span, r, h, rise, delay) {
    const flag = clamp(delay, 0, 15) | (clamp(jround((rise + 2.0) * 50.0), 0, 200) << 4);
    level.addFreshEntity(new VfxEntity(level, this.reapAt.add(0.0, h, 0.0), VfxEntity.REAP_RIFT, mid, span, Math.max(0.8, r), 30, flag));
  }

  static yawTo(from, to) {
    const d = to.subtract(from);
    return toDegrees(Math.atan2(d.z, d.x)) - 90.0;
  }

  /** One reap: the cut lands, the wave of light, the sound. */
  reapCut(level, yaw, arc, rIn, rOut, dmg, back) {
    this.bandHit(level, this.reapAt, yaw, arc, rIn, rOut, dmg);
    // the stroke itself, swept round over the ground the way the blade goes
    const leftward = rIn <= 0.0 || !back;
    const ring = arc >= 359.0;
    const from = ring ? yaw + (leftward ? 80.0 : -80.0) : yaw;
    const flag = (jround(rIn * 100.0) << 1) | (leftward ? 1 : 0);
    level.addFreshEntity(new VfxEntity(level, this.reapAt, VfxEntity.REAP_SWEEP, from, arc, rOut, 22, flag));
    // and space itself is cut where the blade passed
    const dir = leftward ? -1.0 : 1.0;
    const R = this.random;
    if (!ring) {
      const inn = yaw - dir * arc * 0.5; // the side the blade comes in from
      this.reapRift(level, yaw, arc * 1.06, rOut - 0.5, 1.1, dir * 0.35, 0);
      this.reapRift(level, yaw, arc * 0.95, rIn + 0.7, 0.8, -dir * 0.2, 1);
      for (let k = 0; k < 3; k++) {
        const ang = inn + dir * ((k + 0.5) * arc / 3.0 + (R.nextFloat() - 0.5) * arc * 0.12);
        const rr = rIn + 1.8 + R.nextFloat() * Math.max(0.5, rOut - rIn - 3.2);
        const span = arc * (0.25 + R.nextFloat() * 0.15);
        const h = 0.5 + R.nextFloat() * 1.4;
        this.reapRift(level, ang, span, rr, h, (R.nextFloat() - 0.5) * 1.0, k);
      }
    } else if (rIn > 0.0) {
      this.reapRift(level, from + dir * 150.0, 300.0, rOut - 0.5, 1.1, dir * 0.35, 0);
      this.reapRift(level, from + dir * 200.0, 220.0, rIn + 0.7, 0.8, -dir * 0.2, 1);
      for (let k = 0; k < 4; k++) {
        const ang = from + dir * (k * 90.0 + 20.0 + R.nextFloat() * 40.0);
        const rr = rIn + 1.8 + R.nextFloat() * Math.max(0.5, rOut - rIn - 3.2);
        const span = 50.0 + R.nextFloat() * 60.0;
        const h = 0.5 + R.nextFloat() * 1.4;
        this.reapRift(level, ang, span, rr, h, (R.nextFloat() - 0.5) * 1.2, k);
      }
    } else {
      this.reapRift(level, from + dir * 120.0, 230.0, rOut - 0.6, 0.9, dir * 0.25, 0);
      this.reapRift(level, from + dir * 250.0, 160.0, rOut * 0.55, 1.5, -dir * 0.3, 1);
    }
    AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.reapAt.add(0.0, 1.0, 0.0), 30, rOut * 0.5, 0.2);
    this.sound(ModSounds.SCYTHE_SLASH, 1.9, arc >= 359.0 ? 1.08 : back ? 0.95 : 0.85);
    this.sound(ModSounds.SPACE_CUT, 0.95, 0.85);
  }

  /** Living things the blade can meet: only the players here (no other mobs in the preview). */
  bladeTargets(box) {
    return this.level().players().filter((e) => e !== this && e.isAlive() && box.intersects(e.getBoundingBox()));
  }

  /**
   * A cut over a band of ground round c: between rIn and rOut, within arc degrees of yaw. No damage here; a parry
   * armed on the gauge meets it (and she staggers).
   */
  bandHit(level, c, yaw, arc, rIn, rOut, dmg) {
    if (c == null) return;
    const fwd = Vec3.directionFromRotation(0.0, yaw);
    const full = arc >= 359.0;
    const half = arc / 2.0 + 6.0;
    let parried = false;
    const box = boxAt(c).inflate(rOut + 3.0, 2.5, rOut + 3.0);
    for (const e of this.bladeTargets(box)) {
      if (isSpectator(e)) continue;
      const d = e.position().subtract(c);
      const dist = d.horizontalDistance();
      const reach = rOut + e.getBbWidth() * 0.5;
      const inner = Math.max(0.0, rIn - e.getBbWidth() * 0.5);
      let angle = 0.0;
      if (!full && dist > 0.8) angle = toDegrees(Math.acos(clamp(new Vec3(d.x, 0.0, d.z).normalize().dot(fwd), -1.0, 1.0)));
      const inHeight = Math.abs(d.y) <= 2.5;
      if (!inHeight || dist > reach || dist < inner || angle > half) {
        if (inHeight && isPlayer(e)) {
          const margin = angle <= half ? (dist < inner ? inner - dist : dist - reach) : ChronoGauge.missMargin(dist, reach, angle, half);
          this.gauge.graze(e, margin);
        }
        continue;
      }
      if (isPlayer(e) && this.gauge.consumeParry(e)) {
        parried = true;
        this.parryBurst(level, e);
        continue;
      }
      const took = this.strike(e, this.strikeSource(null), AbsoluteEntity.blow(dmg));
      if (took && isPlayer(e)) this.gauge.drain(e, ChronoGauge.DRAIN_SLASH);
    }
    if (parried) this.stagger(level, 50);
  }

  // ================================================================ blink slash
  tickBlinkSlash(level, t) {
    if (t == null) {
      this.endAction(20);
      return;
    }
    const ph = this.getPhase();
    const last = this.comboIndex === this.comboLen - 1;
    const tell = last ? (ph === 1 ? 22 : ph === 2 ? 19 : 16) : (ph === 1 ? 14 : ph === 2 ? 12 : 10);
    const recover = last ? 14 : ph >= 3 ? 5 : 7;
    const radius = last ? SPIN_RADIUS : SLASH_RADIUS;
    const step = this.stepTick++;
    if (step === 0) {
      let want;
      if (last) {
        const a = this.random.nextDouble() * Math.PI * 2.0;
        want = t.position().add(Math.cos(a) * 1.0, 0.0, Math.sin(a) * 1.0);
      } else {
        const look = AbsoluteEntity.horizontalLook(t);
        const side = new Vec3(-look.z, 0.0, look.x).scale(this.comboIndex % 2 === 0 ? 1.0 : -1.0);
        want = t.position().subtract(look.scale(2.0)).add(side.scale(1.2));
      }
      let spot = this.findStandSpot(level, want);
      if (spot == null) spot = this.findStandSpot(level, t.position().add(1.8, 0.0, 0.0));
      if (spot == null) spot = this.position();
      this.slashAt = spot;
      const d = t.position().subtract(spot);
      this.slashYaw = toDegrees(Math.atan2(d.z, d.x)) - 90.0;
      level.addFreshEntity(new VfxEntity(level, spot.add(0.0, 0.01, 0.0), last ? 2 : 0, this.slashYaw, SLASH_ARC, radius, tell, 0));
      this.wield(last ? AbsoluteEntity.BLADE_GREAT : AbsoluteEntity.BLADE_SWORD);
      this.sound(ModSounds.TICK, 1.3, last ? 0.7 : 1.25);
      this.faceTowards(t);
      this.playAnim(8);
    } else if (step === tell - 3) {
      this.blinkInstant(level, this.slashAt);
      this.setYRot(this.slashYaw);
      this.yBodyRot = this.slashYaw;
      this.yHeadRot = this.slashYaw;
      this.playAnim(last ? 7 : this.comboIndex % 2 === 0 ? 1 : 6);
    } else if (step === tell) {
      const dmg = last ? (ph === 1 ? 10.0 : ph === 2 ? 12.0 : 14.0) : (ph === 1 ? 9.0 : ph === 2 ? 11.0 : 13.0);
      this.sound(last ? ModSounds.GREATSWORD_SLASH : ModSounds.SLASH, last ? 1.9 : 1.4, last ? 0.9 : 1.0);
      this.sectorHit(level, this.slashAt, this.slashYaw, last ? 360.0 : 150.0, radius, dmg, false, last ? 1.3 : 0.6);
      level.addFreshEntity(new VfxEntity(level, this.slashAt, last ? 3 : 1, this.slashYaw, SLASH_ARC, radius, last ? 18 : 11, this.comboIndex % 2));
      if (last) AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.slashAt.add(0.0, 1.0, 0.0), 40, radius * 0.6, 0.15);
    } else if (step >= tell + recover) {
      this.comboIndex++;
      this.stepTick = 0;
      if (this.comboIndex >= this.comboLen) this.endAction(45);
    }
  }

  /** A fan (or full turn) of blade round `at`: no damage here; an armed parry meets it, frozen-time cuts are stored. */
  sectorHit(level, at, yaw, arc, radius, dmg, store, knock) {
    const fwd = Vec3.directionFromRotation(0.0, yaw);
    const box = boxAt(at).inflate(radius + 3.0, 2.5, radius + 3.0);
    const full = arc >= 359.0;
    const half = arc / 2.0 + 6.0;
    let parried = false;
    for (const e of this.bladeTargets(box)) {
      if (isSpectator(e)) continue;
      const d = e.position().subtract(at);
      const dist = d.horizontalDistance();
      const reach = radius + e.getBbWidth() * 0.5;
      let angle = 0.0;
      if (!full && dist > 0.8) angle = toDegrees(Math.acos(clamp(new Vec3(d.x, 0.0, d.z).normalize().dot(fwd), -1.0, 1.0)));
      const inHeight = Math.abs(d.y) <= 2.5;
      if (!inHeight || dist > reach || angle > half) {
        // a close call fills the chrono gauge
        if (inHeight && isPlayer(e)) this.gauge.graze(e, ChronoGauge.missMargin(dist, reach, angle, half));
        continue;
      }
      if (isPlayer(e) && this.gauge.consumeParry(e)) {
        parried = true;
        this.parryBurst(level, e);
        continue;
      }
      if (store && isPlayer(e)) {
        this.storedDamage.set(e.getUUID(), (this.storedDamage.get(e.getUUID()) || 0) + AbsoluteEntity.blow(dmg));
        AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, e.position().add(0.0, 1.0, 0.0), 10, 0.4, 0.0);
        this.gauge.drain(e, ChronoGauge.DRAIN_SLASH);
      } else {
        const took = this.strike(e, this.strikeSource(null), AbsoluteEntity.blow(dmg));
        if (took && isPlayer(e)) this.gauge.drain(e, ChronoGauge.DRAIN_SLASH);
        // knockback(knock, ...) would shove a living target; the dummy player stays put
      }
    }
    if (parried) this.stagger(level, 50);
  }

  /** The blade meets a raised parry: a burst of light, a ringing clash, and she is thrown back. */
  parryBurst(level, p) {
    const at = p.position().add(0.0, 1.1, 0.0);
    const mid = at.add(this.chest()).scale(0.5);
    level.addFreshEntity(new VfxEntity(level, mid, VfxEntity.FLASH, 0.0, 0.0, 2.0, 9, 0));
    level.sendParticles(ModParticles.CLOCK_SPARK, mid.x, mid.y, mid.z, 36, 0.3, 0.3, 0.3, 0.4);
    level.sendParticles(ModParticles.STAR, mid.x, mid.y, mid.z, 14, 0.2, 0.2, 0.2, 0.25);
    level.playSound(null, mid.x, mid.y, mid.z, ModSounds.PARRY, 'players', 1.0, 0.95 + this.random.nextFloat() * 0.1);
    let push = new Vec3(this.getX() - p.getX(), 0.0, this.getZ() - p.getZ());
    if (push.lengthSqr() > 1.0e-4) {
      push = push.normalize().scale(0.7);
      this.setDeltaMovement(push.x, 0.3, push.z);
      this.hasImpulse = true;
    }
  }

  /** Is this player's ring of hands coming for them (so the key raises a parry)? */
  handParryOpen(p) {
    const id = p.getUUID();
    if (this.getAction() === AbsoluteEntity.A_STOPPED_MOMENT && this.timeStopped && this.lockedPlayers.includes(id)) {
      if (this.actionTicks < RING_PARRY_FROM) return false;
      for (const h of this.placedHands) if (h.isAlive() && id === h.target()) return true;
      return false;
    }
    return this.flyingRingOf(p).length > 0;
  }

  flyingRingOf(p) {
    const id = p.getUUID();
    return this.level().getEntitiesOfClass(ClockHandEntity, p.getBoundingBox().inflate(10.0),
      (h) => h.isAlive() && !h.isFrozenHand() && id === h.target() && h.getOwner() === this);
  }

  /** A hand reached a player whose parry was up in time: it shatters (with its whole ring) and she staggers. */
  parryHandHit(level, p, hit) {
    const at = hit.position();
    const ring = p.getUUID() === hit.target();
    level.sendParticles(ModParticles.CLOCK_SPARK, hit.getX(), hit.getY(), hit.getZ(), 10, 0.15, 0.15, 0.15, 0.2);
    hit.discard();
    if (ring) {
      for (const h of this.flyingRingOf(p)) {
        level.sendParticles(ModParticles.CLOCK_SPARK, h.getX(), h.getY(), h.getZ(), 10, 0.15, 0.15, 0.15, 0.2);
        h.discard();
      }
    }
    this.ringBreak(level, p, at);
    if (ring) this.stagger(level, 50);
  }

  /** The ring breaks around the player: a burst of light, the parry's clash, glass flying. */
  ringBreak(level, p, at) {
    const c = at != null ? at : p.getEyePosition();
    level.addFreshEntity(new VfxEntity(level, c, VfxEntity.FLASH, 0.0, 0.0, 2.4, 10, 0));
    level.addFreshEntity(new VfxEntity(level, c.add(0.0, -0.6, 0.0), VfxEntity.SHATTER, p.getYRot(), 0.0, 3.4, 16, 0));
    level.sendParticles(ModParticles.CLOCK_SPARK, c.x, c.y, c.z, 40, 0.4, 0.4, 0.4, 0.45);
    level.sendParticles(ModParticles.STAR, c.x, c.y, c.z, 22, 0.3, 0.3, 0.3, 0.3);
    level.playSound(null, c.x, c.y, c.z, ModSounds.PARRY, 'players', 1.0, 0.95 + this.random.nextFloat() * 0.1);
    level.playSound(null, c.x, c.y, c.z, ModSounds.SHATTER, 'players', 1.4, 1.2);
  }

  /** While she is here it is night (the day clock is wound to midnight). No sky in the preview: nothing to do. */
  holdNight() {}

  hasArena() { return this.arenaCenterPos != null; }

  // ================================================================ skipping her shows
  currentShow() {
    if (this.isSummoning()) return 1;
    if (this.getAction() === AbsoluteEntity.A_PHASE) return 10 + this.getPhase();
    return 0;
  }

  /** A cutscene skip: the show playing now (arrival or phase change) is cut short and the fight goes on. */
  requestSkip() {
    const level = this.level();
    const show = this.currentShow();
    if (show === 0) return;
    this.skipShow = show;
    if (show === 1) {
      this._summon = Math.min(this.getSummonTicks(), 1);
    } else {
      if (this.getPhase() >= 4 && this.futureId == null && this.pastId == null && !this.futureDown && !this.pastDown) this.splitEchoes(level);
      this.endAction(30);
    }
  }

  // ================================================================ party patterns
  fighters() {
    return this.level().players().filter((p) => p.isAlive() && !isSpectator(p) && p.distanceToSqr(this) < 48.0 * 48.0);
  }

  arenaCenter() {
    if (this.arenaCenterPos != null) return this.arenaCenterPos;
    return this.position();
  }

  pickPartyPattern(phase) {
    const n = this.fighters().length;
    if (n === 0) return false;
    if (phase >= 3 && n >= 2 && this.trinityCd <= 0 && this.random.nextFloat() < 0.45) {
      this.startAction(AbsoluteEntity.A_TRINITY);
      return true;
    }
    if (phase >= 2 && this.syncCd <= 0 && this.random.nextFloat() < 0.45) {
      this.startAction(AbsoluteEntity.A_SYNC);
      return true;
    }
    if (this.fallCd <= 0 && this.random.nextFloat() < 0.35) {
      this.startAction(AbsoluteEntity.A_MINUTE_FALL);
      return true;
    }
    return false;
  }

  /** Ends whatever a party pattern left in the world. */
  clearParty() {
    for (const e of this.partyProps) {
      if (e instanceof ClockFieldEntity) {
        if (e.isAlive()) e.expireSoon();
      } else if (e.isAlive()) {
        e.discard();
      }
    }
    this.partyProps.length = 0;
    this.holo = null;
    this.syncMarks.fill(null);
    this.trinityZone.fill(null);
    this.trinityRole.clear();
    this.fallAt = null;
  }

  /** The place on the floor's dial under hour numeral k (0 = XII), on the ring of hour marks. */
  numeralSpot(level, k) {
    const c = this.arenaCenter();
    const a = toRadians(k * 30.0);
    const want = new Vec3(c.x + Math.sin(a) * 18.0, c.y, c.z - Math.cos(a) * 18.0);
    const at = this.findStandSpot(level, want);
    return at != null ? at : want;
  }

  syncFlag() {
    return Math.min(3, this.syncCount) | (this.syncAt[0] << 2) | (this.syncAt[1] << 6) | (this.syncAt[2] << 10);
  }

  syncSpot(level, i, life) {
    const at = this.numeralSpot(level, this.syncAt[i]);
    const f = new ClockFieldEntity(level, at, 2.0, life, ClockFieldEntity.KIND_DECOR, this).withTint(SPOT_TINT[i]);
    level.addFreshEntity(f);
    this.syncMarks[i] = f;
    this.partyProps.push(f);
    level.addFreshEntity(VfxEntity.beam(level, this.arenaCenter().add(0.0, 9.0, 0.0), at.add(0.0, 0.2, 0.0), 18));
    AbsoluteEntity.burst(level, ModParticles.STAR, at.add(0.0, 0.6, 0.0), 20, 0.6, 0.08);
    level.playSound(null, at.x, at.y, at.z, ModSounds.CIRCLE_MARK, 'hostile', 1.8, 0.95 + i * 0.2);
  }

  /**
   * Match the time. A hologram of her clock shows a time, one hand per fighter; the numerals they point at light up
   * on the floor. When the bell rings someone must stand on every one, else the moment strikes everyone.
   * (Started from idle its first tick is 1, so the t == 0 rise never happens in the game either.)
   */
  tickSync(level) {
    const t = this.actionTicks;
    const c = this.arenaCenter();
    if (t === 0) {
      this.floatTo(level, c.add(0.0, 2.5, 0.0));
      this.playAnim(9);
      this.sound(ModSounds.TICK, 1.8, 0.85);
    }
    if (t === 10) {
      this.syncCount = clamp(this.fighters().length, 1, 3);
      const pool = [];
      for (let i = 0; i < 12; i++) pool.push(i);
      shuffle(pool, this.random);
      for (let i = 0; i < 3; i++) this.syncAt[i] = pool[i];
      this.holo = new VfxEntity(level, c.add(0.0, 9.0, 0.0), VfxEntity.HOLO_CLOCK, 0.0, 0.0, 3.4, 104, this.syncFlag());
      level.addFreshEntity(this.holo);
      this.partyProps.push(this.holo);
      for (let i = 0; i < this.syncCount; i++) this.syncSpot(level, i, 104);
      this.sound(ModSounds.ECHO_APPEAR, 2.2, 1.1);
    }
    if (t === 60 && this.syncCount >= 3) {
      let nw;
      do {
        nw = this.random.nextInt(12);
      } while (nw === this.syncAt[0] || nw === this.syncAt[1] || nw === this.syncAt[2]);
      this.syncAt[2] = nw;
      if (this.syncMarks[2] != null) this.syncMarks[2].discard();
      this.syncSpot(level, 2, 54);
      if (this.holo != null && this.holo.isAlive()) this.holo.setFlag(this.syncFlag());
      this.sound(ModSounds.TICK, 2.2, 1.9);
      this.sound(ModSounds.BLINK, 1.8, 1.45);
    }
    if (t > 10 && t < 110 && ((t - 10) % 20 === 0 || (t >= 80 && (t - 10) % 10 === 0))) {
      this.sound(ModSounds.TICK, 1.6, t >= 80 ? 1.45 + (t - 80) * 0.015 : 1.0);
    }
    if (t >= 110) {
      const f = this.fighters();
      let ok = true;
      for (let i = 0; i < this.syncCount; i++) {
        const at = this.numeralSpot(level, this.syncAt[i]);
        let held = false;
        for (const p of f) {
          const dx = p.getX() - at.x, dz = p.getZ() - at.z;
          if (dx * dx + dz * dz < 2.3 * 2.3 && Math.abs(p.getY() - at.y) < 3.0) {
            held = true;
            break;
          }
        }
        if (held) {
          level.addFreshEntity(new VfxEntity(level, at.add(0.0, 1.0, 0.0), VfxEntity.FLASH, 0.0, 0.0, 1.8, 10, 0));
          AbsoluteEntity.burst(level, ModParticles.STAR, at.add(0.0, 1.0, 0.0), 30, 0.6, 0.2);
          level.playSound(null, at.x, at.y, at.z, ModSounds.CIRCLE_RESOLVE, 'hostile', 1.8, 1.0 + i * 0.15);
        } else {
          ok = false;
          level.addFreshEntity(new VfxEntity(level, at.add(0.0, 0.8, 0.0), VfxEntity.SHATTER, 0.0, 0.0, 2.2, 14, 0));
          level.playSound(null, at.x, at.y, at.z, ModSounds.SHATTER, 'hostile', 1.8, 0.85);
        }
      }
      this.clearParty();
      this.land();
      this.syncCd = this.getPhase() >= 3 ? 700 : 900;
      this.endAction(40);
      if (ok) {
        this.sound(ModSounds.CIRCLE_RESOLVE, 3.0, 1.1);
        this.sound(ModSounds.CHIME, 2.2, 1.5);
        this.sound(ModSounds.SHATTER, 2.2, 1.15);
        level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.SHATTER, this.getYRot(), 0.0, 3.0, 16, 0));
        this.stagger(level, 70);
      } else {
        this.sound(ModSounds.SHATTER, 2.4, 0.6);
        this.sound(ModSounds.TIME_BREAK, 2.4, 0.75);
        for (const p of f) {
          this.strike(p, this.strikeSource(null), AbsoluteEntity.blow(12.0));
          this.addEffectOn(p, CHRONO_LOCK, 30);
          level.addFreshEntity(new VfxEntity(level, p.position().add(0.0, 1.0, 0.0), VfxEntity.FLASH, 0.0, 0.0, 1.6, 10, 0));
        }
      }
    }
  }

  /**
   * The falling minute hand. A red dial lights under one fighter and a giant minute hand drops on it from the sky.
   * (Started from idle its first tick is 1, so in the game this ends at once; forced here it starts at 0.)
   */
  tickMinuteFall(level) {
    const t = this.actionTicks;
    if (t === 0) {
      const f = this.fighters();
      if (f.length === 0) {
        this.endAction(20);
        return;
      }
      const target = f[this.random.nextInt(f.length)];
      const at = this.findStandSpot(level, target.position());
      this.fallAt = at != null ? at : target.position();
      this.fallShare = clamp(f.length, 1, 3);
      const mark = new ClockFieldEntity(level, this.fallAt, FALL_R, 74, ClockFieldEntity.KIND_DECOR, this).withTint(0xff5a5a);
      level.addFreshEntity(mark);
      this.partyProps.push(mark);
      const sky = VfxEntity.beam(level, this.fallAt.add(0.0, 24.0, 0.0), this.fallAt.add(0.0, 0.1, 0.0), 62);
      level.addFreshEntity(sky);
      this.partyProps.push(sky);
      this.faceTowards(target);
      this.playAnim(2);
      this.sound(ModSounds.TICK, 1.8, 0.6);
      level.playSound(null, this.fallAt.x, this.fallAt.y, this.fallAt.z, ModSounds.CIRCLE_MARK, 'hostile', 2.2, 0.65);
    }
    if (this.fallAt == null) {
      this.endAction(20);
      return;
    }
    if (t > 0 && t < 50 && (t % 10 === 0 || (t >= 30 && t % 5 === 0))) {
      level.playSound(null, this.fallAt.x, this.fallAt.y, this.fallAt.z, ModSounds.TICK, 'hostile', 1.5, 0.6 + t * 0.016);
    }
    if (t === 50) {
      const aim = this.fallAt.add(0.0, 0.6, 0.0);
      const h = new ClockHandEntity(level, this, this.fallAt.add(0.0, 22.0, 0.0), aim, 0.0).withScale(5.0).harmless().pinning();
      level.addFreshEntity(h);
      h.launch(aim, 0, 2.2, true);
      this.partyProps.push(h);
      level.playSound(null, this.fallAt.x, this.fallAt.y, this.fallAt.z, ModSounds.HAND_LAUNCH, 'hostile', 2.5, 0.6);
      level.playSound(null, this.fallAt.x, this.fallAt.y, this.fallAt.z, ModSounds.SPACE_CUT, 'hostile', 2.0, 0.55);
    }
    if (t === 60) {
      const at = this.fallAt;
      const f = this.fighters();
      const under = [];
      for (const p of f) {
        const dx = p.getX() - at.x, dz = p.getZ() - at.z;
        if (dx * dx + dz * dz < FALL_R * FALL_R && Math.abs(p.getY() - at.y) < 3.0) under.push(p);
      }
      const total = AbsoluteEntity.blow(12.0) * this.fallShare;
      if (under.length === 0) {
        for (const p of f) this.strike(p, this.strikeSource(null), total); // nobody took its weight: it lands on everyone
        this.sound(ModSounds.TIME_BREAK, 2.8, 0.7);
      } else {
        const each = total / under.length;
        for (const p of under) {
          this.strike(p, this.strikeSource(null), each);
          this.gauge.drain(p, ChronoGauge.DRAIN_SHARE);
        }
        level.playSound(null, at.x, at.y, at.z, ModSounds.PARRY, 'hostile', 2.2, 0.65);
        level.playSound(null, at.x, at.y, at.z, ModSounds.TIME_BREAK, 'hostile', 2.0, 0.85);
      }
      level.addFreshEntity(new VfxEntity(level, at.add(0.0, 0.6, 0.0), VfxEntity.SHATTER, 0.0, 0.0, 3.6, 16, 0));
      level.addFreshEntity(new VfxEntity(level, at.add(0.0, 0.8, 0.0), VfxEntity.FLASH, 0.0, 0.0, 3.0, 12, 0));
      AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, at.add(0.0, 0.6, 0.0), 80, 1.6, 0.35);
      level.playSound(null, at.x, at.y, at.z, ModSounds.SHATTER, 'hostile', 2.6, 0.55);
      level.playSound(null, at.x, at.y, at.z, ModSounds.SLASH, 'hostile', 2.0, 0.5);
    }
    if (t >= 72) {
      this.clearParty();
      this.fallCd = this.getPhase() >= 3 ? 500 : 650;
      this.endAction(30);
    }
  }

  /**
   * Past, present and future: built for two or more fighters (each must stand in their own circle). With the one
   * dummy player it does what the game does with a single fighter: it ends at once.
   */
  tickTrinity() {
    this.endAction(20);
  }

  // ================================================================ party size / health
  scaleForParty(level) {
    const n = level.players().filter((p) => p.isAlive() && !isSpectator(p) && p.distanceToSqr(this) < 48.0 * 48.0).length;
    this.partySize = clamp(n, 1, 4);
    this.setEffectiveMaxHealth(BASE_HEALTH * HEALTH_MULT * (1.0 + 0.7 * (this.partySize - 1)));
  }

  effectiveMaxHealth() { return this.getMaxHealth() * this.hpScale; }

  setEffectiveMaxHealth(desired) {
    this.maxHealth = Math.min(desired, HEALTH_CAP);
    this.hpScale = Math.max(1.0, desired / this.getMaxHealth());
    this.health = this.getMaxHealth();
  }

  // ================================================================ phase 4: her Future and her Past
  /** The fourth bar begins: her Future and her Past step out of her, one to each side. */
  splitEchoes(level) {
    this.futureDown = false;
    this.pastDown = false;
    this.spawnEcho(level, AbsoluteEntity.V_FUTURE);
    this.spawnEcho(level, AbsoluteEntity.V_PAST);
    level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.SHATTER, this.getYRot(), 0.0, 3.6, 18, 0));
    level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.FLASH, 0.0, 0.0, 3.0, 12, 0));
    this.sound(ModSounds.TIME_BREAK, 3.0, 0.8);
    this.sound(ModSounds.ECHO_APPEAR, 3.0, 1.0);
  }

  spawnEcho(level, variant) {
    const e = new AbsoluteEcho(level);
    const side = Vec3.directionFromRotation(0.0, this.getYRot() + (variant === AbsoluteEntity.V_FUTURE ? 90.0 : -90.0)).scale(2.6);
    let at = this.findStandSpot(level, this.position().add(side));
    if (at == null) at = this.position();
    e.moveTo(this.getX(), this.getY(), this.getZ(), this.getYRot(), 0.0);
    e.yBodyRot = e.yBodyRotO = e.yHeadRot = e.yHeadRotO = this.getYRot();
    e.mergeState = 3; // it steps out of her
    e.mergeTick = 0;
    e.mergeFrom = this.position();
    e.splitTo = at;
    e.setNoGravity(true);
    e.noPhysics = true;
    e._variant = variant;
    e._summon = 0;
    e._phase = 3;
    e.masterId = this.getUUID();
    e.gauge = this.gauge;
    e.setEffectiveMaxHealth(Math.max(400.0, this.effectiveMaxHealth() * ECHO_HEALTH));
    e.globalCooldown = 30;
    level.addFreshEntity(e);
    e.playAnim(5);
    if (variant === AbsoluteEntity.V_FUTURE) this.futureId = e.getUUID();
    else this.pastId = e.getUUID();
    level.addFreshEntity(new VfxEntity(level, at.add(0.0, 1.0, 0.0), VfxEntity.FLASH, 0.0, 0.0, 2.2, 10, 0));
    AbsoluteEntity.burst(level, ModParticles.STAR, at.add(0.0, 1.0, 0.0), 30, 0.6, 0.2);
    return e;
  }

  echoOf(level, id) {
    const e = this.entityByUUID(id);
    return e instanceof AbsoluteEntity && e.isAlive() && !e.isDeadOrDying() ? e : null;
  }

  /** Hers, each second of phase 4: call back any that were lost, and hand each of the three a fighter. */
  tickEchoes(level) {
    if (this.getPhase() < 4) return;
    const fut = this.echoOf(level, this.futureId);
    const past = this.echoOf(level, this.pastId);
    if ((fut == null && !this.futureDown) || (past == null && !this.pastDown)) {
      if (++this.echoWait >= 60 && this.getAction() === 0) {
        this.echoWait = 0;
        if (fut == null && !this.futureDown) this.spawnEcho(level, AbsoluteEntity.V_FUTURE);
        if (past == null && !this.pastDown) this.spawnEcho(level, AbsoluteEntity.V_PAST);
      }
    } else {
      this.echoWait = 0;
    }
    if (this.tickCount % 20 === 0) this.assignEchoes(level, fut, past);
  }

  /** Each of the three takes one fighter: the one it already hunts if nobody else has them, else the nearest left. */
  assignEchoes(level, fut, past) {
    const fighters = this.level().players().filter((p) => p.isAlive() && !isSpectator(p) && p.distanceToSqr(this) < 64.0 * 64.0);
    if (fighters.length === 0) return;
    const bodies = [this, fut, past];
    const want = [null, null, null];
    const taken = new Set();
    for (let i = 0; i < 3; i++) {
      if (bodies[i] == null) continue;
      const cur = i === 0 ? (isPlayer(this.getTarget()) ? this.getTarget().getUUID() : null) : bodies[i].assignedId;
      if (cur != null && !taken.has(cur)) {
        for (const f of fighters) {
          if (f.getUUID() === cur) { want[i] = cur; taken.add(cur); break; }
        }
      }
    }
    for (let i = 0; i < 3; i++) {
      if (bodies[i] == null || want[i] != null) continue;
      let best = null, bd = Number.MAX_VALUE;
      for (const f of fighters) {
        const d = f.distanceToSqr(bodies[i]);
        if (!taken.has(f.getUUID()) && d < bd) { bd = d; best = f; }
      }
      if (best == null) {
        for (const f of fighters) { // fewer fighters than bodies: they double up
          const d = f.distanceToSqr(bodies[i]);
          if (d < bd) { bd = d; best = f; }
        }
      }
      if (best != null) { want[i] = best.getUUID(); taken.add(best.getUUID()); }
    }
    const p0 = want[0] != null ? this.playerByUUID(want[0]) : null;
    if (p0 && this.getAction() === 0 && this.getTarget() !== p0) this.setTarget(p0);
    if (fut != null) fut.assignedId = want[1];
    if (past != null) past.assignedId = want[2];
  }

  /** One of her times is cut away: she reels. */
  echoFell(level, variant) {
    if (variant === AbsoluteEntity.V_FUTURE) { this.futureDown = true; this.futureId = null; }
    else { this.pastDown = true; this.pastId = null; }
    this.sound(ModSounds.TIME_BREAK, 2.4, variant === AbsoluteEntity.V_FUTURE ? 1.3 : 0.7);
    this.stagger(level, 40);
  }

  dismissEchoes(level) {
    for (const id of [this.futureId, this.pastId]) {
      const e = this.echoOf(level, id);
      if (e != null) e.vanishEcho(level);
    }
  }

  vanishEcho(level) {
    AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 30, 0.6, 0.2);
    level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.FLASH, 0.0, 0.0, 1.8, 8, 0));
    this.sound(ModSounds.ECHO_MERGE, 1.6, this.getVariant() === AbsoluteEntity.V_FUTURE ? 1.3 : 0.8);
    this.removeAccel();
    this.discard();
  }

  tickEchoDeath() {
    this.deathTicks++;
    const sl = this.level();
    if (this.deathTicks === 1) {
      sl.addFreshEntity(new VfxEntity(sl, this.chest(), VfxEntity.SHATTER, this.getYRot(), 0.0, 2.8, 16, 0));
      this.sound(ModSounds.SHATTER, 2.0, this.getVariant() === AbsoluteEntity.V_FUTURE ? 1.3 : 0.75);
      AbsoluteEntity.burst(sl, ModParticles.STAR, this.chest(), 40, 0.6, 0.25);
    }
    if (this.deathTicks >= 14 && !this.isRemoved()) {
      AbsoluteEntity.burst(sl, ModParticles.CLOCK_SPARK, this.chest(), 50, 0.8, 0.3);
      this.makePoofParticles();
      this.remove('killed');
    }
  }

  master() {
    const m = this.masterId != null ? this.entityByUUID(this.masterId) : null;
    return m instanceof AbsoluteEntity && m.isAlive() && !m.isDeadOrDying() ? m : null;
  }

  /** One of the two: held still in her stopped time, otherwise hunting the fighter she gave it. */
  tickEcho(level) {
    const master = this.master();
    if (master == null) {
      this.vanishEcho(level);
      return;
    }
    this.gauge = master.gauge;
    const ma = master.getAction();
    const hold = master.timeStopped || ma === AbsoluteEntity.A_STOPPED_MOMENT || ma === AbsoluteEntity.A_THE_WORLD
      || ma === AbsoluteEntity.A_SYNC || ma === AbsoluteEntity.A_TRINITY;
    if (this.tickMerge(level, master, hold)) return;
    if (ma === AbsoluteEntity.A_PHASE) { // her phase change: they stand and watch
      this.getNavigation().stop();
      this.setDeltaMovement(0.0, Math.min(0.0, this.getDeltaMovement().y), 0.0);
      return;
    }
    let t = null;
    const sp = this.assignedId != null ? this.playerByUUID(this.assignedId) : null;
    if (sp && sp.isAlive() && !isSpectator(sp) && sp.distanceToSqr(this) < 4096.0) t = sp;
    if (t == null) t = this.nearestPlayer(40.0);
    this.setTarget(t);
    if (t != null) {
      this.trail.push(t.position());
      while (this.trail.length > 8) this.trail.shift();
      if (this.tickCount % 15 === 0) this.tether(level, t);
    } else {
      this.trail.length = 0;
    }
    if (this.slowFieldCd > 0) this.slowFieldCd--;
    if (this.accelCd > 0) this.accelCd--;
    if (this.echoCd > 0) this.echoCd--;
    if (this.staggerTicks > 0) {
      this.tickStagger(level);
    } else {
      switch (this.getAction()) {
        case 0:
        case 8:
          if (this.getAction() === 8) this._action = 0;
          this.tickEchoIdle(level, t);
          break;
        case 1: this.tickBlinkSlash(level, t); break;
        case 2: this.tickSlowField(level, t); break;
        case 7: this.tickAccel(level, t); break;
        case AbsoluteEntity.A_FORESIGHT: this.tickForesight(level, t); break;
        case AbsoluteEntity.A_PAST_TRAIL: this.tickPastTrail(level, t); break;
        default: this.endAction(20);
      }
    }
    this.actionTicks++;
  }

  /**
   * Before she stops time (or holds the floor for a party pattern) her echoes fly back into her body and vanish;
   * when it is over they step out again to either side. Returns true while that takes the echo's whole turn.
   */
  tickMerge(level, master, hold) {
    const fut = this.getVariant() === AbsoluteEntity.V_FUTURE;
    if (hold && (this.mergeState === 0 || this.mergeState === 3)) {
      if (this.getAction() !== 0 && this.getAction() !== AbsoluteEntity.A_STAGGER) this.interruptAction();
      this._action = 0;
      this.staggerTicks = 0;
      this.mergeState = 1;
      this.mergeTick = 0;
      this.mergeFrom = this.position();
      this.setNoGravity(true);
      this.noPhysics = true;
      this.sound(ModSounds.ECHO_MERGE, 1.5, fut ? 1.25 : 0.85);
    } else if (!hold && (this.mergeState === 1 || this.mergeState === 2)) {
      this.mergeState = 3;
      this.mergeTick = 0;
      this.mergeFrom = master.position();
      const side = Vec3.directionFromRotation(0.0, master.getYRot() + (fut ? 90.0 : -90.0)).scale(2.6);
      const at = this.findStandSpot(level, master.position().add(side));
      this.splitTo = at != null ? at : master.position().add(side);
      this.setInvisible(false);
      level.addFreshEntity(new VfxEntity(level, master.chest(), VfxEntity.FLASH, 0.0, 0.0, 1.4, 8, 0));
      level.playSound(null, master.getX(), master.getY(), master.getZ(), ModSounds.ECHO_APPEAR, 'hostile', 1.6, fut ? 1.3 : 0.8);
    }
    switch (this.mergeState) {
      case 1: {
        this.mergeTick++;
        let p = clamp(this.mergeTick / MERGE_TICKS, 0.0, 1.0);
        p = p * p * (3.0 - 2.0 * p);
        const at = this.mergeFrom.lerp(master.position(), p);
        this.setPos(at.x, at.y, at.z);
        this.setDeltaMovement(Vec3.ZERO);
        this.getNavigation().stop();
        this.trailDust(level);
        if (this.mergeTick >= MERGE_TICKS) {
          this.mergeState = 2;
          this.setInvisible(true);
          level.addFreshEntity(new VfxEntity(level, master.chest(), VfxEntity.FLASH, 0.0, 0.0, 1.6, 8, 0));
          AbsoluteEntity.burst(level, ModParticles.STAR, master.chest(), 18, 0.35, 0.12);
        }
        return true;
      }
      case 2:
        this.setPos(master.getX(), master.getY(), master.getZ());
        this.setDeltaMovement(Vec3.ZERO);
        return true;
      case 3: {
        this.mergeTick++;
        let p = clamp(this.mergeTick / SPLIT_TICKS, 0.0, 1.0);
        p = 1.0 - (1.0 - p) * (1.0 - p);
        const to = this.splitTo != null ? this.splitTo : master.position();
        const at = (this.mergeFrom != null ? this.mergeFrom : master.position()).lerp(to, p);
        this.setPos(at.x, at.y, at.z);
        this.setDeltaMovement(Vec3.ZERO);
        this.trailDust(level);
        if (this.mergeTick >= SPLIT_TICKS) {
          this.mergeState = 0;
          this.setNoGravity(false);
          this.noPhysics = false;
          this.globalCooldown = Math.max(this.globalCooldown, 20);
        }
        return true;
      }
      default:
        return false;
    }
  }

  echoColor() {
    return this.getVariant() === AbsoluteEntity.V_FUTURE ? [0.45, 0.75, 1.0] : [1.0, 0.6, 0.25];
  }

  trailDust(level) {
    sendDust(level, this.echoColor(), 1.2, this.getX(), this.getY() + 1.0, this.getZ(), 4, 0.25, 0.5, 0.25, 0.0);
  }

  /** A dotted thread of its colour to the fighter it hunts. */
  tether(level, t) {
    const a = this.chest();
    const b = t.position().add(0.0, 1.0, 0.0);
    for (let i = 1; i < 10; i++) {
      const p = a.lerp(b, i / 10.0);
      sendDust(level, this.echoColor(), 0.9, p.x, p.y, p.z, 1, 0.0, 0.0, 0.0, 0.0);
    }
  }

  tickEchoIdle(level, t) {
    if (t == null) {
      this.getNavigation().stop();
      return;
    }
    const fut = this.getVariant() === AbsoluteEntity.V_FUTURE;
    this.getLookControl().setLookAt(t, 30.0, 30.0);
    if (this.distanceTo(t) > 3.0) this.getNavigation().moveTo(t, fut ? 1.2 : 0.9);
    else this.getNavigation().stop();
    if (this.queuedAction) { // preview: a forced action starts as soon as it is free
      const a = this.queuedAction;
      this.queuedAction = 0;
      this.startAction(a);
      if (a === AbsoluteEntity.A_BLINK_SLASH) this.comboLen = fut ? 3 : 2;
      return;
    }
    const m = this.master();
    if (m && !m.autoMode) return;
    if (this.globalCooldown > 0) {
      this.globalCooldown--;
      return;
    }
    const r = this.random.nextFloat();
    if (fut) {
      if (this.echoCd <= 0 && r < 0.5) {
        this.startAction(AbsoluteEntity.A_FORESIGHT);
        this.echoCd = 150;
      } else if (this.accelCd <= 0 && r < 0.75) {
        this.startAction(AbsoluteEntity.A_ACCEL);
      } else {
        this.startAction(AbsoluteEntity.A_BLINK_SLASH);
        this.comboLen = 3;
      }
    } else if (this.echoCd <= 0 && r < 0.5) {
      this.startAction(AbsoluteEntity.A_PAST_TRAIL);
      this.echoCd = 170;
    } else if (this.slowFieldCd <= 0 && r < 0.75) {
      this.startAction(AbsoluteEntity.A_SLOW_FIELD);
    } else {
      this.startAction(AbsoluteEntity.A_BLINK_SLASH);
      this.comboLen = 2;
    }
  }

  /** Where the fighter's steps are taking them, a few ticks from now. */
  foresee(t, ticks) {
    const now = t.position();
    if (this.trail.length < 2) return now;
    const old = this.trail[0];
    const v = now.subtract(old).scale(1.0 / (this.trail.length - 1));
    let ahead = new Vec3(v.x, 0.0, v.z).scale(ticks);
    if (ahead.length() > 7.0) ahead = ahead.normalize().scale(7.0);
    return now.add(ahead);
  }

  /** Her Future: three spinning cuts in a row, each laid where your steps were carrying you. */
  tickForesight(level, t) {
    const at = this.actionTicks;
    if (t == null) {
      this.endAction(20);
      return;
    }
    if (at === 1) { // started from idle: the first tick is 1
      this.playAnim(9);
      this.wield(AbsoluteEntity.BLADE_GREAT); // every cut of her Future is a full turn
      this.sound(ModSounds.TICK, 1.2, 1.6);
    }
    for (let k = 0; k < 3; k++) {
      const tell = 6 + k * 10;
      if (at === tell) {
        let spot = this.findStandSpot(level, this.foresee(t, 14));
        if (spot == null) spot = t.position();
        this.echoMarks[k] = spot;
        level.addFreshEntity(new VfxEntity(level, spot.add(0.0, 0.01, 0.0), 2, this.getYRot(), 150.0, 2.6, 14, 0));
        this.sound(ModSounds.TICK, 1.0, 1.9);
      } else if (at === tell + 11 && this.echoMarks[k] != null) {
        this.blinkInstant(level, this.echoMarks[k]);
        this.playAnim(7);
      } else if (at === tell + 14 && this.echoMarks[k] != null) {
        const s = this.echoMarks[k];
        this.sound(ModSounds.GREATSWORD_SLASH, 1.6, 1.05 + k * 0.08);
        this.sectorHit(level, s, this.getYRot(), 360.0, 2.6, 11.0, false, 0.8);
        level.addFreshEntity(new VfxEntity(level, s, 3, this.getYRot(), 150.0, 2.6, 16, k % 2));
        AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, s.add(0.0, 1.0, 0.0), 24, 1.2, 0.15);
      }
    }
    if (at >= 6 + 20 + 14 + 10) this.endAction(40);
  }

  /** Her Past: five times she marks the ground you stand on; a moment later a cut falls on each mark in turn. */
  tickPastTrail(level, t) {
    const at = this.actionTicks;
    if (at === 1) { // started from idle: the first tick is 1
      this.playAnim(9);
      this.sound(ModSounds.REWIND, 1.0, 1.5);
    }
    for (let k = 0; k < 5; k++) {
      const mark = 4 + k * 6;
      if (at === mark) {
        if (t == null) {
          this.echoMarks[k] = null;
          continue;
        }
        let spot = this.findStandSpot(level, t.position());
        if (spot == null) spot = t.position();
        this.echoMarks[k] = spot;
        level.addFreshEntity(new VfxEntity(level, spot.add(0.0, 0.01, 0.0), 2, 0.0, 150.0, 2.2, 22, 0));
        this.sound(ModSounds.TICK, 0.9, 0.7 + k * 0.06);
      } else if (at === mark + 22 && this.echoMarks[k] != null) {
        const s = this.echoMarks[k];
        this.sectorHit(level, s, 0.0, 360.0, 2.2, 9.0, false, 0.4);
        level.addFreshEntity(new VfxEntity(level, s, 3, 0.0, 150.0, 2.2, 14, k % 2));
        level.playSound(null, s.x, s.y, s.z, ModSounds.SLASH, 'hostile', 1.0, 0.75);
        AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, s.add(0.0, 1.0, 0.0), 16, 1.0, 0.1);
      }
    }
    if (t != null) {
      this.getLookControl().setLookAt(t, 30.0, 30.0);
      this.getNavigation().stop();
    }
    if (at >= 4 + 24 + 22 + 10) this.endAction(45);
  }

  // ================================================================ breaking her time
  /** Is she holding this player in stopped time right now? */
  isLocking(p) {
    return this.timeStopped && this.lockedPlayers.includes(p.getUUID()) && this.hasEffectOn(p, CHRONO_LOCK);
  }

  /** A full gauge spent: the player tears out of her stopped time, and the hands caging them break apart. */
  breakFree(level, p) {
    const id = p.getUUID();
    const lockedEye = this.lockedAt.get(id) || null;
    this.lockedPlayers = this.lockedPlayers.filter((x) => x !== id);
    this.lockedAt.delete(id);
    this.storedDamage.delete(id);
    this.removeEffectOn(p, CHRONO_LOCK);
    const eye = p.getEyePosition();
    this.placedHands = this.placedHands.filter((h) => {
      const aim = h.getAimPoint();
      if (h.isAlive() && (aim.distanceToSqr(eye) < 1.2 || (lockedEye != null && aim.distanceToSqr(lockedEye) < 1.2))) {
        level.sendParticles(ModParticles.CLOCK_SPARK, h.getX(), h.getY(), h.getZ(), 8, 0.15, 0.15, 0.15, 0.12);
        h.discard();
        return false;
      }
      return true;
    });
    level.addFreshEntity(new VfxEntity(level, eye, VfxEntity.FLASH, 0.0, 0.0, 2.6, 12, 0));
    level.addFreshEntity(new VfxEntity(level, p.position().add(0.0, 1.0, 0.0), VfxEntity.SHATTER, p.getYRot(), 0.0, 3.0, 16, 0));
    if (this.isClientPlayer(p)) this.ts().onCinematic(new CinematicPayload(CinematicPayload.BREAK_FREE, 0));
    level.sendParticles(ModParticles.STAR, p.getX(), p.getY() + 1.0, p.getZ(), 40, 0.5, 0.8, 0.5, 0.25);
    level.sendParticles(ModParticles.CLOCK_SPARK, p.getX(), p.getY() + 1.0, p.getZ(), 30, 0.6, 0.9, 0.6, 0.3);
    level.playSound(null, p.getX(), p.getY(), p.getZ(), ModSounds.SHATTER, 'players', 2.2, 0.95);
    level.playSound(null, p.getX(), p.getY(), p.getZ(), ModSounds.TIME_BREAK, 'players', 2.4, 1.0);

    // her reaction to her stopped time being shattered: violent backlash recoil and disbelief
    this.faceTowards(p);
    this.playAnim(AbsoluteEntity.ANIM_TIME_BREAK);
    level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.FLASH, 0.0, 0.0, 2.0, 10, 0));
    AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.chest(), 35, 0.55, 0.25);
    AbsoluteEntity.burst(level, ModParticles.STAR, this.chest(), 20, 0.45, 0.18);
    this.sound(ModSounds.TIME_BREAK, 2.8, 0.95);
    let recoil = new Vec3(this.getX() - p.getX(), 0.0, this.getZ() - p.getZ());
    if (recoil.lengthSqr() > 1.0e-4) {
      recoil = recoil.normalize().scale(0.45);
      this.setDeltaMovement(recoil.x, 0.18, recoil.z);
      this.hasImpulse = true;
    }
    if (this.lockedPlayers.length === 0) {
      const act = this.getAction();
      if (act === AbsoluteEntity.A_STOPPED_MOMENT) this.actionTicks = Math.max(this.actionTicks, 52);
      else if (act === AbsoluteEntity.A_THE_WORLD) this.actionTicks = Math.max(this.actionTicks, 92);
    }
  }

  /** Spent gauge while she rewinds: the rewind snaps, nothing is healed, and she reels. */
  cutRewind(level) {
    if (this.getAction() !== 5) return;
    this.rewindHeal = 0.0;
    this.rewindPath = null;
    this.historyCount = 0;
    this._action = 0;
    this.actionTicks = 0;
    level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.FLASH, 0.0, 0.0, 2.4, 10, 0));
    level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.SHATTER, this.getYRot(), 0.0, 2.6, 14, 0));
    AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.chest(), 50, 0.8, 0.35);
    AbsoluteEntity.burst(level, ModParticles.STAR, this.chest(), 24, 0.6, 0.2);
    this.sound(ModSounds.SHATTER, 2.4, 0.9);
    this.sound(ModSounds.TIME_BREAK, 2.2, 1.1);
    this.sound(ModSounds.REWIND, 1.8, 1.85);
    this.stagger(level, 60);
  }

  /** She reels for a while (not during The World or a phase change). */
  stagger(level, ticks) {
    const a = this.getAction();
    if (this.isDeadOrDying() || this.isSummoning() || a === 4 || a === 6 || this.pendingPhase) return false;
    if (a === 7) this.accelCd = Math.max(this.accelCd, this.getPhase() >= 3 ? 300 : 420); // a broken acceleration still has to recover
    if (a !== 0 && a !== 8) this.interruptAction();
    this._action = AbsoluteEntity.A_STAGGER;
    this.playAnim(AbsoluteEntity.ANIM_STAGGER);
    this.staggerTicks = Math.max(this.staggerTicks, ticks);
    this.globalCooldown = Math.max(this.globalCooldown, 12);
    this.getNavigation().stop();
    AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.3, 0.0), 24, 0.6, 0.15);
    this.sound(ModSounds.TIME_BREAK, 1.4, 0.85);
    return true;
  }

  tickStagger(level) {
    this.staggerTicks--;
    this.getNavigation().stop();
    const dm = this.getDeltaMovement();
    this.setDeltaMovement(dm.x * 0.6, dm.y, dm.z * 0.6);
    if (this.staggerTicks % 4 === 0) {
      AbsoluteEntity.ring(level, ModParticles.STAR, this.position().add(0.0, this.getBbHeight() + 0.35, 0.0), 0.55, 5);
    }
    if (this.staggerTicks <= 0 && this.getAction() === AbsoluteEntity.A_STAGGER) this._action = 0;
  }

  // ================================================================ movement
  /** Where she could stand near `want`: on the floor (y = 0) if it is within a block above or three below. */
  findStandSpot(level, want) {
    const fy = Math.floor(want.y);
    for (let dy = 1; dy >= -3; dy--) {
      const by = fy + dy;
      const belowSolid = by - 1 < FLOOR_Y; // blocks below y = 0 are solid
      if (belowSolid && this.noCollisionAt(want.x, by, want.z)) return new Vec3(want.x, by, want.z);
    }
    return null;
  }

  /** Level.noCollision for her box standing at (x, y, z): only the ground below y = 0 can be in the way. */
  noCollisionAt(x, y, z) { return y >= FLOOR_Y; }

  blinkInstant(level, to) {
    const from = this.position();
    if (from.distanceToSqr(to) > 0.04) {
      AbsoluteEntity.burst(level, ModParticles.STAR, from.add(0.0, 1.0, 0.0), 14, 0.3, 0.04);
      this.teleportTo(to.x, to.y, to.z);
      AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, to.add(0.0, 1.0, 0.0), 18, 0.4, 0.06);
      this.sound(ModSounds.BLINK, 1.4, 0.9 + this.random.nextFloat() * 0.2);
    }
    this.getNavigation().stop();
  }

  /** LivingEntity.randomTeleport onto the floor below the point (fails inside the ground). */
  randomTeleport(x, y, z) {
    let by = Math.floor(y);
    while (by > -64 && !(by - 1 < FLOOR_Y)) by--;
    if (!this.noCollisionAt(x, by, z)) return false;
    this.teleportTo(x, by, z);
    return true;
  }

  blinkTo(to) {
    const from = this.position();
    if (this.randomTeleport(to.x, to.y + 1.0, to.z)) {
      const level = this.level();
      AbsoluteEntity.burst(level, ModParticles.STAR, from.add(0.0, 1.0, 0.0), 12, 0.3, 0.04);
      level.playSound(null, from.x, from.y, from.z, SoundEvents.ILLUSIONER_MIRROR_MOVE, 'hostile', 0.6, 1.6);
      this.getNavigation().stop();
      return true;
    }
    return false;
  }

  floatTo(level, to) {
    AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 16, 0.3, 0.05);
    this.setNoGravity(true);
    this.setDeltaMovement(Vec3.ZERO);
    this.teleportTo(to.x, to.y, to.z);
    this.getNavigation().stop();
    AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, to.add(0.0, 1.0, 0.0), 20, 0.4, 0.06);
  }

  land() {
    this.setNoGravity(false);
    this.fallDistance = 0.0;
  }

  faceTowards(e) {
    const dx = e.getX() - this.getX();
    const dz = e.getZ() - this.getZ();
    const yaw = toDegrees(Math.atan2(dz, dx)) - 90.0;
    this.setYRot(yaw);
    this.yHeadRot = yaw;
    this.yBodyRot = yaw;
  }

  static horizontalLook(e) {
    const l = e.getLookAngle();
    const h = new Vec3(l.x, 0.0, l.z);
    return h.lengthSqr() < 1.0e-4 ? new Vec3(0.0, 0.0, 1.0) : h.normalize();
  }

  static flatDir(from, to, fallback) {
    const d = new Vec3(to.x - from.x, 0.0, to.z - from.z);
    return d.lengthSqr() < 1.0e-4 ? fallback : d.normalize();
  }

  randomDirection(up) {
    const a = this.random.nextDouble() * Math.PI * 2.0;
    const y = up - this.random.nextDouble() * (up + 0.6);
    const r = Math.sqrt(Math.max(0.0, 1.0 - y * y));
    return new Vec3(Math.cos(a) * r, y + 0.25, Math.sin(a) * r).normalize();
  }

  chest() { return this.position().add(0.0, 1.35, 0.0); }

  // ================================================================ acceleration / slow field
  tickAccel(level, t) {
    const at = this.actionTicks;
    const ph = this.getPhase();
    const dur = this.isEcho() ? 120 : ph >= 3 ? 200 : 160;
    if (at < 12) {
      AbsoluteEntity.ring(level, ModParticles.CLOCK_SPARK, this.position().add(0.0, 1.2, 0.0), 1.6 - at * 0.1, 12);
      return;
    }
    if (at === 12) {
      let spot = this.position();
      if (t != null) {
        const mid = this.position().add(t.position()).scale(0.5);
        const s = this.findStandSpot(level, mid);
        if (s != null) spot = s;
      }
      const r = ph >= 3 ? 9.0 : 8.0;
      spot = this.clearSpotForField(level, spot, r);
      this.accelField = new ClockFieldEntity(level, spot, r, dur - 12 + 20, 2, this);
      level.addFreshEntity(this.accelField);
      AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 30, 0.8, 0.2);
      this.sound(ModSounds.SLOW_FIELD, 2.2, 1.65);
    }
    const inside = this.accelField != null && this.accelField.isAlive() && this.accelField.contains(this);
    if (inside && !this.hasAccelModifier) this.hasAccelModifier = true; // MOVEMENT_SPEED x(1 + 1.5)
    else if (!inside && this.hasAccelModifier) this.hasAccelModifier = false;
    if (inside && at % 4 === 0) this.sound(ModSounds.TICK, 0.6, 2.0);
    if (t != null) {
      this.getLookControl().setLookAt(t, 60.0, 60.0);
      const period = ph >= 3 ? 12 : 14;
      const tell = ph >= 3 ? 7 : 8;
      const k = (at - 12) % period;
      if (k === 0) {
        if (this.distanceTo(t) > 3.2) {
          const s = this.findStandSpot(level, t.position().subtract(AbsoluteEntity.horizontalLook(t).scale(2.0)));
          if (s != null) this.blinkInstant(level, s);
        }
        this.getNavigation().stop();
        this.faceTowards(t);
        this.slashAt = this.position();
        this.slashYaw = this.getYRot();
        level.addFreshEntity(new VfxEntity(level, this.slashAt.add(0.0, 0.01, 0.0), 0, this.slashYaw, 140.0, 3.6, tell, 1));
        this.wield(AbsoluteEntity.BLADE_SWORD);
        this.playAnim(8);
      } else if (k < tell) {
        this.getNavigation().stop();
        if (k === tell - 2) this.playAnim(idiv(at, period) % 2 === 0 ? 1 : 6);
      } else if (k === tell) {
        this.sound(ModSounds.SLASH, 0.9, 1.4);
        this.sectorHit(level, this.slashAt, this.slashYaw, 140.0, 3.6, ph === 1 ? 6.0 : ph === 2 ? 7.0 : 8.0, false, 0.5);
        level.addFreshEntity(new VfxEntity(level, this.slashAt, 1, this.slashYaw, 140.0, 3.6, 10, idiv(at, period) % 2));
      } else if (this.distanceTo(t) > 2.5) {
        this.getNavigation().moveTo(t, 1.6);
      }
    }
    if (at >= dur) {
      this.removeAccel();
      this.accelCd = ph >= 3 ? 300 : 420;
      this.endAction(30);
    }
  }

  removeAccel() {
    this.hasAccelModifier = false;
    if (this.accelField != null && this.accelField.isAlive()) this.accelField.expireSoon();
    this.accelField = null;
  }

  /** Her circles never overlap: a new one that would land on another is slid clear of it. */
  clearSpotForField(level, want, radius) {
    let at = want;
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      const fields = level.getEntitiesOfClass(ClockFieldEntity, boxAt(at).inflate(radius + 14.0, 6.0, radius + 14.0),
        (f) => f.isAlive() && f.getKind() !== ClockFieldEntity.KIND_DECOR); // hers and her echoes' alike
      for (const f of fields) {
        const min = radius + f.getRadius() + 0.6;
        const d = new Vec3(at.x - f.getX(), 0.0, at.z - f.getZ());
        const dist = d.length();
        if (dist >= min) continue;
        const dir = dist < 1.0e-3 ? Vec3.directionFromRotation(0.0, this.getYRot()) : d.scale(1.0 / dist);
        const cand = new Vec3(f.getX() + dir.x * min, at.y, f.getZ() + dir.z * min);
        const c = this.arenaCenterPos || (this.master() && this.master().arenaCenterPos);
        if (c) {
          const ax = cand.x - c.x, az = cand.z - c.z;
          if (Math.sqrt(ax * ax + az * az) > ARENA_RADIUS - radius * 0.5) {
            f.expireSoon(); // no room to slide: the old circle gives way
            continue;
          }
        }
        const stand = this.findStandSpot(level, cand);
        at = stand != null ? stand : cand;
        moved = true;
      }
      if (!moved) break;
    }
    return this.onArenaFloor(level, at);
  }

  /** Her slow and acceleration circles lie on the arena floor, whatever height the player (or she) was at. */
  onArenaFloor(level, at) {
    let c = this.arenaCenterPos;
    if (c == null && this.masterId != null) {
      const m = this.entityByUUID(this.masterId);
      if (m instanceof AbsoluteEntity) c = m.arenaCenterPos; // an echo's circles: on her arena's floor
    }
    return c != null ? new Vec3(at.x, c.y, at.z) : at;
  }

  tickSlowField(level, t) {
    if (this.actionTicks === 15) {
      let at = t != null ? t.position() : this.position();
      const r = this.getPhase() >= 3 ? 9.0 : 7.0;
      const life = this.getPhase() >= 3 ? 260 : 200;
      at = this.clearSpotForField(level, at, r);
      level.addFreshEntity(new ClockFieldEntity(level, at, r, life, 0, this));
      this.sound(ModSounds.SLOW_FIELD, 3.0, 1.0);
    }
    if (this.actionTicks >= 28) {
      this.slowFieldCd = this.getPhase() >= 3 ? 260 : 360;
      this.endAction(20);
    }
  }

  // ================================================================ the stopped moment
  tickStoppedMoment(level) {
    const t = this.actionTicks;
    if (t > 30 && t < 78 && t % 4 === 0 && this.lockedPlayers.length > 0) {
      for (const g of this.gapMarks) level.sendParticles(ModParticles.STAR, g.x, g.y, g.z, 2, 0.2, 0.2, 0.2, 0.0);
    }
    if (t < 20) {
      if (t % 5 === 0) this.sound(ModSounds.TICK, 2.0, 1.0 + t * 0.02);
      AbsoluteEntity.ring(level, ModParticles.CLOCK_SPARK, this.position().add(0.0, 1.2, 0.0), 2.5 - t * 0.1, 10);
    } else if (t === 20) {
      this.stopTime(level, false, 62, 40.0);
      const p = this.nextLockedPlayer(level);
      if (p == null) {
        this.releaseTimeStop(false);
        this.stoppedCd = 200;
        this.endAction(20);
      } else {
        this.cageMain = p.getUUID();
        this.launchStagger = 1;
        this.handSpeed = 0.9;
        this.handDelay = 0; // they fly the instant time flows; the way out is read and held while it is still stopped
        this.cageTurn = this.random.nextFloat() * 360.0;
        const eye = p.getEyePosition();
        const dir = AbsoluteEntity.flatDir(p.position(), this.position(), AbsoluteEntity.horizontalLook(p));
        const spot = eye.add(dir.scale(5.0)).add(0.0, -0.2, 0.0);
        this.floatTo(level, spot);
        this.faceTowards(p);
        this.openSigil(level, 2.8, 58);
        this.playAnim(2);
      }
    } else if (t === 30 && this.lockedPlayers.length > 0) {
      // one sweep of her hand throws out the whole ring at once; a few hours of it are left empty, always ahead of
      // the frozen player, so the way out is in sight; the hands all meet where the player stood
      const late = this.getPhase() >= 3;
      const n = late ? 12 : 8;
      const miss = late ? 3 : 2;
      const dmg = late ? 5.0 : 4.0;
      const step = 360.0 / n;
      const base = miss % 2 === 0 ? step / 2.0 : 0.0;
      level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.FLASH, 0.0, 0.0, 1.3, 8, 0));
      this.gapMarks.length = 0;
      for (const id of this.lockedPlayers) {
        const pl = this.playerByUUID(id);
        if (pl && pl.isAlive()) {
          const eye = pl.getEyePosition();
          const f = AbsoluteEntity.horizontalLook(pl);
          const right = new Vec3(-f.z, 0.0, f.x);
          const gap = toRadians((this.random.nextInt(3) - 1) * 45.0);
          for (let k = 0; k < n; k++) {
            const rel = base + k * step;
            const a = gap + toRadians(rel);
            const slot = eye.add(f.scale(Math.cos(a) * RING_R)).add(right.scale(Math.sin(a) * RING_R));
            if (Math.min(rel, 360.0 - rel) < (miss * step) / 2.0 - 1.0e-3) {
              this.gapMarks.push(slot);
              continue;
            }
            this.placeHand(level, slot, eye, dmg).pinning().targeting(id);
            level.addFreshEntity(VfxEntity.beam(level, this.chest(), slot, 9));
          }
        }
      }
      this.sound(ModSounds.HAND_LAUNCH, 1.8, 1.25);
      this.sound(ModSounds.TICK, 1.6, 0.8);
    } else if (t === 21 && this.lockedPlayers.length > 0) {
      // she conducts the hours: XII and VI, a sweep round the clock face, and arms flung wide at 30
      this.playAnim(AbsoluteEntity.ANIM_RING_CAST);
    } else if (t > 20 && t < 78 && this.lockedPlayers.length === 0) {
      if (t % 4 === 0) AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.chest(), 8, 0.45, 0.08);
    } else if (t === 74 && this.lockedPlayers.length > 0) {
      this.sound(ModSounds.CHIME, 4.0, 1.6);
      level.addFreshEntity(new VfxEntity(level, this.chest().add(Vec3.directionFromRotation(0.0, this.getYRot()).scale(0.5)), 7, 0.0, 0.0, 1.0, 8, 0));
      this.playAnim(1);
    } else if (t >= 78) {
      const nobody = this.lockedPlayers.length === 0;
      this.ringParried = false;
      this.releaseTimeStop(!nobody);
      this.stoppedCd = this.getPhase() >= 3 ? 380 : 480;
      this.endAction(40);
      if (this.ringParried) {
        this.ringParried = false;
        this.stagger(level, 50);
      }
      if (nobody) {
        level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.SHATTER, this.getYRot(), 0.0, 3.2, 16, 0));
        this.sound(ModSounds.SHATTER, 3.2, 0.8);
        this.stagger(level, 65);
      }
    }
  }

  static cageSlot(c, i, look) {
    if (i < 12) {
      const a = toRadians(i * 30.0);
      return c.add(Math.sin(a) * CAGE_RADIUS, 0.0, -Math.cos(a) * CAGE_RADIUS);
    }
    const side = new Vec3(-look.z, 0.0, look.x).normalize();
    const a = toRadians((i - 12) * 30.0 + 15.0);
    return c.add(0.0, Math.cos(a) * CAGE_RADIUS, 0.0).add(side.scale(Math.sin(a) * CAGE_RADIUS));
  }

  // ================================================================ The World
  /**
   * Phase 3: she stops the whole world, cuts every frozen player from every side (each cut left hanging), turns her
   * back; the clock ticks four times; time flows again and every cut lands at once.
   */
  tickTheWorld(level) {
    const t = this.actionTicks;
    if (t < 30) {
      if (t % 3 === 0) AbsoluteEntity.ring(level, ModParticles.STAR, this.position().add(0.0, 1.3, 0.0), 1.0 + t * 0.25, 16);
      if (t % 10 === 0) this.sound(ModSounds.TICK, 3.0, 0.7);
    } else if (t === 30) {
      this.stopTime(level, true, 96, 48.0);
      this.worldCaught.length = 0;
      this.worldCaught.push(...this.lockedPlayers);
      const first = this.nextLockedPlayer(level);
      if (first == null) {
        this.releaseTimeStop(false);
        this.rewindDoomClocks(level);
        this.worldCd = 200;
        this.endAction(20);
      } else {
        this.cageMain = first.getUUID();
        this.floatTo(level, this.position().add(0.0, 1.6, 0.0));
        this.faceTowards(first);
        this.openSigil(level, 3.8, 88);
      }
    } else if (t > 30 && t < 120 && this.lockedPlayers.length === 0) {
      // everyone tore free: she reels in shock inside her fracturing stopped world until it collapses at 120
      const nearest = this.nearestPlayer(32.0);
      if (nearest != null) this.faceTowards(nearest);
      if (t % 4 === 0) AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.chest(), 10, 0.5, 0.1);
      if (t % 9 === 0) this.sound(ModSounds.TICK, 1.6, 0.55 + this.random.nextFloat() * 0.35);
    } else if (t >= 36 && t <= 81 && (t - 36) % 3 === 0) {
      // sixteen cuts from every side, each one frozen where it was made
      const k = idiv(t - 36, 3);
      const v = this.nextLockedPlayer(level);
      if (v != null) {
        const a = toRadians(k * 137.5);
        const c = v.position();
        const h = CUT_HEIGHTS[k % CUT_HEIGHTS.length];
        const at = new Vec3(c.x + Math.sin(a) * 2.3, c.y + h, c.z - Math.cos(a) * 2.3);
        AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 6, 0.25, 0.03);
        this.teleportTo(at.x, c.y + Math.max(0.0, h), at.z); // the cut may sit low; she never sinks into the floor
        this.faceTowards(v);
        const d = c.subtract(at);
        const yaw = toDegrees(Math.atan2(d.z, d.x)) - 90.0;
        this.setYRot(yaw);
        this.yBodyRot = yaw;
        this.yHeadRot = yaw;
        this.playAnim(k % 2 === 0 ? 1 : 6);
        this.wield(AbsoluteEntity.BLADE_SWORD);
        level.addFreshEntity(new VfxEntity(level, at, VfxEntity.SLASH, yaw, 160.0, 3.4, 11, k % 2));
        this.cutSpace(level, v);
        level.sendParticles(ModParticles.CLOCK_SPARK, c.x, c.y + 1.0, c.z, 5, 0.3, 0.4, 0.3, 0.02);
        this.sound(ModSounds.SLASH, 0.7, 0.85 + k * 0.045);
      }
    } else if (t === 84) {
      // the last and widest: a full turn around the first of them
      const v = this.worldTarget(level);
      if (v != null) {
        const c = v.position();
        const back = c.subtract(AbsoluteEntity.horizontalLook(v).scale(1.3));
        this.teleportTo(back.x, c.y, back.z);
        this.faceTowards(v);
        this.playAnim(7);
        this.wield(AbsoluteEntity.BLADE_GREAT);
        level.addFreshEntity(new VfxEntity(level, c, VfxEntity.SPIN, this.getYRot(), 360.0, 3.2, 18, 0));
        this.cutSpace(level, v);
        this.cutSpace(level, v);
        this.sound(ModSounds.GREATSWORD_SLASH, 1.8, 0.78);
      }
    } else if (t === 90) {
      this.wield(AbsoluteEntity.BLADE_NONE);
      // she walks away from them, back turned
      const v = this.worldTarget(level);
      const base = v != null ? v.position() : this.position();
      const dir = v != null ? AbsoluteEntity.horizontalLook(v) : Vec3.directionFromRotation(0.0, this.getYRot());
      const spot = base.add(dir.scale(5.0));
      let stand = this.findStandSpot(level, spot);
      if (stand == null) stand = spot;
      AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 14, 0.3, 0.04);
      this.teleportTo(stand.x, stand.y, stand.z);
      const away = stand.subtract(base);
      const yaw = toDegrees(Math.atan2(away.z, away.x)) - 90.0;
      this.setYRot(yaw);
      this.yBodyRot = yaw;
      this.yHeadRot = yaw;
      this.playAnim(3);
      this.sound(ModSounds.BLINK, 1.6, 0.75);
    } else if (t === 96) {
      this.sound(ModSounds.CHIME, 2.6, 0.55);
      this.sound(ModSounds.TICK, 2.4, 0.65);
      // subtitle "message.absolute.world.line" for everyone within 96 (title times 4 / 34 / 12)
      const env = this.level().env;
      if (env && typeof env.showTitle === 'function' && this.playersNear(96.0).some((p) => this.isClientPlayer(p))) {
        env.showTitle({ title: '', subtitle: '그리고, 시간은 다시 흐른다.', subtitleKey: 'message.absolute.world.line', fadeIn: 4, stay: 34, fadeOut: 12 });
      }
    } else if (t >= 104 && t <= 116 && (t - 104) % 4 === 0) {
      this.sound(ModSounds.TICK, 2.2, 1.0 - (t - 104) * 0.03);
    } else if (t >= 120) {
      const doomed = this.lockedPlayers.slice();
      this.releaseTimeStop(doomed.length > 0); // the hanging cuts all swing at once unless everyone broke free
      if (doomed.length > 0) {
        for (const p of this.playersNear(96.0)) {
          if (this.isClientPlayer(p)) this.ts().onCinematic(new CinematicPayload(CinematicPayload.CUT_RELEASE, doomed.includes(p.getUUID()) ? 1 : 0));
        }
        this.sliceArena(level, doomed);
      }
      for (const id of doomed) {
        const p = this.playerByUUID(id);
        if (p && p.isAlive() && !isSpectator(p)) this.erase(level, p);
      }
      this.worldCd = 640;
      this.rewindDoomClocks(level);
      this.endAction(50);
      if (doomed.length === 0) {
        level.addFreshEntity(new VfxEntity(level, this.chest(), VfxEntity.SHATTER, this.getYRot(), 0.0, 3.6, 18, 0));
        this.sound(ModSounds.SHATTER, 3.6, 0.75);
        this.sound(ModSounds.TIME_BREAK, 3.2, 0.85);
        this.stagger(level, 80); // everyone tore free: her world shatters and she reels
      }
    }
  }

  /** The player The World is centred on: her first victim if still held, else whoever still is. */
  worldTarget(level) {
    if (this.cageMain != null && this.lockedPlayers.includes(this.cageMain)) {
      const p = this.playerByUUID(this.cageMain);
      if (p && p.isAlive()) return p;
    }
    return this.nextLockedPlayer(level);
  }

  /** A cut through the space around a frozen player (it opens when time flows), and the same line on their screen. */
  cutSpace(level, v) {
    const R = this.random;
    const chest = v.position().add((R.nextDouble() - 0.5) * 0.8, 1.0 + (R.nextDouble() - 0.5) * 0.8, (R.nextDouble() - 0.5) * 0.8);
    const yaw = R.nextFloat() * 360.0;
    // every few cuts one runs right across the arena; the rest still reach well past her victim
    const big = R.nextInt(4) === 0;
    const roll = big ? -30.0 + R.nextFloat() * 60.0 : -70.0 + R.nextFloat() * 140.0;
    const len = big ? 30.0 + R.nextFloat() * 12.0 : 10.0 + R.nextFloat() * 8.0;
    level.addFreshEntity(new VfxEntity(level, chest, VfxEntity.SPACE_CUT, yaw, roll, len, 22, 0));
    level.playSound(null, chest.x, chest.y, chest.z, ModSounds.SPACE_CUT, 'hostile', 1.25, 0.92 + R.nextFloat() * 0.25);
    const seed = Math.floor(R.nextDouble() * 4294967296) | 0; // random.nextInt()
    if (this.isClientPlayer(v)) this.ts().onCinematic(new CinematicPayload(CinematicPayload.CUT_MARK, seed));
  }

  /** The moment time flows after The World: space itself is sliced through across the whole arena. */
  sliceArena(level, doomed) {
    let sum = Vec3.ZERO;
    let n = 0;
    for (const id of doomed) {
      const p = this.playerByUUID(id);
      if (p) { sum = sum.add(p.position()); n++; }
    }
    const c = n > 0 ? sum.scale(1.0 / n) : this.position();
    const R = this.random;
    const turn = R.nextFloat() * 180.0;
    for (let i = 0; i < 7; i++) {
      const at = c.add((R.nextDouble() - 0.5) * 3.0, 0.6 + R.nextDouble() * 4.5, (R.nextDouble() - 0.5) * 3.0);
      const yaw = turn + i * (180.0 / 7.0) + R.nextFloat() * 8.0;
      const roll = -25.0 + R.nextFloat() * 50.0;
      const len = 36.0 + R.nextFloat() * 14.0;
      level.addFreshEntity(new VfxEntity(level, at, VfxEntity.SPACE_CUT, yaw, roll, len, 22, 0));
    }
    for (let i = 0; i < 2; i++) {
      const at = c.add(0.0, 2.5, 0.0);
      const roll = 75.0 + R.nextFloat() * 15.0;
      const len = 18.0 + R.nextFloat() * 6.0;
      level.addFreshEntity(new VfxEntity(level, at, VfxEntity.SPACE_CUT, turn + 90.0 * i + 45.0, roll, len, 22, 0));
    }
    level.playSound(null, c.x, c.y + 1.0, c.z, ModSounds.SPACE_CUT, 'hostile', 2.2, 0.5);
    level.playSound(null, c.x, c.y + 1.0, c.z, ModSounds.SPACE_CUT, 'hostile', 1.8, 0.75);
  }

  /** Every cut lands at once (the sentence itself is not dealt in the preview). */
  erase(level, p) {
    const c = p.position();
    const R = this.random;
    for (let i = 0; i < 3; i++) {
      const at = c.add(0.0, 1.0, 0.0);
      const yaw = R.nextFloat() * 360.0;
      const roll = -60.0 + R.nextFloat() * 120.0;
      const len = 12.0 + R.nextFloat() * 6.0;
      level.addFreshEntity(new VfxEntity(level, at, VfxEntity.SPACE_CUT, yaw, roll, len, 22, 0));
    }
    level.playSound(null, c.x, c.y, c.z, ModSounds.SHATTER, 'hostile', 2.8, 0.72);
    level.playSound(null, c.x, c.y, c.z, ModSounds.SPACE_CUT, 'hostile', 2.5, 0.65);
    for (let i = 0; i < 5; i++) {
      const yaw = R.nextFloat() * 360.0;
      const fwd = Vec3.directionFromRotation(0.0, yaw);
      const at = c.subtract(fwd.scale(1.6)).add(0.0, -0.4 + i * 0.3, 0.0);
      level.addFreshEntity(new VfxEntity(level, at, VfxEntity.SLASH, yaw, 170.0, 3.0, 11, i % 2));
    }
    level.addFreshEntity(new VfxEntity(level, p.getEyePosition(), VfxEntity.FLASH, 0.0, 0.0, 3.0, 14, 0));
    level.sendParticles(ModParticles.CLOCK_SPARK, c.x, c.y + 1.0, c.z, 70, 0.5, 0.8, 0.5, 0.35);
    level.sendParticles(ModParticles.STAR, c.x, c.y + 1.0, c.z, 30, 0.4, 0.7, 0.4, 0.18);
    level.playSound(null, c.x, c.y, c.z, ModSounds.SLASH, 'hostile', 2.0, 0.55);
    // p.hurt(timeErase, 10000): no damage in the preview
  }

  // ================================================================ blows (no damage in the preview)
  /** The damage of one of her blows: heavier attacks sit nearer the top of the band. */
  static blow(base) { return clamp(62.0 + base * 0.55, AbsoluteEntity.BLOW_MIN, AbsoluteEntity.BLOW_MAX); }
  static noteTotem() {}
  strikeSource(direct) { return { type: 'absolute:time_strike', direct: direct || this, owner: this }; }
  /** Would land one blow; the preview never hurts anyone. Returns whether it landed (never). */
  strike() { return false; }
  timeErase() { return { type: 'absolute:time_erase', owner: this }; }

  openSigil(level, radius, life) {
    const yaw = this.getYRot();
    const back = Vec3.directionFromRotation(0.0, yaw).scale(-1.0);
    level.addFreshEntity(new VfxEntity(level, this.position().add(back).add(0.0, 1.5, 0.0), 5, yaw, 0.0, radius, life, 0));
  }

  // ================================================================ stopping time
  stopTime(level, world, ticks, radius) {
    this.timeStopped = true;
    this.lockedPlayers.length = 0;
    this.lockedAt.clear();
    this.storedDamage.clear();
    for (const p of level.players()) {
      if (!(p.isAlive() && !isSpectator(p) && p.distanceToSqr(this) < radius * radius)) continue;
      this.addEffectOn(p, CHRONO_LOCK, ticks + 5);
      if (!(p instanceof DummyPlayer)) p.setDeltaMovement(Vec3.ZERO);
      this.lockedPlayers.push(p.getUUID());
      this.lockedAt.set(p.getUUID(), p.getEyePosition());
    }
    if (world) this.ts().addZone(level, this.position(), radius, ticks, this);
    if (this.dome != null && this.dome.isAlive()) this.dome.discard();
    this.dome = new VfxEntity(level, this.position().add(0.0, 1.0, 0.0), 4, 0.0, 0.0, radius, ticks + 60, world ? 1 : 0);
    level.addFreshEntity(this.dome);
    const mode = world ? 2 : 1;
    if (this.playersNear(radius + 32.0).some((p) => this.isClientPlayer(p))) {
      this.ts().onTimeStop(new TimeStopPayload(mode, ticks, this.getX(), this.getY(), this.getZ(), radius, world));
    }
    this.sound(ModSounds.TIME_STOP, 5.0, world ? 0.85 : 1.0);
    AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.2, 0.0), 60, 1.5, 0.25);
  }

  releaseTimeStop(strikeNow) {
    const level = this.level();
    if (!level || !this.timeStopped) return;
    this.timeStopped = false;
    this.land();
    this.ts().endFrom(this);
    if (this.dome != null && this.dome.isAlive()) this.dome.release();
    this.dome = null;
    for (const id of this.lockedPlayers) {
      const p = this.playerByUUID(id);
      if (!p) continue;
      this.removeEffectOn(p, CHRONO_LOCK);
      if (strikeNow) {
        const stored = this.storedDamage.get(id);
        if (stored != null && stored > 0.0) {
          this.strike(p, this.strikeSource(null), stored);
          AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, p.position().add(0.0, 1.0, 0.0), 40, 0.6, 0.3);
          level.addFreshEntity(new VfxEntity(level, p.getEyePosition(), 7, 0.0, 0.0, 2.6, 12, 0));
        }
      }
    }
    if (this.playersNear(96.0).some((p) => this.isClientPlayer(p))) this.ts().onTimeStop(TimeStopPayload.end());
    if (strikeNow) {
      this.sound(ModSounds.TIME_RESUME, 5.0, 1.0);
      let n = 0;
      for (const h of this.placedHands) {
        if (h.isAlive() && h.target() != null && this.handParry.has(h.target())) {
          level.sendParticles(ModParticles.CLOCK_SPARK, h.getX(), h.getY(), h.getZ(), 10, 0.15, 0.15, 0.15, 0.2);
          h.discard();
          continue;
        }
        if (h.isAlive()) {
          // every hand flies the instant time flows again; one of them speaks for the rest
          h.launch(h.getAimPoint(), this.handDelay, this.handSpeed, n === 0);
          if (this.handDelay > 4) level.addFreshEntity(VfxEntity.beam(level, h.position(), h.getAimPoint(), this.handDelay + 3));
          n++;
        }
      }
      level.addFreshEntity(new VfxEntity(level, this.chest(), 7, 0.0, 0.0, 1.8, 10, 0));
      for (const id of this.handParry) {
        const pp = this.playerByUUID(id);
        if (pp && pp.isAlive()) {
          this.ringBreak(level, pp, this.lockedAt.get(id) || null);
          this.ringParried = true;
        }
      }
    } else {
      for (const h of this.placedHands) h.discard();
    }
    this.placedHands.length = 0;
    this.gapMarks.length = 0;
    this.handParry.clear();
    this.lockedPlayers.length = 0;
    this.lockedAt.clear();
    this.storedDamage.clear();
  }

  nextLockedPlayer() {
    for (let i = 0; i < this.lockedPlayers.length; i++) {
      const id = this.lockedPlayers[this.lockRoundRobin++ % this.lockedPlayers.length];
      const p = this.playerByUUID(id);
      if (p && p.isAlive()) return p;
    }
    return null;
  }

  placeHand(level, at, aim, dmg) {
    const h = new ClockHandEntity(level, this, at, aim, dmg);
    level.addFreshEntity(h);
    this.placedHands.push(h);
    level.sendParticles(ModParticles.CLOCK_SPARK, at.x, at.y, at.z, 6, 0.08, 0.08, 0.08, 0.02);
    return h;
  }

  // ================================================================ rewind
  recordHistory() {
    if (this.getAction() !== 5) {
      this.posHistory[this.historyIndex] = this.position();
      this.hpHistory[this.historyIndex] = this.getHealth();
      this.historyIndex = (this.historyIndex + 1) % HISTORY;
      this.historyCount = Math.min(HISTORY, this.historyCount + 1);
    }
  }

  recentDamage() {
    if (this.historyCount < 20) return 0.0;
    const i = this.historyCount < HISTORY ? 0 : this.historyIndex;
    return this.hpHistory[i] - this.getHealth();
  }

  beginRewind() {
    this.playAnim(4);
    this.sound(ModSounds.REWIND, 4.0, 1.0);
    const n = this.historyCount;
    const start = n < HISTORY ? 0 : this.historyIndex;
    this.rewindPath = new Array(n);
    for (let i = 0; i < n; i++) this.rewindPath[i] = this.posHistory[(start + i) % HISTORY];
    this.rewindHeal = Math.max(0.0, this.recentDamage() * 0.6);
    this.rewindUsedThisPhase = true;
  }

  tickRewind(level) {
    const t = this.actionTicks;
    const len = 30;
    if (this.rewindPath != null && this.rewindPath.length > 0) {
      const i = clamp(this.rewindPath.length - 1 - Math.trunc(((t + 1) / len) * this.rewindPath.length), 0, this.rewindPath.length - 1);
      const p = this.rewindPath[i];
      if (p != null) this.setPos(p.x, p.y, p.z);
    }
    AbsoluteEntity.spiral(level, this.position().add(0.0, 1.2, 0.0), t, true);
    if (t >= len) {
      this.setHealth(Math.min(this.getMaxHealth(), this.getHealth() + this.rewindHeal));
      AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 40, 0.8, 0.15);
      this.sound(ModSounds.TIME_RESUME, 2.2, 1.35);
      this.historyCount = 0;
      this.rewindPath = null;
      this.endAction(30);
    }
  }

  // ================================================================ phases and the doom clocks
  beginPhaseChange() {
    const ph = Math.min(4, this.getPhase() + 1);
    this._phase = ph;
    this.rewindUsedThisPhase = false;
    this.playAnim(5);
    this.syncPhaseToBar();
    if (ph === 2) this.stoppedCd = 60;
    if (ph === 3) {
      this.worldCd = 80;
      this.startDoom();
    }
  }

  startDoom() {
    this.doomActive = true;
    this.doomPending = false;
    this.doomStruck.clear();
    this.doomClocks.clear();
    for (const p of this.level().players()) {
      this.doomClocks.set(p.getUUID(), AbsoluteEntity.DOOM_START); // every clock is wound to six, the hands apart
      this.sendDoom(p, AbsoluteEntity.DOOM_START, AbsoluteEntity.DOOM_NORMAL);
    }
  }

  syncPhaseToBar() {
    if (!this.isEcho()) this.ts().onBossBar(new BossBarPayload(this.getUUID(), this.getPhase(), false));
  }

  /**
   * The doom clocks (phase 3). Each fighter's clock runs at their own pace of time; when their minute hand catches
   * the hour hand she casts The World; a bell warns that player shortly before.
   */
  tickDoom() {
    if (!this.doomActive) return;
    const everyFew = ++this.doomSyncTick % 5 === 0;
    const D = AbsoluteEntity;
    for (const p of this.level().players()) {
      let sync = everyFew;
      if (!p.isAlive() || isSpectator(p)) continue;
      const id = p.getUUID();
      const had = this.doomClocks.has(id) ? this.doomClocks.get(id) : null;
      const clock = had == null ? D.DOOM_START : had;
      // once this player's hands have met they stay together until her World has come and gone
      let rate = this.doomStruck.has(id) ? 0.0 : this.doomRateOf(p);
      let next = clock + rate / 20.0;
      if (rate > 0.0) {
        const meet = (Math.floor(clock / D.DOOM_PERIOD) + 1.0) * D.DOOM_PERIOD;
        const before = meet - clock; // clock seconds to the next meeting
        const after = before - (next - clock);
        if (after <= 0.0) {
          // the hands meet
          next = meet - 1.0;
          rate = 0.0;
          sync = true;
          this.doomStruck.add(id);
          this.doomPending = true;
          this.playNotifySound(p, ModSounds.DOOM_BELL, 1.25, 0.9);
        } else if (before > D.DOOM_WARN && after <= D.DOOM_WARN) {
          this.playNotifySound(p, ModSounds.TICK, 0.85, 0.65);
        } else if (after <= D.DOOM_WARN && this.tickCount % 20 === 0) {
          const urg = clamp(1.0 - after / D.DOOM_WARN, 0.0, 1.0);
          this.playNotifySound(p, ModSounds.TICK, 0.45 + urg * 0.35, 0.85 + urg * 0.55);
        }
      }
      next = ((next % 43200.0) + 43200.0) % 43200.0;
      this.doomClocks.set(id, next);
      if (sync || had == null) this.sendDoom(p, next, rate);
    }
  }

  /** How fast this player's doom clock runs right now. */
  doomRateOf(p) {
    const a = this.getAction();
    if (a === 4) return 0.0; // her own stopped world holds every clock still
    if (a === 5) return AbsoluteEntity.DOOM_REWIND;
    if (this.hasEffectOn(p, CHRONO_LOCK)) return 0.0;
    if (this.hasEffectOn(p, TIME_HASTE)) return AbsoluteEntity.DOOM_HASTE;
    return this.hasEffectOn(p, TIME_DILATION) ? AbsoluteEntity.DOOM_SLOW : AbsoluteEntity.DOOM_NORMAL;
  }

  /** Tell a player their clock: hours on the dial and clock seconds per real second (negative hours = stopped). */
  sendDoom(p, seconds, rate) {
    if (this.isClientPlayer(p)) this.ts().onDoom(new DoomPayload(seconds < 0.0 ? -1.0 : seconds / 3600.0, rate));
  }

  /** After a World the clocks simply keep going (the hands part again). */
  rewindDoomClocks() {
    for (const id of this.doomStruck) {
      const c = this.doomClocks.get(id);
      if (c != null) this.doomClocks.set(id, (c + 2.0) % 43200.0);
    }
    this.doomStruck.clear();
    this.worldCaught.length = 0;
  }

  endDoom() {
    if (this.doomActive) for (const p of this.level().players()) this.sendDoom(p, -1.0, 0.0);
    this.doomActive = false;
  }

  tickPhase(level) {
    const t = this.actionTicks;
    if (t === 0) this.sound(ModSounds.REWIND, 2.4, 0.85);
    AbsoluteEntity.ring(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 0.5 + t * 0.15, 12);
    if (t === 26) {
      // the shockwave: a shove for everyone within 8 (no damage or knockback on the dummy player)
      AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.position().add(0.0, 1.0, 0.0), 80, 2.0, 0.4);
      this.sound(ModSounds.TIME_RESUME, 4.0, 0.7);
    }
    if (this.getPhase() === 2) this.phaseTwoShow(level, t);
    else if (this.getPhase() === 3) this.phaseThreeShow(level, t);
    if (this.getPhase() >= 4) {
      if (t === 38) {
        // time cracks open behind her
        const back = Vec3.directionFromRotation(0.0, this.getYRot()).scale(-0.6);
        level.addFreshEntity(new VfxEntity(level, this.chest().add(back), VfxEntity.SPACE_CUT, this.getYRot(), 90.0, 3.6, 22, 0));
        this.sound(ModSounds.SPACE_CUT, 1.4, 0.6);
      }
      if (t === 46 && this.futureId == null && this.pastId == null && !this.futureDown && !this.pastDown) this.splitEchoes(level);
      if (t === 60) {
        this.sound(ModSounds.ECHO_APPEAR, 2.2, 1.35);
        this.sound(ModSounds.BLADE_DRAW, 1.8, 1.2);
      }
      if (t === 82) this.sound(ModSounds.ECHO_APPEAR, 2.2, 0.78);
    }
    if (t >= (this.getPhase() >= 4 ? 110 : 52)) this.endAction(30);
  }

  /** Into phase 2: the great clock sigil opens behind her, and its twelve hour lines strike out across the floor. */
  phaseTwoShow(level, t) {
    const chest = this.chest();
    const yaw = this.getYRot();
    if (t === 2) {
      const back = Vec3.directionFromRotation(0.0, yaw).scale(-1.4);
      level.addFreshEntity(new VfxEntity(level, chest.add(back).add(0.0, 0.6, 0.0), VfxEntity.SIGIL, yaw, 0.0, 3.2, 52, 0));
      this.sound(ModSounds.CIRCLE_MARK, 2.6, 0.8);
    }
    if (t === 18) {
      const from = this.position().add(0.0, 0.15, 0.0);
      for (let i = 0; i < 12; i++) {
        const a = toRadians(yaw + i * 30.0);
        const to = from.add(-Math.sin(a) * 7.0, 0.0, Math.cos(a) * 7.0);
        level.addFreshEntity(VfxEntity.beam(level, from, to, 12));
      }
      this.sound(ModSounds.TICK, 2.4, 0.6);
    }
  }

  /** Into phase 3: a ring of clocks wound to VI and a great one over her head, the doom bell tolling; they shatter. */
  phaseThreeShow(level, t) {
    const six = 2 | (6 << 2); // hour and minute shown, at VI and XII
    if (t >= 4 && t <= 18 && (t - 4) % 2 === 0) {
      const i = idiv(t - 4, 2); // 0..7, one every two ticks round the ring
      const a = toRadians(this.getYRot() + i * 45.0);
      const at = this.position().add(-Math.sin(a) * 5.0, 2.0, Math.cos(a) * 5.0);
      level.addFreshEntity(new VfxEntity(level, at, VfxEntity.HOLO_CLOCK, 0.0, 0.0, 0.9, 30 - t, six)); // all gone just after the shockwave
      level.sendParticles(ModParticles.STAR, at.x, at.y, at.z, 6, 0.3, 0.3, 0.3, 0.02);
    }
    if (t === 4) {
      level.addFreshEntity(new VfxEntity(level, this.position().add(0.0, 5.6, 0.0), VfxEntity.HOLO_CLOCK, 0.0, 0.0, 2.6, 28, six));
      this.sound(ModSounds.DOOM_BELL, 2.6, 0.85);
    }
    if (t === 16) this.sound(ModSounds.TICK, 2.4, 0.55);
    if (t === 26) {
      for (let i = 0; i < 8; i++) {
        const a = toRadians(this.getYRot() + i * 45.0);
        const at = this.position().add(-Math.sin(a) * 5.0, 2.0, Math.cos(a) * 5.0);
        level.addFreshEntity(new VfxEntity(level, at, VfxEntity.SHATTER, toDegrees(a), 0.0, 1.6, 14, 0));
      }
      level.addFreshEntity(new VfxEntity(level, this.position().add(0.0, 5.6, 0.0), VfxEntity.SHATTER, this.getYRot(), 0.0, 3.2, 16, 0));
      this.sound(ModSounds.SHATTER, 2.8, 0.75);
    }
  }

  // ================================================================ her arrival
  tickSummon(level, left) {
    const e = AbsoluteEntity.SUMMON_TICKS - left;
    const p = this.nearestPlayer(32.0);
    if (p != null) this.faceTowards(p);
    this.summonGate(level, e);
    if (e === 2) {
      level.addFreshEntity(new ClockFieldEntity(level, this.position(), 4.5, 336, 1, this));
      this.sound(ModSounds.SLOW_FIELD, 2.4, 1.1);
    } else if (e >= 24 && e <= 266 && (e - 24) % 22 === 0) {
      const k = idiv(e - 24, 22);
      this.sound(ModSounds.TICK, 0.9, k % 2 === 0 ? 0.88 : 1.12);
    }
    const f = e / AbsoluteEntity.SUMMON_TICKS;
    const r = 7.0 * (1.0 - f) + 0.6;
    AbsoluteEntity.ring(level, ModParticles.STAR, this.position().add(0.0, 1.0 + (1.0 - f) * 4.0, 0.0), r, e > 200 ? 14 : 8);
    if (e > 180 && e % 4 === 0) AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.position().add(0.0, 0.2, 0.0), 6, 1.5, 0.02);
    if (left === 1) {
      this.scaleForParty(level);
      AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 120, 1.6, 0.45);
      AbsoluteEntity.burst(level, ModParticles.CLOCK_SPARK, this.position().add(0.0, 1.0, 0.0), 80, 2.5, 0.35);
      this.sound(ModSounds.TIME_RESUME, 3.8, 0.85);
      this.sound(ModSounds.CHIME, 2.8, 1.15);
      // players within 6 are knocked back (the dummy player stays put)
    }
  }

  /**
   * The first seconds of her arrival: a clock gate opens in the sky and two strands of starlight climb to it, space
   * tears open in front of it, and she gathers out of the light that pours in.
   */
  summonGate(level, e) {
    const heart = this.position().add(0.0, 5.0, 0.0); // her chest while she hovers (the summon pose floats her 4 up)
    const yaw = this.getYRot();
    if (e === 8) {
      const back = Vec3.directionFromRotation(0.0, yaw).scale(-1.3);
      level.addFreshEntity(new VfxEntity(level, heart.add(back), VfxEntity.SIGIL, yaw, 0.0, 2.8, 175, 0));
      this.sound(ModSounds.CIRCLE_MARK, 1.6, 0.8);
    }
    if (e >= 10 && e < AbsoluteEntity.SUMMON_TEAR + 4) {
      for (let k = 0; k < 2; k++) {
        for (let j = 0; j < 3; j++) {
          const h = ((e - 10) / 52.0 + j / 3.0) % 1.0;
          const ang = h * Math.PI * 4.0 + k * Math.PI + e * 0.12;
          const rad = 0.3 + 1.7 * (1.0 - h);
          level.sendParticles(ModParticles.STAR, this.getX() + Math.cos(ang) * rad, this.getY() + 0.2 + h * 4.8, this.getZ() + Math.sin(ang) * rad, 1, 0.0, 0.0, 0.0, 0.0);
        }
      }
    }
    if (e === AbsoluteEntity.SUMMON_TEAR) {
      level.addFreshEntity(new VfxEntity(level, heart, VfxEntity.SPACE_CUT, yaw, 90.0, 4.4, 22, 0));
      level.addFreshEntity(new VfxEntity(level, heart, VfxEntity.FLASH, 0.0, 0.0, 1.6, 10, 0));
      level.playSound(null, heart.x, heart.y, heart.z, ModSounds.SPACE_CUT, 'hostile', 1.2, 0.7);
    }
    if (e > AbsoluteEntity.SUMMON_TEAR && e < AbsoluteEntity.SUMMON_FORMED) {
      // starlight drawn in from all around, into the shape of her
      for (let i = 0; i < 4; i++) {
        const d = this.randomDirection(1.0);
        const from = heart.add(d.scale(2.8));
        level.sendParticles(ModParticles.STAR, from.x, from.y, from.z, 0, -d.x, -d.y, -d.z, 0.21);
      }
    }
    if (e === AbsoluteEntity.SUMMON_FORMED) {
      level.addFreshEntity(new VfxEntity(level, heart, VfxEntity.FLASH, 0.0, 0.0, 2.4, 12, 0));
      AbsoluteEntity.burst(level, ModParticles.STAR, heart, 60, 0.7, 0.25);
      this.sound(ModSounds.ECHO_APPEAR, 2.0, 1.15);
    }
  }

  // ================================================================ death and removal
  tickDeath() {
    if (this.isEcho()) {
      this.tickEchoDeath();
      return;
    }
    this.deathTicks++;
    const level = this.level();
    if (this.deathTicks === 1) {
      this.releaseTimeStop(false);
      this.sound(ModSounds.REWIND, 4.0, 0.6);
    }
    if (this.deathTicks % 4 === 0) {
      AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 6 + idiv(this.deathTicks, 4), 0.6, 0.12);
      AbsoluteEntity.spiral(level, this.position().add(0.0, 1.0, 0.0), this.deathTicks, false);
    }
    if (this.deathTicks % 16 === 0) this.sound(ModSounds.TICK, 1.8, 1.3 - this.deathTicks * 0.01);
    if (this.deathTicks >= 80 && !this.isRemoved()) {
      AbsoluteEntity.burst(level, ModParticles.STAR, this.position().add(0.0, 1.0, 0.0), 150, 1.5, 0.5);
      this.sound(ModSounds.TIME_RESUME, 5.0, 0.6);
      this.makePoofParticles(); // entity event 60
      this.remove('killed');
    }
  }

  /** LivingEntity.makePoofParticles (entity event 60). */
  makePoofParticles() {
    const level = this.level();
    for (let i = 0; i < 20; i++) {
      const R = this.random;
      level.addParticle(POOF, this.getRandomX(1.0), this.getRandomY(), this.getRandomZ(1.0), R.nextGaussian() * 0.02, R.nextGaussian() * 0.02, R.nextGaussian() * 0.02);
    }
  }

  die() {
    if (this.dead) return;
    const level = this.level();
    if (this.isEcho()) {
      this.removeAccel();
      const m = this.masterId != null ? this.entityByUUID(this.masterId) : null;
      if (m instanceof AbsoluteEntity) m.echoFell(level, this.getVariant());
      this.dead = true;
      return;
    }
    this.dismissEchoes(level);
    this.releaseTimeStop(false);
    this.removeAccel();
    this.gauge.reset(level);
    this.endDoom();
    this.dead = true;
  }

  remove(reason = 'discarded') {
    if (this.removed) return;
    if (!this.isEcho()) {
      const level = this.level();
      this.dismissEchoes(level); // they cannot outlast her
      this.releaseTimeStop(false);
      if (reason === 'discarded') {
        this.endDoom();
        this.gauge.reset(level);
      }
      this.ts().onBossBar(new BossBarPayload(this.getUUID(), this.getPhase(), true));
    }
    this.removed = true;
  }

  discard() { this.remove('discarded'); }

  /** Entity.kill(): a killing blow (she dies, with her death show). */
  kill() { this.startDeath(); }

  // ================================================================ client side
  clientEffects() {
    if (!this.isSummoning() && !this.isDeadOrDying()) {
      const level = this.level();
      if (this.getPhase() >= 3 && this.tickCount % 3 === 0) {
        level.addParticle(ModParticles.STAR, this.getRandomX(0.8), this.getRandomY(), this.getRandomZ(0.8), 0.0, 0.02, 0.0);
      }
      if (this.tickCount % 7 === 0) {
        level.addParticle(ModParticles.CLOCK_SPARK, this.getRandomX(0.6), this.getY() + 0.1, this.getRandomZ(0.6), 0.0, 0.01, 0.0);
      }
    }
  }

  sound(id, vol, pitch) {
    this.level().playSound(null, this.getX(), this.getY(), this.getZ(), id, 'hostile', vol, pitch);
  }

  static burst(level, type, at, count, spread, speed) {
    level.sendParticles(type, at.x, at.y, at.z, count, spread, spread, spread, speed);
  }

  static ring(level, type, at, radius, n) {
    const turn = level.getGameTime() * 0.15;
    for (let i = 0; i < n; i++) {
      const a = turn + (i * Math.PI * 2.0) / n;
      level.sendParticles(type, at.x + Math.cos(a) * radius, at.y, at.z + Math.sin(a) * radius, 1, 0.0, 0.0, 0.0, 0.0);
    }
  }

  static spiral(level, at, t, backwards) {
    for (let i = 0; i < 3; i++) {
      const a = (backwards ? -1 : 1) * t * 0.5 + (i * Math.PI * 2.0) / 3.0;
      const r = 1.2;
      level.sendParticles(ModParticles.CLOCK_SPARK, at.x + Math.cos(a) * r, at.y + Math.sin(t * 0.3) * 0.5, at.z + Math.sin(a) * r, 1, 0.0, 0.0, 0.0, 0.0);
    }
  }

  // ================================================================ preview controls
  /** Auto mode = her own AI (tickIdle picks attacks). opts.phaseEvery: break a phase floor every N fighting ticks. */
  setAutoMode(on = true, opts = {}) {
    this.autoMode = !!on;
    if (opts && opts.phaseEvery !== undefined) this.autoPhaseEvery = Math.max(0, opts.phaseEvery | 0);
    this._autoPhaseTicks = 0;
    return this;
  }

  /** Puts her straight into phase 1..4 with what entering it sets up (cooldowns, doom clocks, echoes), no show. */
  forcePhase(phase, opts = {}) {
    const level = this.level();
    const ph = clamp(phase | 0, 1, 4);
    const was = this.getPhase();
    this._phase = ph;
    if (ph !== was) {
      this.rewindUsedThisPhase = false;
      if (ph >= 2 && was < 2) this.stoppedCd = 60;
      if (ph >= 3 && was < 3) this.worldCd = 80;
    }
    if (ph >= 3 && !this.doomActive) this.startDoom();
    if (ph < 3 && this.doomActive) this.endDoom();
    if (ph >= 4) {
      if (opts.echoes !== false && this.echoOf(level, this.futureId) == null && this.echoOf(level, this.pastId) == null) {
        this.futureId = null;
        this.pastId = null;
        this.splitEchoes(level);
      }
    } else {
      this.dismissEchoes(level);
      this.futureId = null;
      this.pastId = null;
      this.futureDown = false;
      this.pastDown = false;
    }
    this.syncPhaseToBar();
    return this;
  }

  /** Stops whatever she is doing (or her arrival / reeling) so a new action can start cleanly. */
  clearForAction() {
    if (this.isDeadOrDying()) return false;
    this._summon = 0;
    if (this.getAction() !== 0 || this.timeStopped) this.interruptAction();
    this.releaseTimeStop(false);
    this.staggerTicks = 0;
    this.pendingPhase = false;
    this.doomPending = false;
    this.globalCooldown = 0;
    this._hooks.length = 0;
    return true;
  }

  /** Forces action `a` (A_* id) right now, in phase opts.phase if given. */
  startActionNow(a, opts = {}) {
    if (!this.clearForAction()) return this;
    if (opts.phase) this.forcePhase(opts.phase, opts);
    if (this.getTarget() == null) this.setTarget(this.nearestPlayer(40.0));
    this.startAction(a);
    return this;
  }

  /** The phase change show into `phase` (2..4). */
  startPhaseShow(phase) {
    if (!this.clearForAction()) return this;
    this.forcePhase(clamp(phase, 2, 4) - 1, { echoes: false });
    this.futureDown = false;
    this.pastDown = false;
    this.startAction(AbsoluteEntity.A_PHASE);
    return this;
  }

  /** Her arrival: 306 ticks of summon (gate, tear, gathering light, drop). */
  startSummon() {
    if (this.isDeadOrDying()) return this;
    this.clearForAction();
    this.forcePhase(1);
    this._summon = AbsoluteEntity.SUMMON_TICKS;
    this._action = 0;
    this.actionTicks = 0;
    return this;
  }

  /** A killing blow: the 80-tick death show, then she is removed. */
  startDeath() {
    if (this.isDeadOrDying()) return this;
    this._summon = 0;
    this.health = 0;
    this.level().playSound(null, this.getX(), this.getY(), this.getZ(), SoundEvents.HOSTILE_DEATH, 'hostile', 1.0, (this.random.nextFloat() - this.random.nextFloat()) * 0.2 + 1.0);
    this.die(null);
    return this;
  }

  /** Phase 4: her Future (V_FUTURE) or Past (V_PAST) starts action `a` as soon as it has stepped out of her. */
  startEchoAction(variant, a) {
    if (!this.clearForAction()) return this;
    this.forcePhase(4);
    const id = variant === AbsoluteEntity.V_FUTURE ? this.futureId : this.pastId;
    const e = this.echoOf(this.level(), id);
    if (e) {
      if (e.getAction() !== 0) e.interruptAction();
      e._action = 0;
      e.staggerTicks = 0;
      e.queuedAction = a;
    }
    return this;
  }

  /** Runs fn(boss) on the first tick cond(boss) holds (within `within` ticks). */
  after(cond, fn, within = 400) {
    this._hooks.push({ cond, fn, until: this.tickCount + within });
    return this;
  }

  runHooks() {
    if (this._hooks.length === 0) return;
    const list = this._hooks;
    this._hooks = [];
    for (const h of list) {
      if (this.tickCount > h.until || this.removed) continue;
      if (h.cond(this)) h.fn(this);
      else this._hooks.push(h);
    }
  }

  /** Is anything of hers still playing (an action, her arrival or death, reeling, stopped time, party props)? */
  isBusy() {
    return this.getAction() !== 0 || this.isSummoning() || this.isDeadOrDying() || this.staggerTicks > 0 || this.timeStopped
      || this.partyProps.some((e) => e.isAlive()) || this._hooks.length > 0
      || [this.futureId, this.pastId].some((id) => { const e = this.echoOf(this.level(), id); return !!(e && (e.getAction() !== 0 || e.mergeState !== 0 || e.queuedAction)); });
  }

  /** Preview only: what she would have recorded walking in from her right over the last five seconds. */
  seedHistory() {
    const here = this.position();
    const side = Vec3.directionFromRotation(0.0, this.getYRot() + 90.0);
    const back = Vec3.directionFromRotation(0.0, this.getYRot()).scale(-1.0);
    for (let i = 0; i < HISTORY; i++) {
      const k = 1.0 - i / (HISTORY - 1);
      const p = here.add(side.scale(6.0 * k)).add(back.scale(2.5 * Math.sin(k * Math.PI)));
      this.posHistory[i] = new Vec3(p.x, here.y, p.z);
      this.hpHistory[i] = this.getHealth();
    }
    this.historyIndex = 0;
    this.historyCount = HISTORY;
  }
}

/**
 * Phase 4: one of the two times that split off from Absolute, her Future (blue) or her Past (orange).
 * All of its behaviour lives in AbsoluteEntity (see tickEcho).
 */
export class AbsoluteEcho extends AbsoluteEntity {
  constructor(level) {
    super(level, 'absolute:absolute_echo');
    this._summon = 0;
  }
  isEcho() { return true; }
}

// ------------------------------------------------------------------ preview API
const A = AbsoluteEntity;
const clientPlayer = (b) => (b.level().env && b.level().env.player) || b.level().player || b.level().players()[0];

/** Every attack or sequence a player sees in the fight; run(boss) forces it right now. */
export const ACTIONS = [
  { id: 'summon', label: '소환 등장', phase: 1, run: (b) => b.startSummon() },
  { id: 'blink_slash_1', label: '순간이동 베기 2연', phase: 1, run: (b) => b.startActionNow(A.A_BLINK_SLASH, { phase: 1 }) },
  { id: 'blink_slash_2', label: '순간이동 베기 3연', phase: 2, run: (b) => b.startActionNow(A.A_BLINK_SLASH, { phase: 2 }) },
  { id: 'blink_slash_3', label: '순간이동 베기 4연', phase: 3, run: (b) => b.startActionNow(A.A_BLINK_SLASH, { phase: 3 }) },
  { id: 'blink_slash_4', label: '순간이동 베기 5연', phase: 4, run: (b) => b.startActionNow(A.A_BLINK_SLASH, { phase: 4 }) },
  { id: 'reap_1', label: '낫 베기', phase: 1, run: (b) => b.startActionNow(A.A_REAP, { phase: 1 }) },
  { id: 'reap_2', label: '낫 베기 + 근접 회전', phase: 2, run: (b) => b.startActionNow(A.A_REAP, { phase: 2 }) },
  { id: 'reap_3', label: '낫 베기 3연', phase: 3, run: (b) => b.startActionNow(A.A_REAP, { phase: 3 }) },
  { id: 'accel_1', label: '시간 가속', phase: 1, run: (b) => b.startActionNow(A.A_ACCEL, { phase: 1 }) },
  { id: 'accel_3', label: '시간 가속 (강화)', phase: 3, run: (b) => b.startActionNow(A.A_ACCEL, { phase: 3 }) },
  { id: 'slow_field_1', label: '감속 장판', phase: 1, run: (b) => b.startActionNow(A.A_SLOW_FIELD, { phase: 1 }) },
  { id: 'slow_field_3', label: '감속 장판 (강화)', phase: 3, run: (b) => b.startActionNow(A.A_SLOW_FIELD, { phase: 3 }) },
  { id: 'minute_fall', label: '떨어지는 분침', phase: 1, run: (b) => b.startActionNow(A.A_MINUTE_FALL, { phase: 1 }) },
  { id: 'sync', label: '시각 맞추기', phase: 2, run: (b) => b.startActionNow(A.A_SYNC, { phase: 2 }) },
  { id: 'stopped_moment_2', label: '정지된 순간 (바늘 8개)', phase: 2, run: (b) => b.startActionNow(A.A_STOPPED_MOMENT, { phase: 2 }) },
  { id: 'stopped_moment_3', label: '정지된 순간 (바늘 12개)', phase: 3, run: (b) => b.startActionNow(A.A_STOPPED_MOMENT, { phase: 3 }) },
  {
    id: 'stopped_break_free', label: '정지된 순간 탈출 (시간 파쇄)', phase: 2,
    run: (b) => b.startActionNow(A.A_STOPPED_MOMENT, { phase: 2 })
      .after((x) => x.getAction() === A.A_STOPPED_MOMENT && x.actionTicks >= 50, (x) => x.breakFree(x.level(), clientPlayer(x))),
  },
  { id: 'the_world', label: '더 월드', phase: 3, run: (b) => b.startActionNow(A.A_THE_WORLD, { phase: 3 }) },
  {
    id: 'world_break_free', label: '더 월드 탈출', phase: 3,
    run: (b) => b.startActionNow(A.A_THE_WORLD, { phase: 3 })
      .after((x) => x.getAction() === A.A_THE_WORLD && x.actionTicks >= 66, (x) => x.breakFree(x.level(), clientPlayer(x))),
  },
  {
    id: 'rewind', label: '시간 역행', phase: 2,
    run: (b) => { if (b.clearForAction()) { b.forcePhase(2); b.seedHistory(); b.startAction(A.A_REWIND); } },
  },
  {
    id: 'rewind_cut', label: '시간 역행 끊기', phase: 2,
    run: (b) => {
      if (!b.clearForAction()) return;
      b.forcePhase(2);
      b.seedHistory();
      b.startAction(A.A_REWIND);
      b.after((x) => x.getAction() === A.A_REWIND && x.actionTicks >= 14, (x) => x.cutRewind(x.level(), clientPlayer(x)));
    },
  },
  {
    id: 'parry', label: '패링 → 그로기', phase: 1,
    run: (b) => { b.startActionNow(A.A_BLINK_SLASH, { phase: 1 }); b.gauge.armParry(1); },
  },
  { id: 'stagger', label: '그로기', phase: 1, run: (b) => { if (b.clearForAction()) b.stagger(b.level(), 50); } },
  { id: 'phase_2', label: '2페이즈 전환', phase: 2, run: (b) => b.startPhaseShow(2) },
  { id: 'phase_3', label: '3페이즈 전환 (파멸의 시계)', phase: 3, run: (b) => b.startPhaseShow(3) },
  { id: 'phase_4', label: '4페이즈 전환 (미래·과거 분열)', phase: 4, run: (b) => b.startPhaseShow(4) },
  { id: 'foresight', label: '미래의 잔영: 예지 베기', phase: 4, run: (b) => b.startEchoAction(A.V_FUTURE, A.A_FORESIGHT) },
  { id: 'past_trail', label: '과거의 잔영: 지나온 자리', phase: 4, run: (b) => b.startEchoAction(A.V_PAST, A.A_PAST_TRAIL) },
  { id: 'death', label: '사망', phase: null, run: (b) => b.startDeath() },
];

/**
 * createBoss(world, pos, yawDeg, opts?): makes her, adds her to the world and returns her.
 * opts.summon (default false): start with the 306-tick arrival; opts.phase: 1..4; opts.auto (default true).
 */
export function createBoss(world, pos, yawDeg = 0, opts = {}) {
  const b = new AbsoluteEntity(world);
  b.moveTo(pos.x, Math.max(FLOOR_Y, pos.y), pos.z, yawDeg, 0);
  b.yBodyRot = b.yBodyRotO = b.yHeadRot = b.yHeadRotO = yawDeg;
  b.bodyRotationControl.lastStableYHeadRot = yawDeg;
  b._summon = opts.summon ? AbsoluteEntity.SUMMON_TICKS : 0;
  if (opts.arenaCenter) b.arenaCenterPos = opts.arenaCenter;
  b.setAutoMode(opts.auto !== false, { phaseEvery: opts.phaseEvery || 0 });
  world.addFreshEntity(b);
  if (opts.phase && opts.phase > 1) b.forcePhase(opts.phase);
  return b;
}

export { ModSounds, ModParticles };
export default AbsoluteEntity;
