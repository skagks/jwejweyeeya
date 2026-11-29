// Preview host for the "absolute" boss mod. Activated when the opened files contain the mod's
// source (com/absolute/client/AbsoluteAnimations.java). Textures, sounds and animations are read
// from the user's own files at runtime; the ported renderers/AI live in this folder.
import * as THREE from 'three';
import { PoseStack, BufferSource, McRenderer, TextureBank, Vec3, FULL_BRIGHT } from '../mc.js';
import { ModWorld } from '../world.js';
import { AnimationSet, ANIM_LABELS } from './animations.js';
import { AbsoluteRenderer, AbsoluteModel, previewPose, renderPosedFigure } from './boss_renderer.js';
import { VfxEntity } from './vfx_entity.js';

const TICK = 0.05;
const ANIM_FILE = /(^|\/)com\/absolute\/client\/AbsoluteAnimations\.java$/i;
const POSE_FILE = /(^|\/)com\/absolute\/client\/AbsolutePose\.java$/i;

export class AbsolutePlugin {
  static id = 'absolute';
  static title = '앱솔루트 보스 (모드)';

  static detect(vfs) { return vfs.entries().some((f) => ANIM_FILE.test(f.path)); }

  constructor({ viewport, vfs, particles, log, hud, playerPos }) {
    this.viewport = viewport;
    this.vfs = vfs;
    this.particles = particles;
    this.log = log;
    this.hud = hud;
    this.playerPos = playerPos;
    this.textures = new TextureBank();
    this.textures.resolver = (id) => this._textureUrl(id);
    this.mc = new McRenderer(viewport.scene, this.textures);
    this.buffers = new BufferSource();
    this.simTime = 0;
    this.frameDt = 0;
    this.acc = 0;
    this.loop = true;
    this.current = null;
    this.ready = false;
    this.mods = {};
    this.audio = null;
    this.sounds = {};
    this.soundCache = new Map();
    this.soundOn = true;
    this.shakeAmt = 0;
    this.quiet = 0;
    this.items = [];
    this.world = null;
  }

  // ---------------------------------------------------------------- loading
  _find(re) { return this.vfs.entries().find((f) => re.test(f.path)); }
  _findAsset(path) {
    const want = path.toLowerCase();
    return this.vfs.entries().find((f) => f.path.toLowerCase().endsWith(want));
  }
  _textureUrl(id) {
    const [ns, p] = id.split(':');
    const f = this._findAsset(`assets/${ns}/${p}`);
    return f ? this.vfs.imageUrl(f) : null;
  }

  async load() {
    const animFile = this._find(ANIM_FILE);
    const poseFile = this._find(POSE_FILE);
    this.anims = new AnimationSet(this.vfs.text(animFile.path), poseFile ? this.vfs.text(poseFile.path) : '');
    this.log.ok(`모드 애니메이션 ${this.anims.names().length}개를 AbsoluteAnimations.java에서 읽었습니다.`);
    const sj = this._findAsset('assets/absolute/sounds.json');
    if (sj) { try { this.sounds = this.vfs.json(sj.path); } catch (e) { this.log.warn('sounds.json을 읽지 못했습니다'); } }
    // ported modules — each is optional so one failing port does not take the rest down
    const tryImport = async (name, path) => {
      try { this.mods[name] = await import(path); }
      catch (e) { this.log.warn(`모드 모듈을 불러오지 못했습니다 (${name}): ${e.message}`); }
    };
    await Promise.all([
      tryImport('vfx', './vfx_renderer.js'),
      tryImport('field', './clock_field.js'),
      tryImport('hand', './clock_hand.js'),
      tryImport('blade', './chrono_blade.js'),
      tryImport('parts', './particles.js'),
      tryImport('time', './time_state.js'),
      tryImport('boss', './boss_entity.js'),
      tryImport('defeat', './defeat_fx.js'),
    ]);
    this._buildEnv();
    this._buildItems();
    this.ready = true;
    return this.items;
  }

