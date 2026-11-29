// Bedrock Edition particle effects (.particle.json, the format Snowstorm/Blockbench export).
// Simulation and Molang are handled by Wintersky (MIT, by JannisX11); this module feeds it files
// from the VFS, drives its clock so pause/slow-motion/step work, and spawns effects requested
// by `particle <identifier> <pos>` commands.
import Wintersky from 'wintersky';
import { PLAYER_POS } from './viewport.js';

const BUILT_IN = new Set([
  'textures/particle/particles',
  'textures/flame_atlas',
  'textures/particle/flame_atlas',
  'textures/particle/soul',
  'textures/particle/campfire_smoke',
]);
const BASE_TICK_RATE = 60;

export class BedrockEngine {
  constructor(viewport, vfs, log) {
    this.viewport = viewport;
    this.vfs = vfs;
    this.log = log;
    this.effects = new Map();
    this.speed = 1;
    this.loopMode = 'auto';
    this.loop = true;
    this.main = null;
    this.spawned = [];
    this.acc = 0;
    this.restartTimer = -1;
    this.warned = new Set();
    this.scene = new Wintersky.Scene({
      fetchTexture: (config) => this._fetchTexture(config),
      fetchParticleFile: (identifier) => {
        const e = this.effects.get(identifier);
        if (!e) { this._warnOnce('child:' + identifier, `하위 파티클을 찾을 수 없음: ${identifier}`); return null; }
        return { json: e.json, file_path: e.path };
      },
      tick_rate: BASE_TICK_RATE,
      max_emitter_particles: 30000,
      loop_mode: 'auto',
    });
    this.scene.space.position.copy(PLAYER_POS);
    viewport.scene.add(this.scene.space);
  }

  _warnOnce(key, msg) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.log.warn(msg);
  }

  /** Scan the VFS for particle definitions. */
  index() {
    this.effects.clear();
    this.scene.child_configs = {};
    for (const f of this.vfs.entries()) {
      if (!/\.json$/i.test(f.path)) continue;
      let json;
      try { json = this.vfs.json(f.path); } catch (e) {
        if (/particles?\//i.test(f.path)) this.log.error(`JSON 문법 오류: ${f.path} — ${e.message}`);
        continue;
      }
      const pe = json && json.particle_effect;
      const id = pe && pe.description && pe.description.identifier;
      if (!id) continue;
      if (this.effects.has(id)) this._warnOnce('dup:' + id, `같은 identifier가 여러 파일에 있음: ${id}`);
      const comps = pe.components || {};
      this.effects.set(id, {
        kind: 'bedrock',
        id,
        path: f.path,
        json,
        texture: pe.description.basic_render_parameters?.texture || '',
        material: pe.description.basic_render_parameters?.material || '',
        looping: !!comps['minecraft:emitter_lifetime_looping'],
      });
    }
    // Effects started by another effect's events are "children": list them after the main ones.
    const refs = new Set();
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.particle_effect && node.particle_effect.effect) refs.add(node.particle_effect.effect);
      for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
    };
    for (const e of this.effects.values()) walk(e.json.particle_effect.events);
    for (const e of this.effects.values()) e.child = refs.has(e.id);
    return [...this.effects.values()];
  }

  /** Main effects first (alphabetical), then effects only used as children. */
  sorted() {
    return [...this.effects.values()].sort((a, b) => (a.child - b.child) || a.id.localeCompare(b.id));
  }

  _fetchTexture(config) {
    const p = config.particle_texture_path;
    if (!p) return undefined;
    const file = this.vfs.findTexture(p, config.file_path || '');
    if (file) return this.vfs.imageUrl(file);
    if (BUILT_IN.has(p.toLowerCase())) return undefined;
    this._warnOnce('tex:' + p, `텍스처를 찾을 수 없음: ${p}.png — 파티클 JSON과 같이 불러와 주세요. (지금은 체크무늬로 표시)`);
    return undefined;
  }

  setSpeed(speed) {
    this.speed = speed;
    this.scene.global_options.tick_rate = Math.round(BASE_TICK_RATE / Math.min(1, speed));
  }

  play(id) {
    this.stop();
    const e = this.effects.get(id);
    if (!e) return false;
    const emitter = new Wintersky.Emitter(this.scene, e.json, { loop_mode: this.loopMode, path: e.path });
    emitter.start();
    this.main = { id, emitter };
    this.acc = 0;
    this.restartTimer = -1;
    return true;
  }

  restart() {
    if (this.main) this.play(this.main.id);
  }

  setLoopMode(mode) {
    this.loopMode = mode;
    if (this.main) this.restart();
  }

  /** Spawn a one-shot emitter at a world position (from a `particle` command). */
  spawnAt(id, x, y, z) {
    const e = this.effects.get(id);
    if (!e) return false;
    if (this.spawned.length > 400) return false;
    const emitter = new Wintersky.Emitter(this.scene, e.json, { loop_mode: 'once', path: e.path });
    emitter.global_space.position.set(x - PLAYER_POS.x, y - PLAYER_POS.y, z - PLAYER_POS.z);
    emitter.start();
    this.spawned.push(emitter);
    return true;
  }

  clearSpawned() {
    for (const em of this.spawned) em.delete();
    this.spawned.length = 0;
  }

  stop() {
    if (this.main) { this.main.emitter.delete(); this.main = null; }
    this.clearSpawned();
  }

  _done(em) {
    return !em.enabled && em.particles.length === 0 && em.child_emitters.length === 0;
  }

  tickOnce() {
    const m = this.main;
    if (m) {
      m.emitter.tick();
      if (this.loop && this.restartTimer < 0 && this._done(m.emitter)) this.restartTimer = 0.45;
    }
    for (let i = this.spawned.length - 1; i >= 0; i--) {
      const em = this.spawned[i];
      em.tick();
      if (this._done(em)) { em.delete(); this.spawned.splice(i, 1); }
    }
  }

  /** dt: real seconds already multiplied by playback speed. */
  update(dt) {
    const rate = this.scene.global_options.tick_rate;
    const step = 1 / rate;
    this.acc += dt;
    let n = 0;
    while (this.acc >= step && n < 40) { this.tickOnce(); this.acc -= step; n++; }
    if (n >= 40) this.acc = 0;
    if (this.restartTimer >= 0) {
      this.restartTimer -= dt;
      if (this.restartTimer < 0) this.restart();
    }
  }

  updateFacing(camera) {
    this.scene.updateFacingRotation(camera);
  }

  get time() { return this.main ? this.main.emitter.view_age || this.main.emitter.age || 0 : 0; }

  get particleCount() {
    let n = 0;
    for (const em of this.scene.emitters) n += em.particles.length;
    return n;
  }

  get active() { return !!this.main || this.spawned.length > 0; }
}
