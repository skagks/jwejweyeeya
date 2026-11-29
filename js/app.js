import { Viewport } from './viewport.js';
import { VFS, HEAVY_EXT } from './vfs.js';
import { BedrockEngine } from './bedrock.js';
import { JavaEngine } from './java/engine.js';
import { encodeBundle, decodeBundle, baseUrl, stateToQuery } from './share.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const appEl = $('#app');
const isPhone = () => matchMedia('(max-width: 760px)').matches;
const store = {
  get(k, d) { try { const v = localStorage.getItem('vfxv:' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('vfxv:' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ------------------------------------------------------------------ log
const logEl = $('#log');
const badge = $('#logBadge');
let unseen = 0, unseenErr = false, lastLog = null;
function addLog(level, msg, where) {
  const key = level + msg + (where ? where.fn + where.line : '');
  if (lastLog && lastLog.key === key) {
    lastLog.count++;
    lastLog.el.querySelector('.count').textContent = ` ×${lastLog.count}`;
    return;
  }
  const li = document.createElement('li');
  li.className = level;
  const loc = where && where.fn ? `<span class="where">${esc(where.fn)}${where.line ? ':' + where.line : ''}${where.text ? ' — ' + esc(where.text.slice(0, 120)) : ''}</span>` : '';
  li.innerHTML = `${loc}${esc(msg)}<span class="count"></span>`;
  logEl.appendChild(li);
  while (logEl.children.length > 300) logEl.firstChild.remove();
  lastLog = { key, el: li, count: 1 };
  if (level === 'warn' || level === 'error') {
    if (currentTab !== 'log') {
      unseen++;
      unseenErr = unseenErr || level === 'error';
      badge.hidden = false;
      badge.textContent = unseen > 99 ? '99+' : unseen;
      badge.classList.toggle('warn', !unseenErr);
    }
  }
  if (level === 'error') console.warn('[VFX]', msg, where || '');
}
const log = {
  info: (m, w) => addLog('info', m, w),
  ok: (m, w) => addLog('ok', m, w),
  warn: (m, w) => addLog('warn', m, w),
  error: (m, w) => addLog('error', m, w),
};

let toastTimer = 0;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ------------------------------------------------------------------ HUD (title / chat / sounds)
const hud = {
  times: [10, 70, 20],
  title: null,
  sub: null,
  t: 0,
  action: null,
  actionT: 0,
  enabled: true,
  el: $('#hudTitle'),
  main: $('#hudTitle .hud-title-main'),
  subEl: $('#hudTitle .hud-title-sub'),
  bar: $('#hudActionbar'),
  chatEl: $('#hudChat'),
  onTitle(op, payload) {
    if (op === 'times') { this.times = payload; return; }
    if (op === 'clear') { this.title = null; this.el.hidden = true; return; }
    if (op === 'reset') { this.times = [10, 70, 20]; this.title = null; this.sub = null; this.el.hidden = true; return; }
    if (op === 'subtitle') { this.sub = payload; if (this.title) this.render(); return; }
    if (op === 'actionbar') { this.action = payload; this.actionT = 0; this.renderBar(); return; }
    if (op === 'title') { this.title = payload; this.t = 0; this.render(); }
  },
  render() {
    if (!this.enabled || !this.title) { this.el.hidden = true; return; }
    this.el.hidden = false;
    this.main.textContent = this.title.text;
    this.main.style.color = this.title.color || '#ffffff';
    this.subEl.textContent = this.sub ? this.sub.text : '';
    this.subEl.style.color = (this.sub && this.sub.color) || '#ffffff';
  },
  renderBar() {
    if (!this.enabled || !this.action) { this.bar.hidden = true; return; }
    this.bar.hidden = false;
    this.bar.textContent = this.action.text;
    this.bar.style.color = this.action.color || '#ffffff';
  },
  update(dtTicks) {
    if (this.title) {
      this.t += dtTicks;
      const [fi, st, fo] = this.times;
      const a = this.t < fi ? this.t / fi : this.t < fi + st ? 1 : 1 - (this.t - fi - st) / fo;
      if (this.t > fi + st + fo) { this.title = null; this.sub = null; this.el.hidden = true; }
      else this.el.style.opacity = Math.max(0, Math.min(1, a));
    }
    if (this.action) {
      this.actionT += dtTicks;
      this.bar.style.opacity = Math.max(0, Math.min(1, (60 - this.actionT) / 10));
      if (this.actionT > 60) { this.action = null; this.bar.hidden = true; }
    }
  },
  chat(text, color, cls = '') {
    if (!this.enabled) return;
    const d = document.createElement('div');
    d.textContent = text;
    if (cls) d.className = cls;
    if (color) d.style.color = color;
    this.chatEl.appendChild(d);
    while (this.chatEl.children.length > 8) this.chatEl.firstChild.remove();
    setTimeout(() => { d.style.opacity = '0'; setTimeout(() => d.remove(), 600); }, cls === 'sound' ? 2200 : 9000);
  },
  clear() { this.title = null; this.action = null; this.el.hidden = true; this.bar.hidden = true; this.chatEl.textContent = ''; },
};

// ------------------------------------------------------------------ core objects
const viewport = new Viewport($('#viewport'));
const vfs = new VFS();
vfs.onWarn = (m) => log.warn(m);
const bedrock = new BedrockEngine(viewport, vfs, log);
const java = new JavaEngine(viewport, vfs, log, {
  isBedrockEffect: (id) => bedrock.effects.has(id),
  spawnBedrock: (id, pos) => bedrock.spawnAt(id, pos[0], pos[1], pos[2]),
  extraBusy: () => bedrock.spawned.length > 0,
  title: (op, p) => hud.onTitle(op, p),
  chat: (t, c) => hud.chat(t, c),
  sound: (s) => hud.chat(`♪ ${s}`, null, 'sound'),
});

const state = {
  current: null, // { kind: 'bedrock' | 'java' | 'cmd', id }
  playing: true,
  speed: 1,
  loop: true,
  source: { type: 'none' },
  sky: 'day',
  ground: 'grass',
  cam: 'default',
};

function onAmbient(a) { java.view.setAmbient(a); }
viewport.onAmbientChange = onAmbient;

// Mod previews (code-driven VFX ported from a specific mod) — loaded only when that mod's files are opened.
const MOD_PLUGINS = [{ id: 'absolute', path: './mods/absolute/plugin.js', detect: (v) => v.entries().some((f) => /(^|\/)com\/absolute\/client\/AbsoluteAnimations\.java$/i.test(f.path)) }];
let mod = null; // active plugin instance
let modItems = [];

viewport.onUpdate = (dt) => {
  const sdt = state.playing ? dt * state.speed : 0;
  bedrock.update(sdt);
  java.update(sdt);
  if (mod && mod.active) mod.update(sdt);
  hud.update(sdt * 20);
  bedrock.updateFacing(viewport.camera);
  java.render(viewport.camera, viewport.ambient);
  if (mod && mod.active) mod.render(viewport.ambient);
};

async function loadModPlugin() {
  const def = MOD_PLUGINS.find((p) => p.detect(vfs));
  if (!def) { if (mod) { mod.stop(); mod = null; } modItems = []; return 0; }
  try {
    if (mod) mod.stop();
    const { AbsolutePlugin } = await import(def.path);
    mod = new AbsolutePlugin({
      viewport, vfs, particles: java.particles, log,
      hud: { sound: (s) => hud.chat(`♪ ${s}`, null, 'sound'), title: (op, payload) => hud.onTitle(op, payload) },
      playerPos: () => ({ x: 0.5, y: 0, z: 0.5, yaw: java.rt.playerRot[0], pitch: java.rt.playerRot[1] }),
    });
    mod.loop = state.loop;
    mod.soundOn = $('#optModSound') ? $('#optModSound').checked : true;
    modItems = await mod.load();
    return modItems.length;
  } catch (e) {
    log.error(`모드 미리보기를 불러오지 못했습니다: ${e.message}`);
    console.error(e);
    mod = null; modItems = [];
    return 0;
  }
}

// ------------------------------------------------------------------ effect list
const effectListEl = $('#effectList');
let showAllFns = false;

function rebuildList() {
  const bedrockFx = bedrock.sorted();
  const fns = java.functions.sort((a, b) => a.id.localeCompare(b.id));
  const roots = new Set(java.rt.rootFunctions().map((f) => f.id));
  effectListEl.textContent = '';
  if (!bedrockFx.length && !fns.length && !modItems.length && vfs.modHints.size) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    const h = document.createElement('strong');
    h.textContent = '모드 코드는 재생할 수 없어요';
    const p = document.createElement('p');
    p.textContent = MOD_MESSAGE;
    const p2 = document.createElement('p');
    p2.className = 'muted';
    p2.textContent = `발견한 코드 파일 ${vfs.modHints.size}개 (예: ${[...vfs.modHints][0].split('/').slice(-2).join('/')})`;
    note.append(h, p, p2);
    effectListEl.appendChild(note);
  }
  const group = (title) => { const h = document.createElement('div'); h.className = 'effect-group-title'; h.textContent = title; effectListEl.appendChild(h); };
  const item =(kind, id, name, sub, meta = '') => {
    const b = document.createElement('button');
    b.className = 'effect';
    b.dataset.kind = kind;
    b.dataset.id = id;
    const pill = kind === 'bedrock' ? '<span class="pill bedrock">BE</span>' : kind === 'cmd' ? '<span class="pill cmd">CMD</span>' : kind === 'mod' ? '<span class="pill mod">MOD</span>' : '<span class="pill java">JE</span>';
    b.innerHTML = `${pill}<span class="effect-main"><span class="effect-name">${esc(name)}</span><span class="effect-sub">${esc(sub)}</span></span><span class="meta">${esc(meta)}</span>`;
    b.addEventListener('click', () => { select(kind, id); if (isPhone()) setPanel(false); });
    effectListEl.appendChild(b);
  };
  if (modItems.length) {
    let last = null;
    for (const it of modItems) {
      if (it.group !== last) { group(`${mod.constructor.title} · ${it.group}`); last = it.group; }
      item('mod', it.id, it.label, it.sub || '');
    }
  }
  if (bedrockFx.length) {
    group(`Bedrock 파티클 · ${bedrockFx.length}`);
    for (const e of bedrockFx) item('bedrock', e.id, e.id, (e.child ? '하위 이펙트 · ' : '') + e.path, e.looping ? '반복' : '');
  }
  if (fns.length) {
    const main = fns.filter((f) => roots.has(f.id));
    const rest = fns.filter((f) => !roots.has(f.id));
    group(`Java 함수 · ${fns.length}`);
    for (const f of main.length ? main : fns) item('java', f.id, f.id, f.path, `${f.lines.length}줄`);
    if (main.length && rest.length) {
      if (showAllFns) for (const f of rest) item('java', f.id, f.id, '하위 함수 · ' + f.path, `${f.lines.length}줄`);
      const more = document.createElement('button');
      more.className = 'btn small ghost';
      more.textContent = showAllFns ? '하위 함수 숨기기' : `하위 함수 ${rest.length}개 더 보기`;
      more.addEventListener('click', () => { showAllFns = !showAllFns; rebuildList(); });
      effectListEl.appendChild(more);
    }
  }
  if (java.rt.functions.has('custom:editor')) {
    group('직접 입력');
    item('cmd', 'custom:editor', '명령어 입력', '명령어 탭에서 편집', '');
  }
  markCurrent();
}

function markCurrent() {
  for (const b of $$('.effect', effectListEl)) {
    const on = state.current && b.dataset.kind === state.current.kind && b.dataset.id === state.current.id;
    b.setAttribute('aria-current', on ? 'true' : 'false');
  }
  let name = state.current ? state.current.id.replace('custom:editor', '명령어 입력') : '';
  if (state.current && state.current.kind === 'mod') { const it = modItems.find((x) => x.id === state.current.id); if (it) name = it.label; }
  $('#currentName').textContent = name;
}

function select(kind, id, { quiet = false } = {}) {
  state.current = { kind, id };
  hud.clear();
  if (kind === 'mod') {
    bedrock.stop();
    java.stop();
    if (mod) { mod.unlockAudio(); mod.play(id); }
  } else if (kind === 'bedrock') {
    if (mod) mod.stop();
    java.stop();
    bedrock.play(id);
  } else {
    if (mod) mod.stop();
    bedrock.stop();
    java.play(id);
  }
  setPlaying(true);
  markCurrent();
  if (!quiet) store.set('lastKind', kind);
}

function restart() {
  const c = state.current;
  if (!c) return;
  hud.clear();
  if (c.kind === 'mod') { if (mod) mod.restart(); }
  else if (c.kind === 'bedrock') bedrock.restart();
  else { bedrock.clearSpawned(); java.restart(); }
}

function step() {
  setPlaying(false);
  const c = state.current;
  if (!c) return;
  if (c.kind === 'mod') { if (mod) { mod.frameDt = 0.05; mod.simTime += 0.05; mod.tickOnce(); } }
  else if (c.kind === 'bedrock') { for (let i = 0; i < Math.round(bedrock.scene.global_options.tick_rate / 20); i++) bedrock.tickOnce(); }
  else { java.tickOnce(); bedrock.tickOnce(); bedrock.tickOnce(); bedrock.tickOnce(); }
}

function setPlaying(p) {
  state.playing = p;
  appEl.classList.toggle('playing', p);
}

// ------------------------------------------------------------------ loading
async function afterLoad({ prefer } = {}) {
  bedrock.index();
  java.index();
  const editorSrc = $('#cmdEditor').value.trim();
  if (editorSrc && state.current && state.current.kind === 'cmd') java.rt.addFunction('custom:editor', editorSrc, '명령어 입력');
  await loadModPlugin();
  rebuildList();
  if (modItems.length && !bedrock.effects.size && !java.functions.length) {
    const first = (prefer && modItems.find((x) => x.id === prefer)) || modItems.find((x) => x.id.startsWith('act:')) || modItems.find((x) => x.id === 'anim:SLASH') || modItems[0];
    select('mod', first.id, { quiet: true });
    return true;
  }
  const total = bedrock.effects.size + java.functions.length;
  if (!total) {
    if (vfs.modHints.size) log.warn(MOD_MESSAGE);
    else if (vfs.size) log.warn('불러온 파일에서 Bedrock 파티클(.json)이나 Java 함수(.mcfunction)를 찾지 못했습니다.');
    return false;
  }
  let target = null;
  if (prefer) {
    if (bedrock.effects.has(prefer)) target = { kind: 'bedrock', id: prefer };
    else if (java.rt.resolveFunction(prefer)) target = { kind: 'java', id: java.rt.resolveFunction(prefer).id };
  }
  if (!target) {
    const roots = java.rt.rootFunctions().sort((a, b) => a.id.localeCompare(b.id));
    const pick = (list) => list.find((f) => /(^|[:/_])(main|play|start|cast|run|demo|test|vfx|effect|skill)$/.test(f.id)) || list[0];
    if (roots.length) target = { kind: 'java', id: pick(roots).id };
    else if (bedrock.effects.size) target = { kind: 'bedrock', id: bedrock.sorted()[0].id };
    else if (java.functions.length) target = { kind: 'java', id: java.functions[0].id };
  }
  if (target) select(target.kind, target.id, { quiet: true });
  return true;
}

const MOD_MESSAGE = '마인크래프트 모드(Java 코드: .java/.jar/build.gradle)입니다. 모드의 VFX는 게임 안에서 Java 코드가 직접 그리기 때문에 이 뷰어로 재생할 수 없습니다. '
  + '뷰어는 Bedrock 파티클(.particle.json)과 데이터팩(.mcfunction)만 재생합니다.';

async function loadUserFiles(fn) {
  try {
    const before = bedrock.effects.size + java.functions.length + modItems.length;
    const n = await fn();
    if (!n && !vfs.modHints.size) { toast('불러올 수 있는 파일이 없습니다 (json · mcfunction · png · zip · mcpack)'); return; }
    state.source = { type: 'local' };
    if (n) log.ok(`파일 ${n}개를 불러왔습니다.`);
    await afterLoad();
    const added = bedrock.effects.size + java.functions.length + modItems.length - before;
    if (modItems.length && added > 0) { toast(`모드 미리보기를 불러왔습니다 — 패턴·모션·VFX ${modItems.length}개`, 4000); showTab('effects'); $('[data-page=effects]').scrollTop = 0; }
    else if (added > 0) toast(`이펙트 ${added}개를 추가했습니다`);
    else if (vfs.modHints.size && !modItems.length) { toast('모드 코드는 재생할 수 없습니다 — 이펙트 탭 안내를 확인하세요', 5000); showTab('effects'); setPanel(true); }
    else toast('재생할 이펙트를 찾지 못했습니다 — 로그 탭을 확인하세요', 4000);
  } catch (e) {
    log.error(`불러오기 실패: ${e.message}`);
    toast('불러오기에 실패했습니다 — 로그 탭을 확인하세요');
  }
}

$('#btnOpen').addEventListener('click', () => $('#fileInput').click());
$('#btnOpenFolder').addEventListener('click', () => $('#folderInput').click());
$('#fileInput').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; loadUserFiles(() => vfs.addFileList(files)); });
$('#folderInput').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; loadUserFiles(() => vfs.addFileList(files)); });
$('#btnClear').addEventListener('click', () => {
  bedrock.stop(); java.stop(); vfs.clear(); java.rt.functions.clear();
  if (mod) { mod.stop(); mod = null; } modItems = [];
  state.current = null; state.source = { type: 'none' };
  rebuildList(); hud.clear();
  toast('모두 비웠습니다');
});

