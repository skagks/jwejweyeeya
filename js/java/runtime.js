// A small Java Edition command interpreter for previewing datapack VFX without the game.
// It runs .mcfunction files at 20 TPS with execute contexts (as/at/positioned/rotated/facing/
// anchored/align/if/unless/store/summon), local ^ coordinates, scoreboards, schedules, macros,
// tick/load tags, simple entities and data storage. World is a flat ground at y = 0.
import { Reader, CmdError, parseSNBT, toSNBT, deepMerge, parsePath, pathGet, pathSet, pathRemove, parseRange, inRange, parseTextArg } from './parse.js';
import { parseColor } from './particles.js';

const DEG = Math.PI / 180;
const MAX_COMMANDS_PER_TICK = 400000;
const MAX_DEPTH = 1200;

class ReturnSignal { constructor(value, fail = false) { this.value = value; this.fail = fail; } }
// A `function` call in tail position (last line, no store) is returned instead of executed so the
// caller can loop: recursive raycasts thousands of steps deep don't grow the JS call stack.
class TailCall { constructor(id, ctx, macro) { this.id = id; this.ctx = ctx; this.macro = macro; } }
class LimitError extends Error {}

const EYE = {
  player: 1.62, armor_stand: 1.7775, marker: 0, area_effect_cloud: 0, interaction: 0, block_display: 0, item_display: 0, text_display: 0,
  item: 0.2125, arrow: 0.13, spectral_arrow: 0.13, trident: 0.13, snowball: 0.2125, falling_block: 0.833, tnt: 0.15, zombie: 1.74, skeleton: 1.74,
  creeper: 1.445, pig: 0.765, cow: 1.3, villager: 1.62, allay: 0.36, bat: 0.45, slime: 0.325, end_crystal: 1.7,
};
const INVISIBLE_TYPES = new Set(['marker', 'area_effect_cloud', 'interaction']);
const DISPLAY_TYPES = new Set(['block_display', 'item_display', 'text_display']);

const IGNORED = new Set(['effect', 'give', 'clear', 'gamemode', 'gamerule', 'time', 'weather', 'difficulty', 'xp', 'experience', 'enchant', 'attribute',
  'bossbar', 'team', 'forceload', 'spawnpoint', 'setworldspawn', 'advancement', 'recipe', 'loot', 'item', 'damage', 'ride', 'spreadplayers', 'stopsound',
  'tick', 'trigger', 'worldborder', 'defaultgamemode', 'kick', 'op', 'deop', 'msg', 'w', 'tell', 'me', 'teammsg', 'tm', 'locate', 'place', 'fillbiome',
  'clone', 'jfr', 'perf', 'debug', 'transfer', 'dialog', 'waypoint', 'reload', 'seed', 'list', 'help', 'camerashake', 'camera', 'inputpermission', 'music',
  'fog', 'gametest', 'hud', 'replaceitem', 'structure', 'tickingarea', 'event', 'dialogue', 'scriptevent', 'titleraw', 'mobevent', 'ability', 'wsserver']);

