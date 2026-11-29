// Glue for Java Edition previews: runtime (commands) + particle simulation + renderers,
// stepped at 20 ticks per second with sub-tick interpolation for smooth playback.
import { SpriteAtlas } from './sprites.js';
import { ParticleSystem } from './particles.js';
import { ParticleRenderer } from './renderer.js';
import { WorldView } from './view.js';
import { JavaRuntime } from './runtime.js';

const TICK = 0.05;

export class JavaEngine {
  constructor(viewport, vfs, log, hooks) {
    this.viewport = viewport;
    this.vfs = vfs;
    this.log = log;
    this.atlas = new SpriteAtlas();
    this.particles = new ParticleSystem(log);
    this.renderer = new ParticleRenderer(viewport.scene, this.atlas);
    this.view = new WorldView(viewport.scene);
    this.view.onWarn = (m) => log.info(m);
    this.rt = new JavaRuntime({ log, particles: this.particles, hooks });
    this.hooks = hooks;
    this.acc = 0;
    this.loop = true;
    this.quietTicks = 0;
    this.current = null;
    this.ran = false;
  }

  index() {
    const fns = this.rt.index(this.vfs);
    this._loadResourcePack();
    return fns;
  }

  _loadResourcePack() {
    let n = 0;
    for (const f of this.vfs.entries()) {
      const tex = f.path.match(/(?:^|\/)assets\/[^/]+\/textures\/particle\/(.+)\.png$/i);
      if (tex) {
        const name = tex[1].toLowerCase();
        const img = new Image();
        img.onload = () => this.atlas.addImage(name, img);
        img.src = this.vfs.imageUrl(f);
        n++;
        continue;
      }
      const def = f.path.match(/(?:^|\/)assets\/([^/]+)\/particles\/(.+)\.json$/i);
      if (def) {
        try {
          const json = this.vfs.json(f.path);
          const ns = def[1].toLowerCase(), name = def[2].toLowerCase();
          const key = ns === 'minecraft' ? name : `${ns}:${name}`;
          if (Array.isArray(json.textures)) this.particles.spriteOverrides.set(key, json.textures.map((t) => String(t).replace(/^[a-z0-9_.-]+:/, '').replace(/^particle\//, '')));
        } catch (e) { this.log.warn(`파티클 정의 JSON 오류: ${f.path}`); }
      }
    }
    if (n) this.log.ok(`리소스팩 파티클 텍스처 ${n}개를 적용했습니다.`);
  }

  get functions() { return [...this.rt.functions.values()].filter((f) => !f.hidden); }

  play(entryId) {
    this.current = entryId;
    this.acc = 0;
    this.quietTicks = 0;
    this.view.clear();
    this.rt.startTick = 0;
    this.rt.start(entryId);
    this.ran = true;
  }

  restart() {
    if (this.current) this.play(this.current);
  }

  /** Run command text once in the current world (like typing in chat). */
  runOnce(source) {
    this.ran = true;
    return this.rt.runSource(source);
  }

  stop() {
    this.current = null;
    this.particles.clear();
    this.rt.entry = null;
    this.rt.reset();
    this.view.clear();
    this.ran = false;
  }

  tickOnce() {
    this.particles.tick();
    this.rt.tick();
    if (this.loop && this.current && this.rt.mode === 'once') {
      const busy = this.hooks.extraBusy ? this.hooks.extraBusy() : false;
      if (this.rt.quiet && !busy && this.rt.gameTime > 2) this.quietTicks++;
      else this.quietTicks = 0;
      if (this.quietTicks >= 16) this.restart();
    }
  }

  update(dt) {
    if (!this.ran) return;
    this.acc += dt;
    let n = 0;
    while (this.acc >= TICK && n < 10) { this.tickOnce(); this.acc -= TICK; n++; }
    if (n >= 10) this.acc = 0;
  }

  render(camera, ambient) {
    const pt = Math.min(1, this.acc / TICK);
    this.renderer.setAmbient(ambient);
    this.renderer.update(this.particles.list, pt);
    this.view.update(this.rt, pt, camera);
  }

  get time() { return this.rt.gameTime * TICK; }
  get ticks() { return this.rt.gameTime; }
}