// drag & drop anywhere
let dragDepth = 0;
const dz = $('#dropzone');
window.addEventListener('dragenter', (e) => { if (![...(e.dataTransfer?.types || [])].includes('Files')) return; e.preventDefault(); dragDepth++; dz.hidden = false; });
window.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dz.hidden = true; });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0; dz.hidden = true;
  const dt = e.dataTransfer;
  if (dt) loadUserFiles(() => vfs.addDataTransfer(dt));
});

// ------------------------------------------------------------------ gallery
let gallery = [];
async function loadGallery() {
  try {
    const res = await fetch('gallery.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const json = await res.json();
    gallery = json.items || [];
  } catch (e) { return; }
  const box = $('#gallery');
  box.textContent = '';
  for (const g of gallery) {
    const b = document.createElement('button');
    b.className = 'gcard';
    const pill = g.edition === 'bedrock' ? '<span class="pill bedrock">BE</span>' : g.edition === 'java' ? '<span class="pill java">JE</span>' : '';
    b.innerHTML = `<span class="gcard-title">${pill}${esc(g.title)}</span><span class="gcard-desc">${esc(g.desc || '')}</span>`;
    b.addEventListener('click', () => openGallery(g.id));
    box.appendChild(b);
  }
  $('#galleryBox').hidden = !gallery.length;
}

async function openGallery(id, prefer) {
  const g = gallery.find((x) => x.id === id);
  if (!g) { log.warn(`갤러리 항목을 찾을 수 없음: ${id}`); return false; }
  bedrock.stop(); java.stop(); vfs.clear();
  try {
    await Promise.all(g.files.map(async (p) => {
      const res = await fetch(p);
      if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
      vfs.add(p, new Uint8Array(await res.arrayBuffer()));
    }));
  } catch (e) { log.error(`예제 불러오기 실패: ${e.message}`); return false; }
  state.source = { type: 'gallery', id };
  if (g.java) applyJavaSettings(g.java);
  const ok = await afterLoad({ prefer: prefer || g.play });
  if (isPhone()) setPanel(false);
  return ok;
}

// ------------------------------------------------------------------ tabs & panel
let currentTab = 'effects';
function showTab(name) {
  currentTab = name;
  for (const t of $$('.tab')) t.setAttribute('aria-selected', t.dataset.tab === name ? 'true' : 'false');
  for (const p of $$('.tabpage')) p.hidden = p.dataset.page !== name;
  if (name === 'log') { unseen = 0; unseenErr = false; badge.hidden = true; }
}
function setPanel(open) { appEl.dataset.panel = open ? 'open' : 'closed'; updateViewShift(); }
function updateViewShift() {
  requestAnimationFrame(() => {
    const vr = $('#viewport').getBoundingClientRect();
    const minimal = appEl.classList.contains('ui-min');
    if (isPhone()) {
      const tr = $('.transport').getBoundingClientRect();
      const covered = minimal ? vr.bottom - tr.top : vr.bottom - tr.top;
      viewport.setViewShift(0, Math.max(0, covered) / 2);
    } else {
      const pr = $('#panel').getBoundingClientRect();
      const open = !minimal && appEl.dataset.panel === 'open';
      viewport.setViewShift(open ? pr.right / 2 : 0, 0);
    }
  });
}
window.addEventListener('resize', updateViewShift);
for (const t of $$('.tab')) t.addEventListener('click', () => {
  if (isPhone() && appEl.dataset.panel === 'open' && currentTab === t.dataset.tab) { setPanel(false); return; }
  showTab(t.dataset.tab);
  setPanel(true);
});
$('#sheetHandle').addEventListener('click', () => setPanel(appEl.dataset.panel !== 'open'));
if (isPhone()) setPanel(false); else updateViewShift();

// ------------------------------------------------------------------ transport
$('#btnPlay').addEventListener('click', () => setPlaying(!state.playing));
$('#btnRestart').addEventListener('click', () => { restart(); setPlaying(true); });
$('#btnStep').addEventListener('click', step);
function setSpeed(v) {
  state.speed = v;
  bedrock.setSpeed(v);
  for (const b of $$('#speedChips button')) b.setAttribute('aria-pressed', +b.dataset.v === v ? 'true' : 'false');
}
for (const b of $$('#speedChips button')) b.addEventListener('click', () => setSpeed(+b.dataset.v));
function setLoop(v) {
  state.loop = v; bedrock.loop = v; java.loop = v; if (mod) mod.loop = v;
  $('#btnLoop').setAttribute('aria-pressed', v ? 'true' : 'false');
}
$('#btnLoop').addEventListener('click', () => setLoop(!state.loop));

const clockEl = $('#clock'), statEl = $('#statParticles');
setInterval(() => {
  const c = state.current;
  let secs = 0;
  if (c && c.kind === 'mod') secs = mod ? mod.time : 0;
  else if (c && c.kind === 'bedrock') secs = bedrock.time;
  else if (c || java.ran) secs = java.time;
  clockEl.textContent = `${secs.toFixed(2)}s · ${Math.floor(secs * 20)}t`;
  statEl.textContent = (bedrock.particleCount + java.particles.count).toLocaleString();
}, 100);

// ------------------------------------------------------------------ scene controls
function chipGroup(sel, cur, fn) {
  const btns = $$(`${sel} button`);
  const mark = (v) => btns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v ? 'true' : 'false'));
  btns.forEach((b) => b.addEventListener('click', () => { mark(b.dataset.v); fn(b.dataset.v); }));
  mark(cur);
  return mark;
}
const markCam = chipGroup('#camPresets', 'default', (v) => { state.cam = v; viewport.setCameraPreset(v); });
const markSky = chipGroup('#skyPresets', 'day', (v) => { state.sky = v; viewport.setSky(v); store.set('sky', v); });
const markGround = chipGroup('#groundPresets', 'grass', (v) => { state.ground = v; viewport.setGround(v); store.set('ground', v); });
$('#optFigure').addEventListener('change', (e) => viewport.setFigureVisible(e.target.checked));
$('#optAxes').addEventListener('change', (e) => viewport.setAxesVisible(e.target.checked));
$('#optEntities').addEventListener('change', (e) => { java.view.showHidden = e.target.checked; });
$('#optAutoRotate').addEventListener('change', (e) => viewport.setAutoRotate(e.target.checked));
$('#optHud').addEventListener('change', (e) => { hud.enabled = e.target.checked; if (!hud.enabled) hud.clear(); });
$('#optModSound').addEventListener('change', (e) => { if (mod) { mod.soundOn = e.target.checked; if (e.target.checked) mod.unlockAudio(); } });
// browsers only allow audio after a user gesture
window.addEventListener('pointerdown', () => { if (mod) mod.unlockAudio(); }, { passive: true });
window.addEventListener('keydown', () => { if (mod) mod.unlockAudio(); });
$('#bedrockLoop').addEventListener('change', (e) => bedrock.setLoopMode(e.target.value));