function uuidStr() {
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${h()}${h()}-${h()}-${h()}-${h()}-${h()}${h()}${h()}`;
}

export class Entity {
  constructor(type, pos, rot = [0, 0]) {
    this.uuid = uuidStr();
    this.type = type;
    this.pos = [...pos];
    this.prevPos = [...pos];
    this.rot = [...rot];
    this.tags = new Set();
    this.nbt = {};
    this.name = null;
    this.alive = true;
    this.motion = null;
    this.born = 0;
    this.tpTime = -1;
    this.disp = null; // display interpolation state
  }
  get eyeHeight() { return EYE[this.type] ?? 1.62 * 0.85; }
  get key() { return this.type === 'player' ? 'Player' : this.uuid; }
  get displayName() { return this.name || (this.type === 'player' ? 'Player' : this.type); }
}

function wrapDeg(d) { d %= 360; if (d >= 180) d -= 360; if (d < -180) d += 360; return d; }
function isCoordToken(t) { return /^[~^]|^[-+]?(\d|\.\d)/.test(t || ''); }

export class JavaRuntime {
  constructor({ log, particles, hooks = {} }) {
    this.log = log;
    this.particles = particles;
    this.hooks = hooks;
    this.functions = new Map();
    this.tags = new Map();
    this.warned = new Set();
    this.mode = 'once';
    this.interval = 40;
    this.executor = 'player';
    this.playerRot = [0, 0];
    this.entry = null;
    this.reset();
  }

  warnOnce(key, msg, where) { if (this.warned.has(key)) return; this.warned.add(key); this.log.warn(msg, where); }

  // ------------------------------------------------------------ loading
  static functionIdFromPath(path) {
    const m = path.match(/(?:^|\/)data\/([^/]+)\/functions?\/(.+)\.mcfunction$/i);
    if (m) return `${m[1].toLowerCase()}:${m[2]}`;
    const base = path.split('/').pop().replace(/\.mcfunction$/i, '');
    return `custom:${base}`;
  }

  index(vfs) {
    this.functions.clear();
    this.tags.clear();
    for (const f of vfs.entries()) {
      if (/\.mcfunction$/i.test(f.path)) {
        const id = JavaRuntime.functionIdFromPath(f.path);
        this.addFunction(id, vfs.text(f.path), f.path);
      } else if (/(?:^|\/)data\/[^/]+\/tags\/functions?\/.+\.json$/i.test(f.path)) {
        const m = f.path.match(/data\/([^/]+)\/tags\/functions?\/(.+)\.json$/i);
        try {
          const json = vfs.json(f.path);
          const id = `${m[1].toLowerCase()}:${m[2]}`;
          const vals = (json.values || []).map((v) => (typeof v === 'string' ? v : v.id)).filter(Boolean);
          this.tags.set(id, [...(json.replace ? [] : this.tags.get(id) || []), ...vals]);
        } catch (e) { this.log.error(`함수 태그 JSON 오류: ${f.path} — ${e.message}`); }
      }
    }
    return [...this.functions.values()].filter((f) => !f.hidden);
  }

  addFunction(id, source, path = id, hidden = false) {
    const lines = [];
    const raw = String(source || '').replace(/\r\n?/g, '\n').split('\n');
    for (let i = 0; i < raw.length; i++) {
      let text = raw[i].trim();
      const n = i + 1;
      while (text.endsWith('\\') && i + 1 < raw.length) { text = text.slice(0, -1) + raw[++i].trim(); }
      if (!text || text.startsWith('#')) continue;
      if (text.startsWith('/')) text = text.slice(1);
      lines.push({ n, text });
    }
    const fn = { id, path, lines, hidden, kind: 'java', calls: new Set() };
    for (const l of lines) {
      const re = /\bfunction\s+(#?[a-z0-9_.-]+:[a-z0-9_./-]+)/gi;
      let m;
      while ((m = re.exec(l.text))) fn.calls.add(m[1].toLowerCase());
      const re2 = /\bschedule\s+function\s+(#?[a-z0-9_.-]+:[a-z0-9_./-]+)/gi;
      while ((m = re2.exec(l.text))) fn.calls.add(m[1].toLowerCase());
    }
    this.functions.set(id, fn);
    return fn;
  }

  resolveFunction(id) {
    id = id.toLowerCase();
    if (!id.includes(':')) id = 'minecraft:' + id;
    let fn = this.functions.get(id);
    if (fn) return fn;
    // Loose .mcfunction files (no datapack folders): match by path suffix or file name.
    const path = id.split(':')[1];
    for (const f of this.functions.values()) if (f.id.startsWith('custom:') && (f.id === 'custom:' + path || path.endsWith('/' + f.id.slice(7)) || f.id.slice(7) === path.split('/').pop())) return f;
    return null;
  }

  tagFunctions(tagId, seen = new Set()) {
    tagId = tagId.replace(/^#/, '').toLowerCase();
    if (!tagId.includes(':')) tagId = 'minecraft:' + tagId;
    if (seen.has(tagId)) return [];
    seen.add(tagId);
    const out = [];
    for (const v of this.tags.get(tagId) || []) {
      if (v.startsWith('#')) out.push(...this.tagFunctions(v, seen));
      else out.push(v.includes(':') ? v : 'minecraft:' + v);
    }
    return out;
  }

  /** Guess which function is the effect's entry point. */
  rootFunctions() {
    const called = new Set();
    for (const f of this.functions.values()) for (const c of f.calls) called.add(c);
    const auto = new Set([...this.tagFunctions('minecraft:tick'), ...this.tagFunctions('minecraft:load')]);
    return [...this.functions.values()].filter((f) => !f.hidden && !called.has(f.id) && !auto.has(f.id));
  }

  // ------------------------------------------------------------ world state
  reset() {
    this.gameTime = 0;
    this.entities = [];
    this.player = new Entity('player', [0.5, 0, 0.5], this.playerRot || [0, 0]);
    this.player.name = 'Player';
    this.entities.push(this.player);
    this.objectives = new Map();
    this.storage = new Map();
    this.blocks = new Map();
    this.blocksDirty = true;
    this.schedules = [];
    this.cmdCount = 0;
    this.depth = 0;
    this.startTick = 0;
    this.limitHit = false;
  }

  setPlayerRotation(yaw, pitch) {
    this.playerRot = [yaw, pitch];
    if (this.player) this.player.rot = [yaw, pitch];
  }

  serverCtx() { return { ex: null, pos: [0, 0, 0], rot: [0, 0], anchor: 'feet' }; }
  playerCtx() { return { ex: this.player, pos: [...this.player.pos], rot: [...this.player.rot], anchor: 'feet' }; }
  entryCtx() { return this.executor === 'server' ? this.serverCtx() : this.playerCtx(); }

  /** Start (or restart) an effect: fresh world, #load, then the entry function. */
  start(entryId) {
    this.entry = entryId;
    this.reset();
    this.particles.clear();
    for (const id of this.tagFunctions('minecraft:load')) this.callFunction(id, this.serverCtx());
    if (this.entry) this.runEntry();
  }

  runEntry() {
    if (!this.entry) return;
    this.cmdCount = 0;
    this.callFunction(this.entry, this.entryCtx());
  }

  /** Run ad-hoc command text (the editor) once with the entry context. */
  runSource(source, ctx = this.entryCtx()) {
    const fn = this.addFunction('custom:__editor__', source, '명령어 입력', true);
    this.cmdCount = 0;
    return this.callFunction(fn.id, ctx);
  }

  tick() {
    this.gameTime++;
    this.cmdCount = 0;
    this.limitHit = false;
    this.tickEntities();
    try {
      for (const id of this.tagFunctions('minecraft:tick')) this.callFunction(id, this.serverCtx());
      if (this.schedules.length) {
        const due = this.schedules.filter((s) => s.at <= this.gameTime);
        if (due.length) {
          this.schedules = this.schedules.filter((s) => s.at > this.gameTime);
          for (const s of due) {
            if (s.tag) for (const id of this.tagFunctions(s.id)) this.callFunction(id, this.serverCtx());
            else this.callFunction(s.id, this.serverCtx());
          }
        }
      }
      if (this.entry) {
        const age = this.gameTime - this.startTick;
        if (this.mode === 'tick') this.runEntry();
        else if (this.mode === 'repeat' && age > 0 && age % Math.max(1, this.interval) === 0) this.runEntry();
      }
    } catch (e) {
      if (!(e instanceof LimitError)) throw e;
    }
  }

  tickEntities() {
    for (const e of this.entities) {
      e.prevPos[0] = e.pos[0]; e.prevPos[1] = e.pos[1]; e.prevPos[2] = e.pos[2];
      if (e.motion && e !== this.player) {
        const m = e.motion;
        e.pos[0] += m[0]; e.pos[1] += m[1]; e.pos[2] += m[2];
        if (!e.nbt.NoGravity) m[1] -= 0.04;
        m[0] *= 0.98; m[1] *= 0.98; m[2] *= 0.98;
        if (e.pos[1] < 0 && e.prevPos[1] >= 0) { e.pos[1] = 0; m[1] = 0; m[0] *= 0.5; m[2] *= 0.5; }
        if (Math.abs(m[0]) + Math.abs(m[1]) + Math.abs(m[2]) < 1e-4) e.motion = null;
      }
    }
  }

  get quiet() {
    return this.schedules.length === 0 && this.particles.count === 0 && !this.entities.some((e) => DISPLAY_TYPES.has(e.type) && e.alive);
  }

  // ------------------------------------------------------------ execution
  callFunction(id, ctx, macro = null) {
    let fn = this.resolveFunction(id);
    if (!fn) { this.warnOnce('nofn:' + id, `함수를 찾을 수 없음: ${id}`); return null; }
    if (this.depth >= MAX_DEPTH) throw new CmdError(`함수 호출이 너무 깊습니다 (${MAX_DEPTH}단계 초과 — 무한 재귀?)`);
    this.depth++;
    try {
      for (;;) {
        let tail = null;
        const lines = fn.lines;
        for (let li = 0; li < lines.length; li++) {
          const line = lines[li];
          let text = line.text;
          try {
            if (text.startsWith('$')) {
              if (!macro) { this.warnOnce('macro:' + fn.id, `매크로 함수 ${fn.id}에 인자가 전달되지 않았습니다`, { fn: fn.id, line: line.n }); continue; }
              const args = macro;
              text = text.slice(1).replace(/\$\(([A-Za-z0-9_]+)\)/g, (_, k) => {
                const v = args[k];
                if (v === undefined) throw new CmdError(`매크로 인자 '${k}' 없음`);
                return typeof v === 'object' ? toSNBT(v) : String(v);
              });
            }
            const res = this.runCommand(text, ctx, fn, line.n, li === lines.length - 1);
            if (res instanceof TailCall) tail = res;
          } catch (e) {
            if (e instanceof ReturnSignal) return e.fail ? null : e.value;
            if (e instanceof LimitError) throw e;
            if (e instanceof RangeError) throw new CmdError('함수 호출이 너무 깊습니다 (브라우저 스택 한도)');
            if (e instanceof CmdError) { this.log.error(e.message, { fn: fn.id, line: line.n, text }); continue; }
            this.log.error(`내부 오류: ${e.message}`, { fn: fn.id, line: line.n, text });
            console.error(e);
          }
        }
        if (!tail) break;
        const next = this.resolveFunction(tail.id);
        if (!next) { this.warnOnce('nofn:' + tail.id, `함수를 찾을 수 없음: ${tail.id}`); break; }
        fn = next; ctx = tail.ctx; macro = tail.macro;
      }
    } finally {
      this.depth--;
    }
    return null;
  }

  runCommand(text, ctx, fn = null, line = 0, tail = false) {
    if (++this.cmdCount > MAX_COMMANDS_PER_TICK) {
      if (!this.limitHit) this.log.error(`한 틱에 명령이 ${MAX_COMMANDS_PER_TICK.toLocaleString()}개를 넘어 중단했습니다 (무한 루프?)`, { fn: fn && fn.id, line });
      this.limitHit = true;
      throw new LimitError();
    }
    const r = new Reader(text);
    let name = r.word().toLowerCase().replace(/^\//, '').replace(/^minecraft:/, '');
    const h = CMDS[name];
    if (h) return h.call(this, r, ctx, { fn, line, tail });
    if (IGNORED.has(name)) { this.warnOnce('ign:' + name, `'${name}' 명령은 미리보기에 영향이 없어 건너뜁니다.`); return 1; }
    this.warnOnce('unk:' + name, `지원하지 않는 명령: ${name}`, { fn: fn && fn.id, line });
    return 0;
  }

  // ------------------------------------------------------------ coordinates
  anchorPos(ctx) {
    const p = ctx.pos;
    if (ctx.anchor === 'eyes' && ctx.ex) return [p[0], p[1] + ctx.ex.eyeHeight, p[2]];
    return [p[0], p[1], p[2]];
  }

  readVec3(r, ctx, center = true) {
    const t = [r.expect('좌표'), r.expect('좌표'), r.expect('좌표')];
    return this.resolveVec3(t, ctx, center);
  }

  resolveVec3(t, ctx, center = true) {
    const num = (s) => { const v = s === '' ? 0 : parseFloat(s); if (Number.isNaN(v)) throw new CmdError(`잘못된 좌표: ${t.join(' ')}`); return v; };
    if (t[0].startsWith('^')) {
      if (!t.every((x) => x.startsWith('^'))) throw new CmdError('^ 좌표는 세 축 모두 ^여야 합니다');
      const [left, up, fwd] = t.map((x) => num(x.slice(1)));
      return this.local(ctx, left, up, fwd);
    }
    return t.map((s, i) => {
      if (s.startsWith('^')) throw new CmdError('^와 ~/숫자 좌표를 섞을 수 없습니다');
      if (s.startsWith('~')) return ctx.pos[i] + num(s.slice(1));
      const v = num(s);
      return center && i !== 1 && !s.includes('.') ? v + 0.5 : v;
    });
  }

  local(ctx, left, up, fwd) {
    const [yaw, pitch] = ctx.rot;
    const base = this.anchorPos(ctx);
    const f = Math.cos((yaw + 90) * DEG), f1 = Math.sin((yaw + 90) * DEG);
    const f2 = Math.cos(-pitch * DEG), f3 = Math.sin(-pitch * DEG);
    const f4 = Math.cos((-pitch + 90) * DEG), f5 = Math.sin((-pitch + 90) * DEG);
    const F = [f * f2, f3, f1 * f2];
    const U = [f * f4, f5, f1 * f4];
    const L = [-(F[1] * U[2] - F[2] * U[1]), -(F[2] * U[0] - F[0] * U[2]), -(F[0] * U[1] - F[1] * U[0])];
    return [0, 1, 2].map((i) => base[i] + F[i] * fwd + U[i] * up + L[i] * left);
  }

  readBlockPos(r, ctx) {
    return this.readVec3(r, ctx, false).map(Math.floor);
  }

  readRot(r, ctx) {
    const t = [r.expect('회전'), r.expect('회전')];
    return t.map((s, i) => {
      if (s.startsWith('~')) return ctx.rot[i] + (s.length > 1 ? parseFloat(s.slice(1)) : 0);
      const v = parseFloat(s);
      if (Number.isNaN(v)) throw new CmdError(`잘못된 회전값: ${s}`);
      return v;
    });
  }

  facingRot(from, to) {
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
    const h = Math.sqrt(dx * dx + dz * dz);
    return [wrapDeg(Math.atan2(dz, dx) / DEG - 90), wrapDeg(-(Math.atan2(dy, h) / DEG))];
  }

  // ------------------------------------------------------------ selectors
  parseSelector(tok) {
    if (!tok.startsWith('@')) return { literal: tok.replace(/^"|"$/g, '') };
    const kind = tok.slice(0, 2);
    const args = [];
    const b = tok.indexOf('[');
    if (b >= 0) {
      const inner = tok.slice(b + 1, tok.lastIndexOf(']'));
      let depth = 0, q = null, cur = '';
      const parts = [];
      for (const c of inner) {
        if (q) { cur += c; if (c === q) q = null; continue; }
        if (c === '"' || c === "'") { q = c; cur += c; continue; }
        if (c === '{' || c === '[') depth++;
        if (c === '}' || c === ']') depth--;
        if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
        cur += c;
      }
      if (cur.trim()) parts.push(cur);
      for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq < 0) continue;
        const key = p.slice(0, eq).trim();
        let val = p.slice(eq + 1).trim();
        let neg = false;
        if (val.startsWith('!')) { neg = true; val = val.slice(1).trim(); }
        if (/^".*"$|^'.*'$/.test(val)) val = val.slice(1, -1);
        args.push({ key, val, neg });
      }
    }
    return { kind, args };
  }

  select(tok, ctx) {
    const sel = typeof tok === 'string' ? this.parseSelector(tok) : tok;
    if (sel.literal !== undefined) {
      const name = sel.literal;
      if (name === 'Player' || name === this.player.name) return [this.player];
      return this.entities.filter((e) => e.alive && (e.uuid === name || e.name === name));
    }
    let list;
    let sort = 'arbitrary', limit = Infinity;
    switch (sel.kind) {
      case '@s': list = ctx.ex && ctx.ex.alive ? [ctx.ex] : []; break;
      case '@p': list = [this.player]; sort = 'nearest'; limit = 1; break;
      case '@a': list = [this.player]; break;
      case '@r': list = [this.player]; sort = 'random'; limit = 1; break;
      case '@n': list = this.entities.filter((e) => e.alive); sort = 'nearest'; limit = 1; break;
      case '@e': list = this.entities.filter((e) => e.alive); break;
      default: throw new CmdError(`알 수 없는 선택자: ${tok}`);
    }
    const base = [...ctx.pos];
    let vol = null;
    for (const a of sel.args) {
      if (a.key === 'x') base[0] = parseFloat(a.val);
      else if (a.key === 'y') base[1] = parseFloat(a.val);
      else if (a.key === 'z') base[2] = parseFloat(a.val);
      else if (a.key === 'dx' || a.key === 'dy' || a.key === 'dz') { vol = vol || [0, 0, 0]; vol['xyz'.indexOf(a.key[1])] = parseFloat(a.val); }
    }
    const filters = [];
    for (const a of sel.args) {
      const { key, val, neg } = a;
      const N = (f) => (neg ? (e) => !f(e) : f);
      switch (key) {
        case 'type': {
          if (val.startsWith('#')) { this.warnOnce('typetag', `엔티티 타입 태그(${val})는 모든 타입으로 취급합니다`); break; }
          const t = val.replace(/^minecraft:/, '');
          filters.push(N((e) => e.type === t));
          break;
        }
        case 'tag':
          if (val === '') filters.push(neg ? (e) => e.tags.size > 0 : (e) => e.tags.size === 0);
          else filters.push(N((e) => e.tags.has(val)));
          break;
        case 'name': filters.push(N((e) => e.displayName === val || e.name === val)); break;
        case 'distance': {
          const rg = parseRange(val);
          filters.push((e) => inRange(rg, Math.hypot(e.pos[0] - base[0], e.pos[1] - base[1], e.pos[2] - base[2])));
          break;
        }
        case 'limit': limit = parseInt(val, 10); break;
        case 'sort': sort = val; break;
        case 'scores': {
          const inner = val.replace(/^\{|\}$/g, '');
          for (const part of inner.split(',')) {
            if (!part.includes('=')) continue;
            const [obj, rr] = part.split('=').map((s) => s.trim());
            const rg = parseRange(rr);
            filters.push((e) => { const s = this.getScore(obj, e.key); return s !== undefined && inRange(rg, s); });
          }
          break;
        }
        case 'nbt': {
          let pat;
          try { pat = parseSNBT(val); } catch (err) { throw new CmdError(`선택자 nbt 오류: ${err.message}`); }
          filters.push(N((e) => nbtMatches(this.entityView(e), pat)));
          break;
        }
        case 'x_rotation': { const rg = parseRange(val); filters.push((e) => inRange(rg, e.rot[1])); break; }
        case 'y_rotation': { const rg = parseRange(val); filters.push((e) => inRange(rg, wrapDeg(e.rot[0]))); break; }
        case 'gamemode': case 'level': case 'team': case 'advancements': break;
        case 'predicate': this.warnOnce('pred', `선택자 predicate는 항상 참으로 취급합니다`); break;
        default: break;
      }
    }
    if (vol) {
      const lo = base.map((b, i) => Math.min(b, b + vol[i])), hi = base.map((b, i) => Math.max(b, b + vol[i]) + 1);
      filters.push((e) => e.pos.every((p, i) => p >= lo[i] - 0.3 && p <= hi[i] + 0.3));
    }
    if (filters.length) list = list.filter((e) => filters.every((f) => f(e)));
    const d2 = (e) => (e.pos[0] - base[0]) ** 2 + (e.pos[1] - base[1]) ** 2 + (e.pos[2] - base[2]) ** 2;
    if (sort === 'nearest') list = [...list].sort((a, b) => d2(a) - d2(b));
    else if (sort === 'furthest') list = [...list].sort((a, b) => d2(b) - d2(a));
    else if (sort === 'random') list = [...list].sort(() => Math.random() - 0.5);
    if (list.length > limit) list = list.slice(0, limit);
    return list;
  }

  selectOne(tok, ctx) {
    const l = this.select(tok, ctx);
    return l[0] || null;
  }

  // ------------------------------------------------------------ scores
  objective(name, create = true) {
    let o = this.objectives.get(name);
    if (!o && create) { o = new Map(); this.objectives.set(name, o); }
    return o;
  }
  getScore(obj, key) { const o = this.objectives.get(obj); return o ? o.get(key) : undefined; }
  setScore(obj, key, v) { this.objective(obj).set(key, v | 0); }

  holders(tok, ctx, obj) {
    if (tok === '*') { const o = this.objective(obj); return [...o.keys()]; }
    if (tok.startsWith('@')) return this.select(tok, ctx).map((e) => e.key);
    if (tok === this.player.name) return ['Player'];
    return [tok];
  }

  ensureObjective(obj, where) {
    if (!this.objectives.has(obj)) {
      this.warnOnce('obj:' + obj, `스코어보드 목표 '${obj}'가 만들어지지 않았는데 사용되어 자동으로 만들었습니다.`, where);
      this.objective(obj);
    }
  }

  // ------------------------------------------------------------ data
  entityView(e) {
    const v = deepMerge(JSON.parse(JSON.stringify(e.nbt)), {});
    v.Pos = [...e.pos];
    v.Rotation = [...e.rot];
    v.Tags = [...e.tags];
    v.id = 'minecraft:' + e.type;
    v.UUID = e.uuid;
    if (e.name) v.CustomName = e.name;
    if (e.motion) v.Motion = [...e.motion];
    if (e === this.player) { v.Inventory = v.Inventory || []; v.SelectedItem = v.SelectedItem || {}; }
    return v;
  }

  applyEntityNbt(e, nbt, merge = true) {
    const n = { ...nbt };
    if (Array.isArray(n.Pos)) { e.pos = n.Pos.slice(0, 3).map(Number); delete n.Pos; }
    if (Array.isArray(n.Rotation)) { e.rot = [Number(n.Rotation[0]) || 0, Number(n.Rotation[1]) || 0]; delete n.Rotation; }
    if (Array.isArray(n.Tags)) { e.tags = new Set(n.Tags.map(String)); delete n.Tags; }
    if (Array.isArray(n.Motion)) { e.motion = n.Motion.map(Number); delete n.Motion; }
    if (n.CustomName !== undefined) { e.name = parseTextArg(typeof n.CustomName === 'string' ? n.CustomName : JSON.stringify(n.CustomName)).text; delete n.CustomName; }
    delete n.UUID; delete n.id;
    const prevT = e.nbt.transformation;
    if (merge) deepMerge(e.nbt, n); else e.nbt = n;
    if (DISPLAY_TYPES.has(e.type) && ('transformation' in n)) {
      const dur = Number(e.nbt.interpolation_duration) || 0;
      const delay = Number(e.nbt.start_interpolation) || 0;
      e.disp = { from: e.disp ? e.disp.current : prevT, to: e.nbt.transformation, start: this.gameTime + Math.max(0, delay), dur };
    } else if (DISPLAY_TYPES.has(e.type) && 'start_interpolation' in n && e.disp) {
      e.disp.start = this.gameTime + Math.max(0, Number(n.start_interpolation) || 0);
      e.disp.dur = Number(e.nbt.interpolation_duration) || 0;
    }
  }

  dataRoot(r, ctx, mode = 'read') {
    const kind = r.expect('대상 종류');
    if (kind === 'entity') {
      const e = this.selectOne(r.expect('엔티티'), ctx);
      if (!e) throw new CmdError('대상 엔티티가 없습니다');
      return {
        get: () => this.entityView(e),
        set: (obj) => {
          const cur = this.entityView(e);
          const changed = {};
          for (const k of Object.keys(obj)) if (JSON.stringify(obj[k]) !== JSON.stringify(cur[k])) changed[k] = obj[k];
          this.applyEntityNbt(e, changed, true);
        },
        entity: e,
      };
    }
    if (kind === 'storage') {
      const id = r.expect('저장소 ID');
      const key = id.includes(':') ? id : 'minecraft:' + id;
      if (!this.storage.has(key)) this.storage.set(key, {});
      return { get: () => this.storage.get(key), set: (obj) => this.storage.set(key, obj) };
    }
    if (kind === 'block') {
      this.readBlockPos(r, ctx);
      this.warnOnce('blockdata', '블록 NBT(data ... block)는 지원하지 않습니다');
      const tmp = {};
      return { get: () => tmp, set: () => {} };
    }
    void mode;
    throw new CmdError(`알 수 없는 data 대상: ${kind}`);
  }

  // ------------------------------------------------------------ blocks
  blockAt(x, y, z) {
    const k = `${x},${y},${z}`;
    if (this.blocks.has(k)) return this.blocks.get(k);
    if (y < 0) return y === -1 ? 'minecraft:grass_block' : y > -4 ? 'minecraft:dirt' : 'minecraft:stone';
    return 'minecraft:air';
  }
  setBlock(x, y, z, id) {
    const k = `${x},${y},${z}`;
    const base = y < 0 ? 'solid' : 'minecraft:air';
    if (id === 'minecraft:air' || id === 'minecraft:cave_air' || id === 'minecraft:void_air') {
      if (y < 0) this.blocks.set(k, 'minecraft:air'); else this.blocks.delete(k);
    } else this.blocks.set(k, id);
    void base;
    this.blocksDirty = true;
  }
  blockMatches(actual, pred) {
    const a = actual.replace(/\[.*$/, '').replace(/\{.*$/, '');
    let p = pred.replace(/\[.*$/, '').replace(/\{.*$/, '');
    if (!p.includes(':') && !p.startsWith('#')) p = 'minecraft:' + p;
    if (p.startsWith('#')) {
      const t = p.slice(1).replace(/^minecraft:/, '');
      if (t === 'air') return /:(air|cave_air|void_air)$/.test(a);
      if (t === 'replaceable' || t === 'replaceable_by_trees') return /:(air|cave_air|void_air|short_grass|tall_grass|snow)$/.test(a);
      this.warnOnce('btag:' + t, `블록 태그 #${t}는 대략적으로만 판단합니다`);
      return a.includes(t.replace(/s$/, ''));
    }
    return a === p;
  }

  // ------------------------------------------------------------ store
  applyStores(ctx, result, success) {
    if (!ctx.stores) return;
    for (const s of ctx.stores) {
      const v = s.kind === 'success' ? (success ? 1 : 0) : result;
      try { s.apply(v); } catch (e) { if (e instanceof CmdError) this.log.error(e.message); else throw e; }
    }
  }
}