  _buildEnv() {
    const cam = this.viewport.camera;
    const self = this;
    this.timeState = this.mods.time && this.mods.time.TimeState ? new this.mods.time.TimeState() : null;
    this.env = {
      nanoTime: () => Math.round(self.simTime * 1e9),
      frameDelta: () => self.frameDt,
      camera: {
        getPosition: () => new Vec3(cam.position.x, cam.position.y, cam.position.z),
        getLookVector: () => { const d = new THREE.Vector3(); cam.getWorldDirection(d); return new Vec3(d.x, d.y, d.z); },
        getYRot: () => { const d = new THREE.Vector3(); cam.getWorldDirection(d); return -Math.atan2(d.x, d.z) * 180 / Math.PI; },
        getXRot: () => { const d = new THREE.Vector3(); cam.getWorldDirection(d); return -Math.asin(d.y) * 180 / Math.PI; },
      },
      player: null,
      isFirstPerson: () => self.viewport.cameraMode === 'fp',
      timeState: this.timeState,
      shake: (strength, pos, radius) => self._shake(strength, pos, radius),
      playSound: (id, x, y, z, vol, pitch) => self._playSound(id, x, y, z, vol, pitch),
      addParticle: (type, x, y, z, vx, vy, vz) => self.particles.spawn(type, {}, x, y, z, vx || 0, vy || 0, vz || 0),
      addParticleWithOptions: (type, opts, x, y, z, vx, vy, vz) => self.particles.spawn(type, opts || {}, x, y, z, vx || 0, vy || 0, vz || 0),
    };
    if (this.timeState && this.timeState.attach) this.timeState.attach(this.env);
    this.env.showTitle = (t) => {
      if (!self.hud || !self.hud.title) return;
      self.hud.title('times', [t.fadeIn ?? 10, t.stay ?? 70, t.fadeOut ?? 20]);
      if (t.subtitle) self.hud.title('subtitle', { text: t.subtitle, color: '#e9dcff' });
      self.hud.title('title', { text: t.title || '', color: '#ffffff' });
    };
    this.env.playUiSound = (id, vol, pitch) => { const c = cam.position; self._playSound(id, c.x, c.y, c.z, vol, pitch); };
    const D = this.mods.defeat;
    if (D && D.DefeatFx && D.CanvasGuiGraphics) {
      D.DefeatFx.init(this.env);
      this.gui = new D.CanvasGuiGraphics(D.CanvasGuiGraphics.createOverlay(this.viewport.renderer.domElement), { resolveUrl: (id) => self._textureUrl(id) });
    }
    const blade = this.mods.blade;
    const bladeApi = blade ? (blade.ChronoBlade || blade.default || blade) : null;
    this.bossRenderer = new AbsoluteRenderer(this.env, this.anims, bladeApi ? {
      update: bladeApi.update ? (e) => bladeApi.update(e) : null,
      render: bladeApi.render ? (e, m, ps, buf, a, tint) => bladeApi.render(e, m, ps, buf, a, tint) : null,
      layer: bladeApi.renderLayer ? (...args) => bladeApi.renderLayer(...args) : null,
    } : null);
    this.renderers = [];
    if (this.mods.vfx && this.mods.vfx.VfxRenderer) this.renderers.push([VfxEntity, new this.mods.vfx.VfxRenderer(this.env)]);
    if (this.mods.field && this.mods.field.ClockFieldRenderer) this.renderers.push([this.mods.field.ClockFieldEntity, new this.mods.field.ClockFieldRenderer(this.env)]);
    if (this.mods.hand && this.mods.hand.ClockHandRenderer) this.renderers.push([this.mods.hand.ClockHandEntity, new this.mods.hand.ClockHandRenderer(this.env)]);
    if (this.mods.boss && this.mods.boss.AbsoluteEntity) this.renderers.push([this.mods.boss.AbsoluteEntity, this.bossRenderer]);
    this.figure = new AbsoluteModel();
  }

