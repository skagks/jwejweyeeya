// Port of the mod's time-stop state:
//  - com.absolute.time.ClientState  (client: the grey of stopped time, the dome, which entities look frozen)
//    -> every public static method is an instance method of TimeState with the same name and meaning;
//  - com.absolute.time.TimeStopManager (server: zones where entities stop ticking) -> TimeState.manager;
//  - com.absolute.time.TimeRate -> TimeRate.of(entity, timeState) / timeState.rateOf(entity);
//  - the payload targets CinematicState (screen cuts / break free) and DoomState (phase 3 doom clock)
//    -> timeState.cinematic / timeState.doom.
// Network payloads become direct calls: timeState.onTimeStop(payload), onBossBar(payload),
// onCinematic(payload), onDoom(payload).
//
// System.currentTimeMillis()/Util.getMillis() are replaced by the viewer clock (env.nanoTime() / 1e6),
// so pausing the viewer pauses every fade. Mob effects (CHRONO_LOCK, TIME_DILATION, TIME_HASTE) are tracked
// here per entity because the viewer's DummyPlayer does not keep effects.
import { Vec3 } from '../mc.js';
import { DummyPlayer } from '../world.js';
import { VfxEntity } from './vfx_entity.js';

export const Effects = {
  CHRONO_LOCK: 'absolute:chrono_lock',
  TIME_DILATION: 'absolute:time_dilation',
  TIME_HASTE: 'absolute:time_haste',
};

// ------------------------------------------------------------------ payload records
export class TimeStopPayload {
  static MODE_END = 0;
  static MODE_STOPPED_MOMENT = 1;
  static MODE_THE_WORLD = 2;
  static MODE_WATCH = 3;
  constructor(mode, durationTicks, x, y, z, radius, freezeWorld) {
    this.mode = mode | 0;
    this.durationTicks = durationTicks | 0;
    this.x = x; this.y = y; this.z = z;
    this.radius = radius;
    this.freezeWorld = !!freezeWorld;
  }
  static end() { return new TimeStopPayload(0, 0, 0, 0, 0, 0, false); }
}

export class CinematicPayload {
  static CUT_MARK = 1;
  static CUT_RELEASE = 2;
  static BREAK_FREE = 3;
  constructor(kind, seed) { this.kind = kind | 0; this.seed = seed | 0; }
}

export class BossBarPayload {
  constructor(barId, phase, remove) { this.barId = barId; this.phase = phase | 0; this.remove = !!remove; }
}

export class DoomPayload {
  constructor(hours, rate) { this.hours = hours; this.rate = rate; }
}

/** Reads a record component whether it was given as a field or as a Java-style accessor. */
function rc(p, k) { const v = p[k]; return typeof v === 'function' ? v.call(p) : v; }

function isPlayer(e) { return e instanceof DummyPlayer || (e && e.type === 'player'); }
function isBoss(e) { return !!(e && (e.isAbsoluteBoss === true || e.type === 'absolute:absolute' || e.type === 'absolute:absolute_echo')); }

// ------------------------------------------------------------------ TimeStopManager (server)
export class TimeStopManager {
  constructor() { this.ZONES = []; }

  /** add(level, center, radius, ticks, source) — a zone where everything not exempt stops ticking. */
  add(level, center, radius, ticks, source) {
    this.ZONES.push({ level, center, radius, endTick: level.getGameTime() + ticks, source: source == null ? null : source.getUUID() });
  }

  endFrom(e) {
    const id = e.getUUID();
    this.ZONES = this.ZONES.filter((z) => z.source !== id);
  }

  hasZones() { return this.ZONES.length > 0; }

  isFrozen(e) {
    if (this.ZONES.length === 0 || TimeStopManager.isExempt(e)) return false;
    const level = e.level();
    const t = level ? level.getGameTime() : 0;
    const pos = e.position();
    for (const z of this.ZONES) {
      if (z.level === level && t < z.endTick && e.getUUID() !== z.source && pos.distanceToSqr(z.center) <= z.radius * z.radius) return true;
    }
    return false;
  }

  /** Players, VFX that ignore stopped time, Absolute herself (and her echoes). No dragons or withers here. */
  static isExempt(e) {
    return isPlayer(e) || (e instanceof VfxEntity && e.ignoresTimeStop()) || isBoss(e);
  }

  prune(level) {
    if (this.ZONES.length === 0) return;
    const t = level.getGameTime();
    this.ZONES = this.ZONES.filter((z) => !(z.level === level && t >= z.endTick));
  }

  clear() { this.ZONES.length = 0; }
}