// Java run settings
const markMode = (() => {
  const btns = $$('#javaMode button');
  const mark = (v) => { btns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v ? 'true' : 'false')); $('#repeatRow').hidden = v !== 'repeat'; };
  btns.forEach((b) => b.addEventListener('click', () => { mark(b.dataset.v); java.rt.mode = b.dataset.v; restartJava(); }));
  mark('once');
  return mark;
})();
$('#repeatTicks').addEventListener('change', (e) => { java.rt.interval = Math.max(1, +e.target.value || 40); restartJava(); });
$('#javaExecutor').addEventListener('change', (e) => { java.rt.executor = e.target.value; restartJava(); });
let rotTimer = 0;
function onRot() {
  const yaw = +$('#playerYaw').value, pitch = +$('#playerPitch').value;
  $('#playerYawOut').textContent = `${yaw}°`;
  $('#playerPitchOut').textContent = `${pitch}°`;
  viewport.setPlayerRotation(yaw, pitch);
  java.rt.setPlayerRotation(yaw, pitch);
  clearTimeout(rotTimer);
  rotTimer = setTimeout(restartJava, 250);
}
$('#playerYaw').addEventListener('input', onRot);
$('#playerPitch').addEventListener('input', onRot);
function restartJava() { if (state.current && state.current.kind !== 'bedrock') restart(); }