  _buildItems() {
    const items = [];
    const boss = this.mods.boss;
    if (boss && Array.isArray(boss.ACTIONS)) {
      items.push({ id: 'auto', group: '패턴', label: '자동 전투 (보스 AI)', sub: '게임처럼 보스가 스스로 패턴을 고릅니다' });
      for (const a of boss.ACTIONS) items.push({ id: `act:${a.id}`, group: '패턴', label: a.label, sub: `페이즈 ${a.phase ?? '-'} · ${a.id}` });
    }
    for (const name of this.anims.names()) {
      const a = this.anims.get(name);
      items.push({ id: `anim:${name}`, group: '모션', label: ANIM_LABELS[name] ? `${ANIM_LABELS[name]} (${name})` : name, sub: `${a.length}초 · ${a.mode === 1 ? '반복' : a.mode === 2 ? '유지' : '1회'}` });
    }
    const presets = this.mods.vfx && this.mods.vfx.VFX_PRESETS;
    if (presets) for (const p of presets) items.push({ id: `vfx:${p.kind}`, group: 'VFX 단독', label: p.label, sub: `kind ${p.kind}` });
    if (this.gui) items.push({ id: 'defeat', group: 'VFX 단독', label: '패배 연출 (플레이어 전멸)', sub: 'DefeatFx · 화면 연출' });
    this.items = items;
  }

  // ---------------------------------------------------------------- world
  _newWorld() {
    if (this.timeState && this.timeState.reset) this.timeState.reset();
    this._clearGui();
    this.world = new ModWorld(this.env);
    const ts = this.timeState;
    if (ts && typeof ts.isFrozen === 'function') this.world.frozen = (e) => e !== this.world.player && ts.isFrozen(e);
    this.env.player = this.world.player;
    const p = this.playerPos();
    this.world.player.moveTo(p.x, p.y, p.z, p.yaw, p.pitch);
    this.world.player.yHeadRot = this.world.player.yBodyRot = p.yaw;
    this.particles.clear();
    this.buffers.reset();
    this.simTime = 0;
    this.acc = 0;
    this.quiet = 0;
    this.boss = null;
    this.puppet = null;
  }

  _bossSpot() {
    const p = this.playerPos();
    const y = p.yaw * Math.PI / 180;
    const f = new Vec3(-Math.sin(y), 0, Math.cos(y));
    const pos = new Vec3(p.x + f.x * 6, 0, p.z + f.z * 6);
    const yawToPlayer = p.yaw + 180;
    return { pos, yaw: yawToPlayer };
  }

  _spawnBoss() {
    const B = this.mods.boss;
    if (!B || !B.createBoss) return null;
    const { pos, yaw } = this._bossSpot();
    this.boss = B.createBoss(this.world, pos, yaw);
    return this.boss;
  }

  play(id) {
    const first = !this.current && !this._framed;
    this.current = id;
    this._newWorld();
    if (first && this.viewport.focus) {
      this._framed = true;
      const pl = this.playerPos(), b = this._bossSpot().pos;
      this.viewport.focus({ x: (pl.x + b.x) / 2 + (b.x - pl.x) * 0.15, y: 1.3, z: (pl.z + b.z) / 2 + (b.z - pl.z) * 0.15 }, 8.5);
    }
    if (id === 'auto') {
      const b = this._spawnBoss();
      if (b && b.setAutoMode) b.setAutoMode(true);
    } else if (id.startsWith('act:')) {
      const b = this._spawnBoss();
      const act = this.mods.boss.ACTIONS.find((a) => `act:${a.id}` === id);
      if (b && act) { if (b.setAutoMode) b.setAutoMode(false); act.run(b); }
    } else if (id.startsWith('anim:')) {
      this.puppet = { name: id.slice(5), start: 0, cache: { v: new Float32Array(21), init: false } };
    } else if (id.startsWith('vfx:')) {
      this._spawnVfx(+id.slice(4));
    } else if (id === 'defeat') {
      this._spawnBoss();
      this.mods.defeat.DefeatState.onPayload();
    }
  }

  _spawnVfx(kind) {
    const presets = (this.mods.vfx && this.mods.vfx.VFX_PRESETS) || [];
    const p = presets.find((x) => x.kind === kind) || { kind, yaw: 0, arc: 150, radius: 3.5, life: 40, flag: 0, release: null, y: 0 };
    const { pos } = this._bossSpot();
    const pl = this.playerPos();
    const at = kind === 12 ? new Vec3(pl.x, 0, pl.z) : pos;
    const yawToPlayer = this._bossSpot().yaw;
    const e = new VfxEntity(this.world, new Vec3(at.x, (p.y || 0) + at.y, at.z), kind, p.yawRelative === false ? p.yaw : (p.yaw ?? 0) + (kind === 6 ? 0 : yawToPlayer), p.arc, p.radius, p.life, p.flag);
    if (kind === 6) { e.yawDeg = p.yaw; e.arc = p.arc; e.radius = p.radius; }
    if (kind === 12) e.flag = -1;
    this.world.addFreshEntity(e);
    this.vfxPreset = { e, release: p.release };
    if (this.viewport.focus) {
      const r = Math.max(3, Math.min(60, p.radius || 3));
      this.viewport.focus({ x: at.x, y: (p.y || 0) * 0.6 + Math.min(r, 8) * 0.25, z: at.z }, Math.max(7, r * 1.9));
    }
  }