// ------------------------------------------------------------------ TimeRate
export const TimeRate = {
  STOPPED: 0.0,
  SLOW: 0.4,
  NORMAL: 1.0,
  FAST: 1.6,
  /** TimeRate.of(entity, timeState?) */
  of(e, ts = null) {
    const has = (id) => (ts ? ts.hasEffect(e, id) : false) || (e && typeof e.hasEffect === 'function' && e.hasEffect(id) === true);
    if (has(Effects.CHRONO_LOCK)) return 0.0;
    if (has(Effects.TIME_DILATION)) return 0.4;
    return has(Effects.TIME_HASTE) ? 1.6 : 1.0;
  },
};

// ------------------------------------------------------------------ CinematicState
/** A cut across the screen: angle (radians), offset from the centre (fraction of the short side), seed, birth (ms). */
export class Cut {
  constructor(angle, offset, seed, born) { this._angle = angle; this._offset = offset; this._seed = seed; this._born = born; }
  angle() { return this._angle; }
  offset() { return this._offset; }
  seed() { return this._seed; }
  born() { return this._born; }
}

export class CinematicState {
  constructor(ts) {
    this.ts = ts;
    this.CUTS = [];
    this.releaseAt = -1;
    this.doomed = false;
    this.breakAt = -1;
    this.breakSeed = 0;
    /** Camera shake waiting for the client thread. */
    this.pendingShake = 0;
    /** 2D cinematic sound cue waiting for the client tick (1 = cut mark, 2 = cut release, 3 = break free). */
    this.pendingSound = 0;
    this.endSeen = -1;
  }

  static hash(v) {
    let h = Math.imul(v | 0, 0x27d4eb2d);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b | 0);
    h ^= h >>> 13;
    return (h & 0xffff) / 65535;
  }
  hash(v) { return CinematicState.hash(v); }

  onPayload(p) {
    const now = this.ts.now();
    switch (rc(p, 'kind')) {
      case CinematicPayload.CUT_MARK: {
        const s = rc(p, 'seed') | 0;
        let deg = -70 + 140 * CinematicState.hash(s);
        if (Math.abs(deg) < 12) deg += deg < 0 ? -18 : 18; // never a flat horizon line
        const offset = (CinematicState.hash((Math.imul(s, 7) + 3) | 0) - 0.5) * 0.55;
        if (this.releaseAt >= 0) {
          this.CUTS.length = 0;
          this.releaseAt = -1;
        }
        this.CUTS.push(new Cut(deg * Math.PI / 180, offset, s, now));
        this.pendingShake += 0.12;
        this.pendingSound = 1;
        break;
      }
      case CinematicPayload.CUT_RELEASE:
        this.releaseAt = now;
        this.doomed = rc(p, 'seed') === 1;
        this.pendingShake += this.doomed ? 0.9 : 0.45;
        this.pendingSound = 2;
        break;
      case CinematicPayload.BREAK_FREE:
        this.breakAt = now;
        this.breakSeed = Math.trunc(now) & 0x7fffffff;
        this.pendingShake += 0.6;
        this.pendingSound = 3;
        this.ts.markFreed();
        break;
      default:
        break;
    }
  }

  /** ClientCinematics.housekeeping: old cuts and breaks expire; cuts that never landed fade after time flows. */
  housekeeping(now = this.ts.now()) {
    if (this.releaseAt >= 0 && now - this.releaseAt > 1000) {
      this.CUTS.length = 0;
      this.releaseAt = -1;
    }
    if (this.breakAt >= 0 && now - this.breakAt > 1000) this.breakAt = -1;
    if (this.CUTS.length > 0 && this.releaseAt < 0) {
      if (this.ts.timeStopped()) this.endSeen = -1;
      else if (this.endSeen < 0) this.endSeen = now;
      else if (now - this.endSeen > 500) { this.CUTS.length = 0; this.endSeen = -1; }
    }
  }

  clear() {
    this.CUTS.length = 0;
    this.releaseAt = -1;
    this.breakAt = -1;
    this.pendingShake = 0;
    this.pendingSound = 0;
    this.endSeen = -1;
  }
}