function applyJavaSettings(s) {
  if (s.mode) { java.rt.mode = s.mode; markMode(s.mode); }
  if (s.interval) { java.rt.interval = +s.interval; $('#repeatTicks').value = s.interval; }
  if (s.executor) { java.rt.executor = s.executor; $('#javaExecutor').value = s.executor; }
  if (s.yaw !== undefined || s.pitch !== undefined) {
    $('#playerYaw').value = s.yaw ?? 0; $('#playerPitch').value = s.pitch ?? 0;
    const yaw = +$('#playerYaw').value, pitch = +$('#playerPitch').value;
    $('#playerYawOut').textContent = `${yaw}°`; $('#playerPitchOut').textContent = `${pitch}°`;
    viewport.setPlayerRotation(yaw, pitch); java.rt.setPlayerRotation(yaw, pitch);
  }
}

// command editor
const editor = $('#cmdEditor');
editor.value = store.get('editor', '');
editor.addEventListener('input', () => store.set('editor', editor.value));
function runEditorOnce() {
  const src = editor.value;
  if (!src.trim()) { toast('실행할 명령어를 입력하세요'); return; }
  if (!state.current || state.current.kind === 'bedrock') { bedrock.stop(); state.current = null; markCurrent(); }
  java.runOnce(src);
  setPlaying(true);
}
$('#btnRunCmd').addEventListener('click', runEditorOnce);
editor.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runEditorOnce(); } });
$('#btnCmdAsEntry').addEventListener('click', () => {
  if (!editor.value.trim()) { toast('명령어를 먼저 입력하세요'); return; }
  java.rt.addFunction('custom:editor', editor.value, '명령어 입력');
  rebuildList();
  select('cmd', 'custom:editor');
  toast('명령어를 이펙트로 등록했습니다 — 재생 컨트롤로 반복해 볼 수 있습니다');
});