  restart() { if (this.current) this.play(this.current); }

  stop() {
    this.current = null;
    this.world = null;
    this.boss = null;
    this.puppet = null;
    this.buffers.reset();
    this.mc.clear();
    if (this.timeState && this.timeState.reset) this.timeState.reset();
    this._applyTimeLook(0);
    this._clearGui();
  }

  _clearGui() {
    if (!this.gui) return;
    this.mods.defeat.DefeatState.clear();
    this.gui.dirty = true;
    this.gui.begin();
  }

  get active() { return !!this.current; }
  get time() { return this.simTime; }

  // ---------------------------------------------------------------- ticking
  tickOnce() {
    if (!this.world) return;
    if (this.timeState && this.timeState.tick) this.timeState.tick();
    if (this.gui) this.mods.defeat.DefeatFx.tick();
    this.world.tick();
    this.particles.tick();
    if (this.vfxPreset && this.vfxPreset.release != null && this.vfxPreset.e.tickCount === this.vfxPreset.release) this.vfxPreset.e.release();
    this._checkLoop();
  }

  _checkLoop() {
    if (!this.loop || !this.current || this.current === 'auto') return;
    if (this.current === 'defeat') {
      if (this.mods.defeat.DefeatState.since() > this.mods.defeat.DefeatFx.LENGTH + 600) this.restart();
      return;
    }
    if (this.current.startsWith('anim:')) {
      const a = this.anims.get(this.current.slice(5));
      if (a && a.mode !== 1 && this.simTime > a.length + 0.8) this.restart();
      return;
    }
    let busy;
    if (this.boss) {
      busy = !this.boss.removed && this.boss.isBusy();
      // a few ticks of grace so the last VFX and particles can finish
      if (!busy) busy = this.world.entities.some((e) => e !== this.world.player && e !== this.boss && !e.removed && !(e.isEcho && e.isEcho())) && this.quiet < 40;
    } else {
      busy = this.world.entities.some((e) => e !== this.world.player && !e.removed) || this.particles.count > 0;
    }
    this.quiet = busy ? 0 : this.quiet + 1;
    if (this.quiet > 24 || this.simTime > 90) this.restart();
  }

  update(dt) {
    if (!this.world) return;
    this.frameDt = dt;
    this.simTime += dt;
    this.acc += dt;
    let n = 0;
    while (this.acc >= TICK && n < 8) { this.tickOnce(); this.acc -= TICK; n++; }
    if (n >= 8) this.acc = 0;
    this.shakeAmt *= Math.exp(-dt * 6);
  }

  render(ambient) {
    if (!this.world) return;
    const pt = Math.min(1, this.acc / TICK);
    this.buffers.reset();
    this.mc.setAmbient(ambient);
    for (const e of this.world.entities) {
      if (e.removed || e === this.world.player) continue;
      const r = this.renderers.find(([cls]) => cls && e instanceof cls);
      if (!r) continue;
      const pos = e.getPosition(pt);
      const ps = new PoseStack();
      ps.translate(pos.x, pos.y, pos.z);
      try { r[1].render(e, e.yRot, pt, ps, this.buffers, FULL_BRIGHT); }
      catch (err) { this._renderError(err, e); }
    }
    if (this.puppet) {
      const ps = new PoseStack();
      const secs = this.simTime;
      const pose = previewPose(this.anims, this.puppet.name, secs, this.puppet.cache, true);
      const { pos, yaw } = this._bossSpot();
      renderPosedFigure(this.figure, pose, pos, yaw, ps, this.buffers, { fixedHead: this.puppet.name === 'SUMMON' || this.puppet.name === 'DEATH' });
    }
    this.mc.flush(this.buffers);
    if (this.timeState) this._applyTimeLook(this._timeAmount(pt));
    if (this.gui) { this.gui.begin(); this.mods.defeat.DefeatFx.render(this.gui); }
  }