// ------------------------------------------------------------------ DoomState
/** This client's own doom clock (hours on the dial, clock seconds per real second), extrapolated between updates. */
export class DoomState {
  constructor(ts) { this.ts = ts; this.hours = -1; this._rate = 0; this.receivedAt = 0; }
  onPayload(p) { this.hours = rc(p, 'hours'); this._rate = rc(p, 'rate'); this.receivedAt = this.ts.now(); }
  /** Running, and heard from recently (the server re-sends every few ticks). */
  active() { return this.hours >= 0 && this.ts.now() - this.receivedAt < 3000; }
  /** Hours on the dial now, 0..12 (0 = XII). */
  hoursNow() {
    const h = this.hours + this._rate * ((this.ts.now() - this.receivedAt) / 1000) / 3600;
    return ((h % 12) + 12) % 12;
  }
  /** Clock seconds per real second right now. */
  rate() { return this._rate; }
  clear() { this.hours = -1; }
}

// ------------------------------------------------------------------ ClientState (+ the rest)
/** ChronoKey's 2D cues: SimpleSoundInstance.forUI(sound, pitch, volume) -> [id, pitch, volume]. */
const UI_SOUNDS = {
  1: [['absolute:space_cut', 1.05, 0.55]],
  2: [['absolute:shatter', 0.78, 0.85], ['absolute:space_cut', 0.72, 0.85]],
  3: [['absolute:shatter', 0.95, 0.9], ['absolute:time_break', 1.0, 0.85]],
};

export class TimeState {
  static DOME_EXPAND = 0.55;

  constructor(env = null) {
    this.env = env;
    this.DOME_EXPAND = TimeState.DOME_EXPAND;
    this.manager = new TimeStopManager();
    this.cinematic = new CinematicState(this);
    this.doom = new DoomState(this);
    /** entity uuid -> Map(effect id -> ticks left) */
    this.effects = new Map();
    /**
     * Frozen entities keep their tickCount while time is stopped (the mod's renderers draw them at age tickCount
     * when frozen and expect it to stand still). Set false to count ticks like NeoForge does before the cancelled
     * EntityTickEvent.Pre.
     */
    this.holdFrozenTickCount = true;
    /** tick() plays the 2D cinematic cue sounds and passes the pending camera shake to env.shake (ChronoKey / ClientCinematics). */
    this.autoCinematicFx = true;
    this._t0 = null;
    this._resetClient();
  }

  attach(env) { this.env = env; return this; }