// ------------------------------------------------------------------ capture
// Inside the claude.ai artifact viewer, files are saved through its downloads capability;
// everywhere else (GitHub Pages, local server) a plain download link is used.
let hostDownloads = null;
if (window.claude && typeof window.claude.use === 'function') {
  window.claude.use('downloads').then((d) => { hostDownloads = d; }).catch(() => {});
}
async function saveFile(blob, name) {
  if (hostDownloads) {
    try { await hostDownloads.save({ filename: name, data: blob }); return true; }
    catch (e) {
      if (e && e.code !== 'declined') toast(e.code === 'rate_limited' ? '잠시 후 다시 시도하세요' : '이 화면에서는 파일을 저장할 수 없습니다');
      return false;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}
const fileStem = () => (state.current ? state.current.id.replace(/[^a-z0-9_-]+/gi, '_') : 'vfx');
$('#btnShot').addEventListener('click', async () => {
  const blob = await viewport.screenshotBlob();
  if (await saveFile(blob, `${fileStem()}.png`)) toast('스크린샷을 저장했습니다');
});
let recorder = null;
$('#btnRecord').addEventListener('click', async () => {
  const btn = $('#btnRecord');
  if (recorder) {
    const r = recorder; recorder = null;
    btn.classList.remove('recording'); btn.querySelector('.label').textContent = '녹화';
    const { blob, ext } = await r.stop();
    if (await saveFile(blob, `${fileStem()}.${ext}`)) toast(`영상(.${ext})을 저장했습니다`);
    return;
  }
  try {
    recorder = viewport.startRecording();
    restart();
    setPlaying(true);
    btn.classList.add('recording'); btn.querySelector('.label').textContent = '정지';
    toast('녹화 중 — 다시 누르면 영상으로 저장됩니다');
  } catch (e) { toast(e.message); }
});
$('#btnFullscreen').addEventListener('click', async () => {
  const el = document.documentElement;
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (el.requestFullscreen || el.webkitRequestFullscreen) await (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
    else throw new Error('no fullscreen');
  } catch (e) {
    appEl.classList.toggle('ui-min');
    updateViewShift();
    toast(appEl.classList.contains('ui-min') ? '패널을 숨겼습니다 (다시 누르면 표시)' : '패널을 표시합니다');
  }
});

// ------------------------------------------------------------------ share
function viewState() {
  const c = state.current;
  return {
    play: c ? c.id : undefined,
    sky: state.sky !== 'day' ? state.sky : undefined,
    ground: state.ground !== 'grass' ? state.ground : undefined,
    cam: state.cam !== 'default' ? state.cam : undefined,
    mode: java.rt.mode !== 'once' ? java.rt.mode : undefined,
    interval: java.rt.mode === 'repeat' ? java.rt.interval : undefined,
    exec: java.rt.executor !== 'player' ? java.rt.executor : undefined,
    yaw: java.rt.playerRot[0] || undefined,
    pitch: java.rt.playerRot[1] || undefined,
  };
}

function buildShareLink() {
  const vs = viewState();
  const src = state.source;
  if (src.type === 'gallery') return { url: `${baseUrl()}?${stateToQuery({ ex: src.id, ...vs })}`, info: '예제를 가리키는 짧은 링크입니다.' };
  if (src.type === 'src') return { url: `${baseUrl()}?${stateToQuery({ src: src.urls, ...vs })}`, info: '호스팅된 파일을 불러오는 링크입니다.' };
  let files = vfs.entries();
  if (mod) {
    return { url: `${baseUrl()}`, info: '모드 미리보기는 모드 파일(소스·텍스처·사운드)이 커서 링크에 담을 수 없습니다. 받는 사람에게 같은 zip 파일을 보내 뷰어에서 열게 하거나, zip을 올린 주소로 ?src= 링크를 만들어 주세요.' };
  }
  files = files.filter((f) => !HEAVY_EXT.test(f.path));
  if (state.current && state.current.kind === 'cmd') {
    files.push({ path: '__editor__.mcfunction', bytes: new TextEncoder().encode(editor.value) });
  }
  if (!files.length) return null;
  const data = encodeBundle(files, vs);
  const url = `${baseUrl()}#b=${data}`;
  const kb = (url.length / 1024).toFixed(1);
  let info = `파일 ${files.length}개가 링크 안에 압축되어 들어 있습니다 (${kb} KB). 서버에 업로드되지 않습니다.`;
  if (url.length > 60000) info += ' 링크가 길어서 일부 메신저에서는 잘릴 수 있습니다 — 아래 방법을 권장합니다.';
  return { url, info };
}

$('#btnShare').addEventListener('click', () => {
  const s = buildShareLink();
  if (!s) { toast('공유할 이펙트가 없습니다'); return; }
  $('#shareUrl').value = s.url;
  $('#shareInfo').textContent = s.info;
  $('#srcExample').textContent = `${baseUrl()}?src=https://raw.githubusercontent.com/사용자/저장소/main/my_vfx.zip`;
  $('#shareModal').hidden = false;
});
$('#btnCloseShare').addEventListener('click', () => { $('#shareModal').hidden = true; });
$('#shareModal').addEventListener('click', (e) => { if (e.target.id === 'shareModal') $('#shareModal').hidden = true; });
$('#btnCopyShare').addEventListener('click', async () => {
  const ta = $('#shareUrl');
  try { await navigator.clipboard.writeText(ta.value); toast('링크를 복사했습니다'); }
  catch (e) { ta.focus(); ta.select(); toast('링크를 선택했습니다 — 복사해서 보내세요'); }
});
$('#btnClearLog').addEventListener('click', () => { logEl.textContent = ''; lastLog = null; });

// ------------------------------------------------------------------ keyboard
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if (e.key === ' ') { e.preventDefault(); setPlaying(!state.playing); }
  else if (e.key === 'r' || e.key === 'R') { restart(); setPlaying(true); }
  else if (e.key === '.') step();
  else if (e.key === 'h' || e.key === 'H') setPanel(appEl.dataset.panel !== 'open');
  else if (/^[1-6]$/.test(e.key)) { const v = ['default', 'front', 'side', 'back', 'top', 'fp'][+e.key - 1]; state.cam = v; viewport.setCameraPreset(v); markCam(v); }
  else if (e.key === 'Escape') $('#shareModal').hidden = true;
});