  _renderError(err, e) {
    const key = (e.constructor && e.constructor.name) + ':' + err.message;
    if (!this._errs) this._errs = new Set();
    if (this._errs.has(key)) return;
    this._errs.add(key);
    this.log.error(`모드 렌더링 오류 (${e.constructor && e.constructor.name}): ${err.message}`);
    console.error(err);
  }

  // ---------------------------------------------------------------- time-stop look
  _timeAmount(pt) {
    const ts = this.timeState;
    for (const m of ['getStopIntensity', 'stopIntensity', 'intensity', 'grayAmount', 'getIntensity']) {
      if (typeof ts[m] === 'function') { const v = ts[m](pt); if (typeof v === 'number') return v; }
    }
    if (typeof ts.timeStopped === 'function') return ts.timeStopped() ? 1 : 0;
    return 0;
  }
  _applyTimeLook(k) {
    const c = this.viewport.renderer.domElement;
    const v = Math.max(0, Math.min(1, k || 0));
    c.style.filter = v > 0.01 ? `grayscale(${(v * 0.92).toFixed(2)}) contrast(${(1 + v * 0.12).toFixed(2)}) sepia(${(v * 0.18).toFixed(2)})` : '';
  }

  // ---------------------------------------------------------------- shake
  _shake(strength, pos, radius) {
    let s = strength || 0;
    if (pos && radius) {
      const c = this.viewport.camera.position;
      const d = Math.hypot(c.x - pos.x, c.y - pos.y, c.z - pos.z);
      s *= Math.max(0, 1 - d / (radius * 1.6));
    }
    this.shakeAmt = Math.min(1.2, this.shakeAmt + s);
    if (this.viewport.addShake) this.viewport.addShake(s);
  }

  // ---------------------------------------------------------------- sounds
  unlockAudio() {
    if (!this.audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.audio = new AC();
    }
    if (this.audio && this.audio.state === 'suspended') this.audio.resume().catch(() => {});
  }

  _playSound(id, x, y, z, vol = 1, pitch = 1) {
    if (!id) return;
    if (this.hud && this.hud.sound) this.hud.sound(id.replace(/^absolute:/, ''));
    if (!this.soundOn || !this.audio || this.audio.state !== 'running') return;
    const [ns, name] = id.includes(':') ? id.split(':') : ['minecraft', id];
    if (ns !== 'absolute') return;
    const ev = this.sounds[name];
    let entry = { name: `absolute:${name}`, volume: 1, pitch: 1 };
    if (ev && Array.isArray(ev.sounds) && ev.sounds.length) {
      const pick = ev.sounds[Math.floor(Math.random() * ev.sounds.length)];
      entry = typeof pick === 'string' ? { name: pick, volume: 1, pitch: 1 } : { volume: 1, pitch: 1, ...pick };
    }
    const [sns, spath] = entry.name.includes(':') ? entry.name.split(':') : ['absolute', entry.name];
    const file = this._findAsset(`assets/${sns}/sounds/${spath}.ogg`);
    if (!file) return;
    const cam = this.viewport.camera.position;
    const dist = Math.hypot(cam.x - x, cam.y - y, cam.z - z);
    const range = 16 * Math.max(1, vol);
    const gainV = Math.min(1, vol) * (entry.volume ?? 1) * Math.max(0, 1 - dist / range);
    if (gainV <= 0.01) return;
    this._buffer(file).then((buf) => {
      if (!buf) return;
      const src = this.audio.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.max(0.5, Math.min(2, pitch * (entry.pitch ?? 1)));
      const g = this.audio.createGain();
      g.gain.value = gainV * 0.8;
      src.connect(g).connect(this.audio.destination);
      src.start();
    });
  }

  _buffer(file) {
    if (this.soundCache.has(file.path)) return this.soundCache.get(file.path);
    const p = this.audio.decodeAudioData(file.bytes.slice().buffer).catch(() => {
      if (!this._oggWarned) { this._oggWarned = true; this.log.info('이 브라우저는 .ogg 효과음을 재생하지 못합니다 (예: iPhone Safari). 소리 없이 표시만 합니다.'); }
      return null;
    });
    this.soundCache.set(file.path, p);
    return p;
  }
}