  /** Milliseconds on the viewer clock (stands in for System.currentTimeMillis()). */
  now() {
    const env = this.env;
    if (env && typeof env.nanoTime === 'function') return env.nanoTime() / 1e6;
    const t = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._t0 == null) this._t0 = t;
    return t - this._t0;
  }

  _resetClient() {
    this.ZONES = [];
    this.BOSS_BARS = new Map();
    this._screenMode = 0;
    this.screenStart = 0;
    this.screenEnd = 0;
    this.screenCenter = null;
    this.screenRadius = 0;
    this.greyFrom = -1;
    /** When this player tore free of the current stop (-1 = held like everyone else). */
    this.freedAt = -1;
  }

  // ================================================================ ClientState
  markFreed() { this.freedAt = this.now(); }

  /** 0..1: how far the grey has lifted for a player who tore free. */
  freed() {
    if (this.freedAt < 0) return 0;
    return Math.min(1, Math.max(0, (this.now() - this.freedAt) / 400));
  }

  /** ClientState.onTimeStop(TimeStopPayload) */
  onTimeStop(p) {
    const now = this.now();
    this.freedAt = -1;
    const mode = rc(p, 'mode');
    if (mode === 0) {
      if (this.screenEnd > now) this.screenEnd = now;
      this.ZONES.length = 0;
    } else {
      const x = rc(p, 'x'), y = rc(p, 'y'), z = rc(p, 'z'), radius = rc(p, 'radius');
      this._screenMode = mode;
      this.screenStart = now;
      this.screenEnd = now + rc(p, 'durationTicks') * 50;
      this.greyFrom = -1;
      const domed = mode === 2 || mode === 1;
      this.screenCenter = domed ? new Vec3(x, y + 1.0, z) : null;
      this.screenRadius = radius;
      if (rc(p, 'freezeWorld')) this.ZONES.push({ center: new Vec3(x, y, z), radius, endMillis: this.screenEnd });
    }
  }

  onBossBar(p) {
    if (rc(p, 'remove')) this.BOSS_BARS.delete(rc(p, 'barId'));
    else this.BOSS_BARS.set(rc(p, 'barId'), rc(p, 'phase'));
  }

  bossPhase(id) { return this.BOSS_BARS.has(id) ? this.BOSS_BARS.get(id) : null; }

  /** Client view: is this entity held still by a stopped world (drawn without interpolation)? */
  isFrozen(e) {
    if (this.ZONES.length > 0 && !TimeStopManager.isExempt(e)) {
      const now = this.now();
      this.ZONES = this.ZONES.filter((z) => now < z.endMillis);
      const pos = e.position();
      for (const z of this.ZONES) if (pos.distanceToSqr(z.center) <= z.radius * z.radius) return true;
      return false;
    }
    return false;
  }

  domeRadius(t) {
    const k = Math.min(1, Math.max(0, t / 0.55));
    const r = 1 - k;
    return this.screenRadius * (1 - r * r * r);
  }

  greyStart(pos) {
    if (this.screenCenter != null && pos != null) {
      if (this.greyFrom < 0) {
        const now = this.now();
        const d = pos.distanceTo(this.screenCenter);
        if (d <= this.domeRadius((now - this.screenStart) / 1000)) this.greyFrom = now;
      }
      return this.greyFrom;
    }
    return this.screenStart;
  }

  /** 0..1 grey of the screen seen from `pos` (the camera). */
  screenStrength(pos) {
    if (this._screenMode === 0) return 0;
    const now = this.now();
    const k = (this._screenMode === 3 ? 0.7 : 1.0) * (1 - 0.55 * this.freed());
    const from = this.greyStart(pos);
    if (now < this.screenEnd) return from < 0 ? 0 : k * Math.min(1, (now - from) / 200);
    const f = 1 - (now - this.screenEnd) / 450;
    if (f <= 0) { this._screenMode = 0; return 0; }
    return from < 0 ? 0 : k * f;
  }

  /** The World's negative flash as the dome passes and as time flows again. */
  invertStrength(pos) {
    if (this._screenMode !== 2) return 0;
    const now = this.now();
    const from = this.greyStart(pos);
    if (from >= 0 && now < this.screenEnd) {
      const a = now - from;
      if (a < 350) return 1 - a / 350;
    }
    const b = now - this.screenEnd;
    return from >= 0 && b >= 0 && b < 250 ? 0.6 * (1 - b / 250) : 0;
  }

  screenMode() { return this._screenMode; }

  timeStopped() { return this._screenMode !== 0 && this.now() < this.screenEnd; }

  millisSinceStart() { return this.now() - this.screenStart; }

  /** ClientState.clear() (logout). */
  clear() {
    this.ZONES.length = 0;
    this.BOSS_BARS.clear();
    this._screenMode = 0;
    this.freedAt = -1;
  }

  // ================================================================ viewer helpers
  _cameraPos() {
    const env = this.env;
    const cam = env && env.camera;
    if (cam && typeof cam.getPosition === 'function') return cam.getPosition();
    const p = env && env.player;
    return p && p.getEyePosition ? p.getEyePosition() : null;
  }

  /** Grey amount for the viewer right now (screenStrength at the camera). */
  getStopIntensity() { return this.screenStrength(this._cameraPos()); }

  /** Inversion flash for the viewer right now (invertStrength at the camera). */
  getInvertIntensity() { return this.invertStrength(this._cameraPos()); }

  // ================================================================ payload shortcuts
  onCinematic(kindOrPayload, seed = 0) {
    this.cinematic.onPayload(typeof kindOrPayload === 'object' ? kindOrPayload : new CinematicPayload(kindOrPayload, seed));
  }

  onDoom(hoursOrPayload, rate = 0) {
    this.doom.onPayload(typeof hoursOrPayload === 'object' ? hoursOrPayload : new DoomPayload(hoursOrPayload, rate));
  }

  doomActive() { return this.doom.active(); }
  doomHoursNow() { return this.doom.hoursNow(); }
  doomRate() { return this.doom.rate(); }

  // ================================================================ TimeStopManager / TimeRate
  /** TimeStopManager.add */
  addZone(level, center, radius, ticks, source) { this.manager.add(level, center, radius, ticks, source); }
  endFrom(e) { this.manager.endFrom(e); }
  hasZones() { return this.manager.hasZones(); }
  /** TimeStopManager.isFrozen: the level skips this entity's tick (EntityTickEvent.Pre cancelled). */
  isFrozenServer(e) { return this.manager.isFrozen(e); }
  shouldSkipTick(e) { return this.manager.isFrozen(e); }
  isExempt(e) { return TimeStopManager.isExempt(e); }
  rateOf(e) { return TimeRate.of(e, this); }

  // ================================================================ mob effects
  addEffect(e, id, duration) {
    if (!e) return;
    const key = e.getUUID();
    let m = this.effects.get(key);
    if (!m) { m = new Map(); this.effects.set(key, m); }
    const had = m.get(id) || 0;
    m.set(id, Math.max(had, duration | 0));
  }

  removeEffect(e, id) {
    if (!e) return;
    const m = this.effects.get(e.getUUID());
    if (m) m.delete(id);
  }

  hasEffect(e, id) {
    if (!e) return false;
    const m = this.effects.get(e.getUUID());
    return !!(m && (m.get(id) || 0) > 0);
  }

  effectTicks(e, id) {
    const m = e ? this.effects.get(e.getUUID()) : null;
    return m ? m.get(id) || 0 : 0;
  }

  // ================================================================ world integration
  /** installFreeze(world) + trackEffects(each player): what the boss installs on its level when it is added. */
  install(world) {
    this.installFreeze(world);
    if (world && typeof world.players === 'function') for (const p of world.players()) this.trackEffects(p);
  }

  /**
   * Gives an entity (the viewer's DummyPlayer, whose addEffect/hasEffect/removeEffect are no-ops) mob effects backed
   * by this TimeState, so effects other ports apply (a slow field's TIME_DILATION, an acceleration's TIME_HASTE,
   * her CHRONO_LOCK) are seen by TimeRate, her doom clocks and the HUD. Idempotent.
   */
  trackEffects(e) {
    if (!e || e.__absoluteEffects === this) return;
    e.__absoluteEffects = this;
    const ts = this;
    const idOf = (x) => (typeof x === 'string' ? x : x && (x.effect || x.id));
    const origAdd = e.addEffect, origHas = e.hasEffect, origRemove = e.removeEffect;
    e.addEffect = function addEffect(inst) {
      const id = idOf(inst);
      if (typeof id === 'string') ts.addEffect(this, id, inst && inst.duration != null ? inst.duration : 1);
      if (typeof origAdd === 'function') origAdd.call(this, inst);
      return true;
    };
    e.hasEffect = function hasEffect(x) {
      const id = idOf(x);
      return (typeof id === 'string' && ts.hasEffect(this, id)) || (typeof origHas === 'function' && origHas.call(this, x) === true);
    };
    e.removeEffect = function removeEffect(x) {
      const id = idOf(x);
      const had = typeof id === 'string' && ts.hasEffect(this, id);
      if (typeof id === 'string') ts.removeEffect(this, id);
      if (typeof origRemove === 'function') origRemove.call(this, x);
      return had;
    };
  }

  /**
   * Makes `world.tick()` honour TimeStopManager: entities inside a stopped world are not ticked
   * (ServerLevel.tickNonPassenger with a cancelled EntityTickEvent.Pre), and zones are pruned after the
   * entities (LevelTickEvent.Post). Idempotent; the boss installs it on its level when it is added.
   */
  installFreeze(world) {
    if (!world || world.__absoluteFreeze === this) return;
    const ts = this;
    world.__absoluteFreeze = this;
    world.tick = function tickWithTimeStop() {
      this.gameTime++;
      for (const e of this.entities.slice()) {
        if (e.removed) continue;
        e.setOldPosAndRot();
        const frozen = ts.manager.isFrozen(e);
        if (frozen && ts.holdFrozenTickCount) continue;
        e.tickCount++;
        if (!frozen) e.tick();
      }
      ts.manager.prune(this);
      this.entities = this.entities.filter((e) => !e.removed);
    };
  }

  /** One game tick of client-side upkeep. Call once per game tick (before or after world.tick()). */
  tick() {
    for (const [key, m] of this.effects) {
      for (const [id, t] of m) {
        if (t <= 1) m.delete(id);
        else m.set(id, t - 1);
      }
      if (m.size === 0) this.effects.delete(key);
    }
    const now = this.now();
    this.ZONES = this.ZONES.filter((z) => now < z.endMillis);
    this.cinematic.housekeeping(now);
    if (this.autoCinematicFx) {
      const c = this.cinematic;
      const env = this.env;
      if (c.pendingShake > 0) {
        if (env && typeof env.shake === 'function') env.shake(c.pendingShake, null, 0);
        c.pendingShake = 0;
      }
      if (c.pendingSound !== 0) {
        const cues = UI_SOUNDS[c.pendingSound];
        c.pendingSound = 0;
        const at = this._cameraPos();
        if (cues && at && env && typeof env.playSound === 'function') {
          for (const [id, pitch, vol] of cues) env.playSound(id, at.x, at.y, at.z, vol, pitch);
        }
      }
    }
  }

  /** Everything back to the start (new world / viewer restart). */
  reset() {
    this._resetClient();
    this.manager.clear();
    this.cinematic.clear();
    this.doom.clear();
    this.effects.clear();
  }
}

export default TimeState;