// ------------------------------------------------------------------ boot
async function boot() {
  setLoop(true);
  setSpeed(1);
  const savedSky = store.get('sky', 'day'), savedGround = store.get('ground', 'grass');
  const q = new URLSearchParams(location.search);
  const hash = location.hash.startsWith('#b=') ? location.hash.slice(3) : null;
  const sky = q.get('sky') || savedSky, ground = q.get('ground') || savedGround;
  state.sky = sky; state.ground = ground;
  viewport.setSky(sky); markSky(sky);
  viewport.setGround(ground); markGround(ground);
  if (q.get('ui') === 'min') { appEl.classList.add('ui-min'); updateViewShift(); }

  await loadGallery();

  let loaded = false;
  let st = Object.fromEntries(q.entries());
  if (hash) {
    try {
      const { files, state: s } = decodeBundle(hash);
      for (const f of files) {
        if (f.path === '__editor__.mcfunction') { editor.value = new TextDecoder().decode(f.bytes); continue; }
        vfs.add(f.path, f.bytes);
      }
      st = { ...s, ...st };
      state.source = { type: 'local' };
      if (editor.value && st.play === 'custom:editor') java.rt.addFunction('custom:editor', editor.value, '명령어 입력');
      log.ok(`공유 링크에서 파일 ${files.length}개를 불러왔습니다.`);
      loaded = true;
    } catch (e) { log.error(`공유 링크를 읽을 수 없습니다: ${e.message}`); }
  }
  const srcs = q.getAll('src').flatMap((s) => s.split(',')).filter(Boolean);
  if (srcs.length) {
    for (const u of srcs) {
      try { const n = await vfs.addUrl(u); log.ok(`불러옴: ${u} (${n}개 파일)`); loaded = true; }
      catch (e) { log.error(`URL을 불러올 수 없음: ${u} — ${e.message} (CORS가 허용된 주소인지 확인하세요)`); }
    }
    if (!hash) state.source = { type: 'src', urls: srcs };
  }
  applyJavaSettings({ mode: st.mode, interval: st.interval, executor: st.exec, yaw: st.yaw !== undefined ? +st.yaw : undefined, pitch: st.pitch !== undefined ? +st.pitch : undefined });

  if (loaded) {
    await afterLoad({ prefer: st.play });
    if (st.play === 'custom:editor' && java.rt.functions.has('custom:editor')) { rebuildList(); select('cmd', 'custom:editor'); }
  } else if (q.get('ex')) {
    await openGallery(q.get('ex'), q.get('play'));
  } else if (gallery.length) {
    await openGallery(gallery[0].id);
  }
  if (st.cam) { state.cam = st.cam; viewport.setCameraPreset(st.cam, true); markCam(st.cam); }
  if (st.speed) setSpeed(+st.speed);
  if (location.hash && !hash) history.replaceState(null, '', location.pathname + location.search);
}

boot().catch((e) => { log.error(`초기화 오류: ${e.message}`); console.error(e); });

window.__vfx = { viewport, vfs, bedrock, java, state, select, restart, mod: () => mod };