function nbtMatches(actual, pat) {
  if (pat === null || typeof pat !== 'object') {
    if (typeof pat === 'boolean') return actual === pat || actual === (pat ? 1 : 0);
    return actual == pat; // eslint-disable-line eqeqeq
  }
  if (Array.isArray(pat)) {
    if (!Array.isArray(actual)) return false;
    return pat.every((p) => actual.some((a) => nbtMatches(a, p)));
  }
  if (actual === null || typeof actual !== 'object') return false;
  return Object.entries(pat).every(([k, v]) => nbtMatches(actual[k], v));
}

function readFloat(r, def) {
  if (r.eof()) return def;
  const t = r.word();
  const v = parseFloat(t);
  if (Number.isNaN(v)) throw new CmdError(`숫자가 필요합니다: ${t}`);
  return v;
}

function parseTime(t) {
  const m = String(t).match(/^([\d.]+)([tsd]?)$/);
  if (!m) throw new CmdError(`잘못된 시간: ${t}`);
  const n = parseFloat(m[1]);
  return Math.max(1, Math.round(m[2] === 's' ? n * 20 : m[2] === 'd' ? n * 24000 : n));
}

function convertStore(type, v, scale) {
  const x = v * scale;
  if (type === 'byte' || type === 'short' || type === 'int' || type === 'long') return Math.trunc(x);
  return x;
}

// ---------------------------------------------------------------- commands
const CMDS = {
  particle(r, ctx) {
    const tok = r.expect('파티클 이름');
    const brace = tok.indexOf('{');
    const rawName = brace >= 0 ? tok.slice(0, brace) : tok;
    const name = rawName.toLowerCase().replace(/^minecraft:/, '');
    // Bedrock effect identifiers loaded from .particle.json → spawn a Bedrock emitter.
    if (this.hooks.isBedrockEffect && this.hooks.isBedrockEffect(rawName)) {
      const pos = r.eof() ? [...ctx.pos] : this.readVec3(r, ctx);
      return this.hooks.spawnBedrock(rawName, pos) ? 1 : 0;
    }
    let opts = {};
    if (brace >= 0) {
      let nbt;
      try { nbt = parseSNBT(tok.slice(brace)); } catch (e) { throw new CmdError(`파티클 옵션 오류: ${e.message}`); }
      opts = particleOptions(name, nbt, this, ctx);
    } else {
      switch (name) {
        case 'dust': opts = { color: [readFloat(r, 1), readFloat(r, 0), readFloat(r, 0)], scale: readFloat(r, 1) }; break;
        case 'dust_color_transition': {
          const from = [readFloat(r, 1), readFloat(r, 0), readFloat(r, 0)], scale = readFloat(r, 1);
          opts = { from, scale, to: [readFloat(r, 0), readFloat(r, 0), readFloat(r, 1)] };
          break;
        }
        case 'block': case 'block_marker': case 'falling_dust': case 'dust_pillar': case 'block_crumble': opts = { block: r.expect('블록') }; break;
        case 'item': opts = { item: r.expect('아이템') }; break;
        case 'sculk_charge': opts = { roll: readFloat(r, 0) }; break;
        case 'shriek': opts = { delay: readFloat(r, 0) }; break;
        case 'vibration': {
          if (isCoordToken(r.peek())) { const d = this.readVec3(r, ctx); opts = { destination: d, ticks: readFloat(r, 20) }; }
          break;
        }
        default: break;
      }
    }
    const pos = r.eof() ? [...ctx.pos] : this.readVec3(r, ctx);
    const dx = readFloat(r, 0), dy = readFloat(r, 0), dz = readFloat(r, 0);
    const speed = readFloat(r, 0);
    const count = Math.max(0, Math.floor(readFloat(r, 1)));
    if ((name === 'entity_effect' || name === 'ambient_entity_effect') && !opts.color && count === 0) opts.legacyColor = [dx * speed, dy * speed, dz * speed];
    return this.particles.emit(name, opts, pos[0], pos[1], pos[2], dx, dy, dz, speed, count);
  },

  function(r, ctx, where) {
    let id = r.expect('함수 ID');
    let macro = null;
    if (!r.eof()) {
      const nxt = r.word();
      if (nxt.startsWith('{')) macro = parseSNBT(nxt);
      else if (nxt === 'with') {
        const root = this.dataRoot(r, ctx);
        const path = r.eof() ? null : r.word();
        const v = path ? pathGet(root.get(), parsePath(path)) : root.get();
        if (!v || typeof v !== 'object') throw new CmdError('매크로 인자(with)가 컴파운드가 아닙니다');
        macro = v;
      }
    }
    if (where && where.tail) return new TailCall(id, ctx, macro);
    if (id.startsWith('#')) {
      let last = null;
      for (const f of this.tagFunctions(id)) last = this.callFunction(f, ctx, macro);
      return last ?? 0;
    }
    const v = this.callFunction(id, ctx, macro);
    return v ?? 0;
  },

  return(r, ctx) {
    const t = r.expect('값');
    if (t === 'fail') throw new ReturnSignal(0, true);
    if (t === 'run') {
      const rest = r.rest();
      const v = this.runCommand(rest, ctx);
      throw new ReturnSignal(v ?? 0);
    }
    throw new ReturnSignal(parseInt(t, 10) | 0);
  },

  execute(r, ctx, where) {
    let ctxs = [{ ...ctx, pos: [...ctx.pos], rot: [...ctx.rot], stores: ctx.stores ? [...ctx.stores] : [] }];
    // Bedrock legacy syntax: execute <target> <x y z> [detect ...] <command>
    const legacy = (() => { if (!r.peek().startsWith('@')) return false; const at = r.i; r.word(); const c = isCoordToken(r.peek()); r.i = at; return c; })();
    if (legacy) {
      const sel = r.word();
      const t = [r.expect('좌표'), r.expect('좌표'), r.expect('좌표')];
      if (r.peek() === 'detect') { r.word(); this.readVec3(r, ctx); r.word(); r.word(); }
      const rest = r.rest();
      let total = 0;
      for (const c of ctxs) for (const e of this.select(sel, c)) {
        const nc = { ...c, ex: e, pos: [...e.pos], rot: [...e.rot] };
        nc.pos = this.resolveVec3(t, nc);
        total += this.runCommand(rest, nc, where.fn, where.line) || 0;
      }
      return total;
    }
    while (!r.eof()) {
      const sub = r.word();
      switch (sub) {
        case 'as': { const s = r.expect('대상'); ctxs = ctxs.flatMap((c) => this.select(s, c).map((e) => ({ ...c, ex: e }))); break; }
        case 'at': { const s = r.expect('대상'); ctxs = ctxs.flatMap((c) => this.select(s, c).map((e) => ({ ...c, pos: [...e.pos], rot: [...e.rot] }))); break; }
        case 'positioned': {
          if (r.peek() === 'as') { r.word(); const s = r.expect('대상'); ctxs = ctxs.flatMap((c) => this.select(s, c).map((e) => ({ ...c, pos: [...e.pos], anchor: 'feet' }))); }
          else if (r.peek() === 'over') { r.word(); r.word(); ctxs = ctxs.map((c) => ({ ...c, pos: [c.pos[0], this.surfaceY(c.pos), c.pos[2]] })); }
          else { const t = [r.expect('좌표'), r.expect('좌표'), r.expect('좌표')]; ctxs = ctxs.map((c) => ({ ...c, pos: this.resolveVec3(t, c), anchor: 'feet' })); }
          break;
        }
        case 'rotated': {
          if (r.peek() === 'as') { r.word(); const s = r.expect('대상'); ctxs = ctxs.flatMap((c) => this.select(s, c).map((e) => ({ ...c, rot: [...e.rot] }))); }
          else { const a = r.expect('회전'), b = r.expect('회전'); ctxs = ctxs.map((c) => ({ ...c, rot: this.readRot(new Reader(`${a} ${b}`), c) })); }
          break;
        }
        case 'facing': {
          if (r.peek() === 'entity') {
            r.word();
            const s = r.expect('대상'); const anchor = r.expect('eyes/feet');
            ctxs = ctxs.flatMap((c) => this.select(s, c).map((e) => {
              const to = anchor === 'eyes' ? [e.pos[0], e.pos[1] + e.eyeHeight, e.pos[2]] : [...e.pos];
              return { ...c, rot: this.facingRot(this.anchorPos(c), to) };
            }));
          } else {
            const t = [r.expect('좌표'), r.expect('좌표'), r.expect('좌표')];
            ctxs = ctxs.map((c) => ({ ...c, rot: this.facingRot(this.anchorPos(c), this.resolveVec3(t, c)) }));
          }
          break;
        }
        case 'anchored': { const a = r.expect('eyes/feet'); ctxs = ctxs.map((c) => ({ ...c, anchor: a })); break; }
        case 'align': {
          const axes = r.expect('축');
          ctxs = ctxs.map((c) => ({ ...c, pos: c.pos.map((v, i) => (axes.includes('xyz'[i]) ? Math.floor(v) : v)) }));
          break;
        }
        case 'in': r.word(); break;
        case 'on': { r.word(); ctxs = []; this.warnOnce('exon', 'execute on (탑승/주인 등 관계)는 지원하지 않아 실행되지 않습니다', where); break; }
        case 'summon': {
          const type = r.expect('엔티티 종류').replace(/^minecraft:/, '');
          ctxs = ctxs.map((c) => { const e = this.spawnEntity(type, c.pos, [0, 0], {}); return { ...c, ex: e }; });
          break;
        }
        case 'if': case 'unless': {
          const neg = sub === 'unless';
          const cond = this.readCondition(r);
          const last = r.eof();
          if (last) {
            let count = 0;
            for (const c of ctxs) {
              const n = cond(c);
              const ok = neg ? n === 0 : n > 0;
              const res = ok ? (neg ? 1 : n) : 0;
              this.applyStores(c, res, ok);
              if (ok) count += res;
            }
            return count;
          }
          ctxs = ctxs.filter((c) => { const n = cond(c); return neg ? n === 0 : n > 0; });
          break;
        }
        case 'store': {
          const kind = r.expect('result/success');
          const target = r.expect('저장 대상');
          let maker;
          if (target === 'score') {
            const h = r.expect('대상'), obj = r.expect('목표');
            maker = (c) => (v) => { this.ensureObjective(obj, where); for (const k of this.holders(h, c, obj)) this.setScore(obj, k, v); };
          } else if (target === 'entity' || target === 'storage') {
            const who = r.expect('대상'), path = parsePath(r.expect('경로')), type = r.expect('타입'), scale = parseFloat(r.expect('배율'));
            maker = (c) => (v) => {
              const val = convertStore(type, v, scale);
              if (target === 'storage') {
                const key = who.includes(':') ? who : 'minecraft:' + who;
                if (!this.storage.has(key)) this.storage.set(key, {});
                pathSet(this.storage.get(key), path, val);
              } else {
                const e = this.selectOne(who, c);
                if (!e) return;
                const view = this.entityView(e);
                pathSet(view, path, val);
                const top = path[0];
                this.applyEntityNbt(e, { [top]: view[top] });
              }
            };
          } else if (target === 'block') {
            r.word(); r.word(); r.word(); r.word(); r.word(); r.word();
            maker = () => () => {};
          } else if (target === 'bossbar') {
            r.word(); r.word();
            maker = () => () => {};
          } else throw new CmdError(`알 수 없는 store 대상: ${target}`);
          ctxs = ctxs.map((c) => ({ ...c, stores: [...(c.stores || []), { kind, apply: maker(c) }] }));
          break;
        }
        case 'run': {
          const rest = r.rest();
          if (where.tail && ctxs.length === 1 && !ctxs[0].stores.length) return this.runCommand(rest, ctxs[0], where.fn, where.line, true);
          let total = 0;
          for (const c of ctxs) {
            const res = this.runCommand(rest, c, where.fn, where.line);
            const v = typeof res === 'number' ? res : 0;
            this.applyStores(c, v, v !== 0);
            total += ctxs.length === 1 ? v : (v ? 1 : 0);
          }
          return total;
        }
        default: throw new CmdError(`알 수 없는 execute 하위 명령: ${sub}`);
      }
      if (!ctxs.length) return 0;
    }
    return ctxs.length;
  },

  scoreboard(r, ctx, where) {
    const a = r.expect('objectives/players');
    const b = r.expect('하위 명령');
    if (a === 'objectives') {
      if (b === 'add') { const name = r.expect('이름'); this.objective(name); return 1; }
      if (b === 'remove') { this.objectives.delete(r.expect('이름')); return 1; }
      return 1;
    }
    if (a !== 'players') throw new CmdError(`scoreboard ${a}?`);
    switch (b) {
      case 'set': case 'add': case 'remove': {
        const h = r.expect('대상'), obj = r.expect('목표'), v = parseInt(r.expect('값'), 10);
        if (Number.isNaN(v)) throw new CmdError('점수는 정수여야 합니다');
        this.ensureObjective(obj, where);
        let last = 0;
        for (const k of this.holders(h, ctx, obj)) {
          const cur = this.getScore(obj, k) ?? 0;
          last = b === 'set' ? v : b === 'add' ? cur + v : cur - v;
          this.setScore(obj, k, last);
        }
        return last;
      }
      case 'get': {
        const h = r.expect('대상'), obj = r.expect('목표');
        const ks = this.holders(h, ctx, obj);
        const v = ks.length ? this.getScore(obj, ks[0]) : undefined;
        if (v === undefined) throw new CmdError(`${h}의 ${obj} 점수가 없습니다`);
        return v;
      }
      case 'reset': {
        const h = r.expect('대상');
        const obj = r.eof() ? null : r.word();
        for (const [name, o] of this.objectives) {
          if (obj && name !== obj) continue;
          if (h === '*') o.clear(); else for (const k of this.holders(h, ctx, name)) o.delete(k);
        }
        return 1;
      }
      case 'operation': {
        const th = r.expect('대상'), tobj = r.expect('목표'), op = r.expect('연산'), sh = r.expect('대상'), sobj = r.expect('목표');
        this.ensureObjective(tobj, where); this.ensureObjective(sobj, where);
        const targets = this.holders(th, ctx, tobj), sources = this.holders(sh, ctx, sobj);
        let last = 0;
        for (const t of targets) {
          for (const s of sources) {
            let a2 = this.getScore(tobj, t) ?? 0;
            const b2 = this.getScore(sobj, s) ?? 0;
            switch (op) {
              case '=': a2 = b2; break;
              case '+=': a2 += b2; break;
              case '-=': a2 -= b2; break;
              case '*=': a2 = Math.imul(a2, b2); break;
              case '/=': if (b2 !== 0) a2 = Math.floor(a2 / b2); break;
              case '%=': if (b2 !== 0) a2 = ((a2 % b2) + b2) % b2; break;
              case '<': a2 = Math.min(a2, b2); break;
              case '>': a2 = Math.max(a2, b2); break;
              case '><': { this.setScore(sobj, s, a2); a2 = b2; break; }
              default: throw new CmdError(`알 수 없는 연산: ${op}`);
            }
            this.setScore(tobj, t, a2);
            last = a2 | 0;
          }
        }
        return last;
      }
      case 'list': case 'enable': case 'display': return 1;
      default: throw new CmdError(`scoreboard players ${b}?`);
    }
  },

  schedule(r) {
    const a = r.expect('function/clear');
    if (a === 'clear') { const id = r.expect('함수'); const before = this.schedules.length; this.schedules = this.schedules.filter((s) => s.raw !== id); return before - this.schedules.length; }
    const id = r.expect('함수');
    const delay = parseTime(r.expect('시간'));
    const mode = r.eof() ? 'replace' : r.word();
    if (mode === 'replace') this.schedules = this.schedules.filter((s) => s.raw !== id);
    this.schedules.push({ raw: id, id: id.replace(/^#/, ''), tag: id.startsWith('#'), at: this.gameTime + delay });
    return this.gameTime + delay;
  },

  summon(r, ctx) {
    const type = r.expect('엔티티 종류').toLowerCase().replace(/^minecraft:/, '');
    let pos = [...ctx.pos];
    let nbt = {};
    if (!r.eof() && isCoordToken(r.peek())) pos = this.readVec3(r, ctx);
    if (!r.eof()) {
      const t = r.word();
      if (t.startsWith('{')) nbt = parseSNBT(t);
    }
    this.spawnEntity(type, pos, [0, 0], nbt);
    return 1;
  },

  kill(r, ctx) {
    const list = r.eof() ? (ctx.ex ? [ctx.ex] : []) : this.select(r.word(), ctx);
    let n = 0;
    for (const e of list) {
      if (e === this.player) { this.warnOnce('killp', '플레이어 kill은 무시합니다'); continue; }
      e.alive = false; n++;
    }
    if (n) this.entities = this.entities.filter((e) => e.alive);
    return n;
  },

  tp(r, ctx) { return CMDS.teleport.call(this, r, ctx); },
  teleport(r, ctx) {
    const t1 = r.expect('대상/좌표');
    let targets, dest = null, destEntity = null;
    if (isCoordToken(t1)) {
      targets = ctx.ex ? [ctx.ex] : [];
      dest = this.resolveVec3([t1, r.expect('좌표'), r.expect('좌표')], ctx);
    } else if (r.eof()) {
      targets = ctx.ex ? [ctx.ex] : [];
      destEntity = this.selectOne(t1, ctx);
    } else {
      targets = this.select(t1, ctx);
      if (isCoordToken(r.peek())) dest = this.readVec3(r, ctx);
      else destEntity = this.selectOne(r.word(), ctx);
    }
    if (destEntity) {
      for (const e of targets) this.moveEntity(e, [...destEntity.pos], [...destEntity.rot]);
      return targets.length;
    }
    if (!dest) return 0;
    let rotFor = null;
    if (!r.eof()) {
      if (r.peek() === 'facing') {
        r.word();
        if (r.peek() === 'entity') {
          r.word();
          const fe = this.selectOne(r.expect('대상'), ctx);
          const anchor = r.eof() ? 'feet' : r.word();
          if (fe) { const to = anchor === 'eyes' ? [fe.pos[0], fe.pos[1] + fe.eyeHeight, fe.pos[2]] : fe.pos; rotFor = (e) => this.facingRot([dest[0], dest[1] + e.eyeHeight, dest[2]], to); }
        } else {
          const to = this.readVec3(r, ctx);
          rotFor = (e) => this.facingRot([dest[0], dest[1] + e.eyeHeight, dest[2]], to);
        }
      } else {
        const rot = this.readRot(r, ctx);
        rotFor = () => [...rot];
      }
    }
    for (const e of targets) this.moveEntity(e, [...dest], rotFor ? rotFor(e) : null);
    return targets.length;
  },

  rotate(r, ctx) {
    const targets = this.select(r.expect('대상'), ctx);
    if (r.peek() === 'facing') {
      r.word();
      let to;
      if (r.peek() === 'entity') { r.word(); const fe = this.selectOne(r.expect('대상'), ctx); if (!fe) return 0; const anchor = r.eof() ? 'feet' : r.word(); to = anchor === 'eyes' ? [fe.pos[0], fe.pos[1] + fe.eyeHeight, fe.pos[2]] : fe.pos; }
      else to = this.readVec3(r, ctx);
      for (const e of targets) e.rot = this.facingRot([e.pos[0], e.pos[1] + e.eyeHeight, e.pos[2]], to);
      return targets.length;
    }
    const rot = this.readRot(r, ctx);
    for (const e of targets) e.rot = [...rot];
    return targets.length;
  },

  tag(r, ctx) {
    const list = this.select(r.expect('대상'), ctx);
    const op = r.expect('add/remove/list');
    if (op === 'list') return list.reduce((n, e) => n + e.tags.size, 0);
    const name = r.expect('태그');
    let n = 0;
    for (const e of list) {
      if (op === 'add' && !e.tags.has(name)) { e.tags.add(name); n++; }
      else if (op === 'remove' && e.tags.delete(name)) n++;
    }
    return n;
  },

  data(r, ctx) {
    const op = r.expect('get/merge/modify/remove');
    if (op === 'get') {
      const root = this.dataRoot(r, ctx);
      const path = r.eof() ? null : r.word();
      const scale = r.eof() ? null : parseFloat(r.word());
      const v = path ? pathGet(root.get(), parsePath(path)) : root.get();
      if (v === undefined) throw new CmdError(`데이터 경로를 찾을 수 없음: ${path}`);
      if (typeof v === 'number') return Math.floor(v * (scale ?? 1));
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (Array.isArray(v)) return v.length;
      if (typeof v === 'string') return v.length;
      return Object.keys(v).length;
    }
    if (op === 'merge') {
      const root = this.dataRoot(r, ctx);
      const nbt = parseSNBT(r.expect('NBT'));
      if (root.entity) { this.applyEntityNbt(root.entity, nbt, true); return 1; }
      root.set(deepMerge(root.get(), nbt));
      return 1;
    }
    if (op === 'remove') {
      const root = this.dataRoot(r, ctx);
      const path = parsePath(r.expect('경로'));
      const obj = root.get();
      const ok = pathRemove(obj, path);
      if (root.entity) { root.entity.nbt = obj; delete root.entity.nbt.Pos; delete root.entity.nbt.Rotation; delete root.entity.nbt.Tags; delete root.entity.nbt.id; delete root.entity.nbt.UUID; }
      else root.set(obj);
      return ok ? 1 : 0;
    }
    if (op === 'modify') {
      const root = this.dataRoot(r, ctx);
      const path = parsePath(r.expect('경로'));
      let action = r.expect('set/merge/append/prepend/insert');
      let index = null;
      if (action === 'insert') index = parseInt(r.expect('위치'), 10);
      const src = r.expect('value/from/string');
      let value;
      if (src === 'value') value = parseSNBT(r.rest());
      else if (src === 'from' || src === 'string') {
        const sroot = this.dataRoot(r, ctx);
        const spath = r.eof() ? null : r.word();
        value = spath ? pathGet(sroot.get(), parsePath(spath)) : sroot.get();
        if (value === undefined) throw new CmdError(`원본 데이터 경로가 없습니다: ${spath}`);
        if (src === 'string') {
          value = String(typeof value === 'object' ? toSNBT(value) : value);
          const a = r.eof() ? 0 : parseInt(r.word(), 10), b = r.eof() ? undefined : parseInt(r.word(), 10);
          value = value.slice(a, b);
        }
        value = JSON.parse(JSON.stringify(value));
      } else throw new CmdError(`data modify ${src}?`);
      const obj = root.get();
      const cur = pathGet(obj, path);
      if (action === 'set') pathSet(obj, path, value);
      else if (action === 'merge') pathSet(obj, path, deepMerge(cur && typeof cur === 'object' ? cur : {}, value));
      else {
        const arr = Array.isArray(cur) ? cur : [];
        const items = Array.isArray(value) && src === 'value' && action !== 'insert' ? [value] : [value];
        if (action === 'append') arr.push(...items);
        else if (action === 'prepend') arr.unshift(...items);
        else arr.splice(index < 0 ? arr.length + index + 1 : index, 0, ...items);
        pathSet(obj, path, arr);
      }
      root.set(obj);
      return 1;
    }
    throw new CmdError(`data ${op}?`);
  },

  random(r) {
    const op = r.expect('value/roll/reset');
    if (op === 'reset') return 1;
    const rg = parseRange(r.expect('범위'));
    if (!Number.isFinite(rg.min) || !Number.isFinite(rg.max)) throw new CmdError('random 범위는 양끝이 필요합니다');
    const v = Math.floor(rg.min + Math.random() * (rg.max - rg.min + 1));
    if (op === 'roll' && this.hooks.chat) this.hooks.chat(`Player 님이 ${v}을(를) 굴렸습니다 (${rg.min}~${rg.max})`);
    return v;
  },

  setblock(r, ctx) {
    const p = this.readBlockPos(r, ctx);
    const id = normBlock(r.expect('블록'));
    const mode = r.eof() ? 'replace' : r.word();
    if (mode === 'keep' && !this.blockMatches(this.blockAt(...p), '#air')) return 0;
    this.setBlock(p[0], p[1], p[2], id);
    return 1;
  },

  fill(r, ctx) {
    const a = this.readBlockPos(r, ctx), b = this.readBlockPos(r, ctx);
    const id = normBlock(r.expect('블록'));
    const mode = r.eof() ? 'replace' : r.word();
    const filter = mode === 'replace' && !r.eof() ? r.word() : null;
    const lo = a.map((v, i) => Math.min(v, b[i])), hi = a.map((v, i) => Math.max(v, b[i]));
    const vol = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
    if (vol > 32768) throw new CmdError(`fill 범위가 너무 큽니다 (${vol}칸)`);
    let n = 0;
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const edge = x === lo[0] || x === hi[0] || y === lo[1] || y === hi[1] || z === lo[2] || z === hi[2];
      const cur = this.blockAt(x, y, z);
      if (filter && !this.blockMatches(cur, filter)) continue;
      if (mode === 'keep' && !this.blockMatches(cur, '#air')) continue;
      if (mode === 'outline' && !edge) continue;
      if (mode === 'hollow' && !edge) { this.setBlock(x, y, z, 'minecraft:air'); continue; }
      this.setBlock(x, y, z, id); n++;
    }
    return n;
  },

  title(r, ctx) {
    const targets = this.select(r.expect('대상'), ctx);
    const op = r.expect('하위 명령');
    if (!targets.includes(this.player) || !this.hooks.title) return targets.length;
    if (op === 'times') { this.hooks.title('times', [readFloat(r, 10), readFloat(r, 70), readFloat(r, 20)]); return 1; }
    if (op === 'clear' || op === 'reset') { this.hooks.title(op); return 1; }
    this.hooks.title(op, parseTextArg(r.rest()));
    return 1;
  },

  tellraw(r, ctx) {
    const targets = this.select(r.expect('대상'), ctx);
    if (targets.includes(this.player) && this.hooks.chat) { const t = parseTextArg(r.rest()); this.hooks.chat(t.text, t.color); }
    return targets.length;
  },

  say(r, ctx) {
    if (this.hooks.chat) this.hooks.chat(`[${ctx.ex ? ctx.ex.displayName : 'Server'}] ${r.rest()}`);
    return 1;
  },

  playsound(r) {
    const sound = r.expect('사운드');
    if (this.hooks.sound) this.hooks.sound(sound.replace(/^minecraft:/, ''));
    return 1;
  },
};

const EXEC_SUB = new Set(['as', 'at', 'positioned', 'rotated', 'facing', 'anchored', 'align', 'in', 'on', 'summon', 'if', 'unless', 'store', 'run']);

function normBlock(id) {
  id = id.replace(/\{.*$/, '');
  const base = id.replace(/\[.*$/, '');
  return base.includes(':') ? id : 'minecraft:' + id;
}

function particleOptions(name, nbt, rt, ctx) {
  const o = {};
  switch (name) {
    case 'dust': o.color = parseColor(nbt.color ?? [1, 0, 0]).slice(0, 3); o.scale = nbt.scale ?? 1; break;
    case 'dust_color_transition':
      o.from = parseColor(nbt.from_color ?? nbt.fromColor ?? [1, 0, 0]).slice(0, 3);
      o.to = parseColor(nbt.to_color ?? nbt.toColor ?? [0, 0, 1]).slice(0, 3);
      o.scale = nbt.scale ?? 1;
      break;
    case 'block': case 'block_marker': case 'falling_dust': case 'dust_pillar': case 'block_crumble': {
      const bs = nbt.block_state;
      o.block = typeof bs === 'string' ? bs : bs && bs.Name ? bs.Name : 'minecraft:stone';
      break;
    }
    case 'item': { const it = nbt.item; o.item = typeof it === 'string' ? it : it && it.id ? it.id : 'minecraft:stone'; break; }
    case 'entity_effect': case 'tinted_leaves': case 'flash': case 'effect': case 'instant_effect':
      if (nbt.color !== undefined) o.color = parseColor(nbt.color, name === 'entity_effect');
      break;
    case 'sculk_charge': o.roll = nbt.roll ?? 0; break;
    case 'shriek': o.delay = nbt.delay ?? 0; break;
    case 'vibration': {
      const d = nbt.destination || {};
      if (Array.isArray(d.pos)) o.destination = [d.pos[0] + 0.5, d.pos[1] + 0.5, d.pos[2] + 0.5];
      else if (d.type === 'entity' || d.uuid) { const e = rt.player; o.destination = [e.pos[0], e.pos[1] + 1, e.pos[2]]; }
      o.ticks = nbt.arrival_in_ticks ?? 20;
      break;
    }
    case 'trail':
      o.target = Array.isArray(nbt.target) ? nbt.target.map(Number) : [...ctx.pos];
      if (nbt.color !== undefined) o.color = parseColor(nbt.color).slice(0, 3);
      o.duration = nbt.duration ?? 20;
      break;
    default: break;
  }
  return o;
}

// Entity helpers on the prototype (kept here so commands stay readable).
Object.assign(JavaRuntime.prototype, {
  spawnEntity(type, pos, rot, nbt) {
    if (this.entities.length > 5000) throw new CmdError('엔티티가 5000개를 넘었습니다 (kill을 빠뜨렸나요?)');
    const e = new Entity(type, pos, rot);
    e.born = this.gameTime;
    this.entities.push(e);
    if (nbt && Object.keys(nbt).length) this.applyEntityNbt(e, nbt, false);
    if (DISPLAY_TYPES.has(type)) {
      if (!e.disp) e.disp = { from: e.nbt.transformation, to: e.nbt.transformation, start: this.gameTime, dur: 0 };
    }
    return e;
  },
  moveEntity(e, pos, rot) {
    e.pos = pos;
    if (rot) e.rot = rot;
    e.tpTime = this.gameTime;
    if (e === this.player) this.hooks.playerMoved && this.hooks.playerMoved(e);
  },
  surfaceY(pos) {
    const x = Math.floor(pos[0]), z = Math.floor(pos[2]);
    let top = 0;
    for (const k of this.blocks.keys()) {
      const [bx, by, bz] = k.split(',').map(Number);
      if (bx === x && bz === z && this.blocks.get(k) !== 'minecraft:air' && by + 1 > top) top = by + 1;
    }
    return top;
  },
  readCondition(r) {
    const type = r.expect('조건 종류');
    switch (type) {
      case 'score': {
        const h = r.expect('대상'), obj = r.expect('목표'), op = r.expect('연산');
        if (op === 'matches') {
          const rg = parseRange(r.expect('범위'));
          return (c) => { const ks = this.holders(h, c, obj); const v = ks.length ? this.getScore(obj, ks[0]) : undefined; return v !== undefined && inRange(rg, v) ? 1 : 0; };
        }
        const sh = r.expect('대상'), sobj = r.expect('목표');
        return (c) => {
          const a = this.holders(h, c, obj), b = this.holders(sh, c, sobj);
          const va = a.length ? this.getScore(obj, a[0]) : undefined, vb = b.length ? this.getScore(sobj, b[0]) : undefined;
          if (va === undefined || vb === undefined) return 0;
          switch (op) { case '<': return va < vb ? 1 : 0; case '<=': return va <= vb ? 1 : 0; case '=': return va === vb ? 1 : 0; case '>': return va > vb ? 1 : 0; case '>=': return va >= vb ? 1 : 0; default: throw new CmdError(`알 수 없는 비교: ${op}`); }
        };
      }
      case 'entity': { const s = r.expect('대상'); return (c) => this.select(s, c).length; }
      case 'block': {
        const t = [r.expect('좌표'), r.expect('좌표'), r.expect('좌표')], pred = r.expect('블록');
        return (c) => { const p = this.resolveVec3(t, c, false).map(Math.floor); return this.blockMatches(this.blockAt(p[0], p[1], p[2]), pred) ? 1 : 0; };
      }
      case 'blocks': { for (let i = 0; i < 9; i++) r.word(); r.word(); this.warnOnce('ifblocks', 'execute if blocks는 항상 참으로 취급합니다'); return () => 1; }
      case 'data': {
        const kind = r.expect('대상 종류');
        const who = kind === 'block' ? [r.word(), r.word(), r.word()].join(' ') : r.expect('대상');
        const path = parsePath(r.expect('경로'));
        return (c) => {
          if (kind === 'entity') { const e = this.selectOne(who, c); return e && pathGet(this.entityView(e), path) !== undefined ? 1 : 0; }
          if (kind === 'storage') { const key = who.includes(':') ? who : 'minecraft:' + who; const s = this.storage.get(key); return s && pathGet(s, path) !== undefined ? 1 : 0; }
          return 0;
        };
      }
      case 'predicate': { const p = r.expect('predicate'); this.warnOnce('predc:' + p, `predicate ${p}는 항상 참으로 취급합니다`); return () => 1; }
      case 'function': { const f = r.expect('함수'); return (c) => { const v = this.callFunction(f, c); return v ? 1 : 0; }; }
      case 'dimension': { const d = r.expect('차원'); return () => (/overworld$/.test(d) ? 1 : 0); }
      case 'loaded': { r.word(); r.word(); r.word(); return () => 1; }
      case 'biome': { r.word(); r.word(); r.word(); r.word(); return () => 1; }
      case 'items': { r.word(); r.word(); r.word(); r.word(); this.warnOnce('ifitems', 'execute if items는 항상 거짓으로 취급합니다'); return () => 0; }
      case 'stopwatch': { r.word(); r.word(); return () => 0; }
      default: throw new CmdError(`알 수 없는 조건: ${type}`);
    }
  },
});

export { DISPLAY_TYPES, INVISIBLE_TYPES };
