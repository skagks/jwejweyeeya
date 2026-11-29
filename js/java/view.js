// Draws the Java runtime's world state: blocks placed with setblock/fill, display entities
// (block_display / item_display / text_display with transformation interpolation), visible
// entities as simple boxes and, optionally, invisible helpers such as markers.
import * as THREE from 'three';
import { materialColor } from './particles.js';
import { DISPLAY_TYPES, INVISIBLE_TYPES } from './runtime.js';
import { parseTextArg } from './parse.js';

const DEG = Math.PI / 180;
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

function quatFrom(v) {
  if (!v) return new THREE.Quaternion();
  if (Array.isArray(v)) return new THREE.Quaternion(+v[0] || 0, +v[1] || 0, +v[2] || 0, v[3] === undefined ? 1 : +v[3]).normalize();
  if (typeof v === 'object' && v.axis) {
    const ax = new THREE.Vector3(+v.axis[0], +v.axis[1], +v.axis[2]).normalize();
    return new THREE.Quaternion().setFromAxisAngle(ax, +v.angle || 0);
  }
  return new THREE.Quaternion();
}

/** Decompose an NBT transformation (compound or 16-float matrix) into T/L/S/R. */
function decompose(t) {
  if (Array.isArray(t) && t.length === 16) {
    const m = new THREE.Matrix4().set(...t.map(Number));
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    m.decompose(pos, q, s);
    return { t: pos, l: q, s, r: new THREE.Quaternion() };
  }
  t = t || {};
  const tr = t.translation || [0, 0, 0], sc = t.scale || [1, 1, 1];
  return {
    t: new THREE.Vector3(+tr[0] || 0, +tr[1] || 0, +tr[2] || 0),
    l: quatFrom(t.left_rotation),
    s: new THREE.Vector3(sc[0] === undefined ? 1 : +sc[0], sc[1] === undefined ? 1 : +sc[1], sc[2] === undefined ? 1 : +sc[2]),
    r: quatFrom(t.right_rotation),
  };
}

function lerpTransform(a, b, k) {
  return {
    t: a.t.clone().lerp(b.t, k),
    l: a.l.clone().slerp(b.l, k),
    s: a.s.clone().lerp(b.s, k),
    r: a.r.clone().slerp(b.r, k),
  };
}

function transformMatrix(d) {
  const m = new THREE.Matrix4().makeTranslation(d.t.x, d.t.y, d.t.z);
  m.multiply(new THREE.Matrix4().makeRotationFromQuaternion(d.l));
  m.multiply(new THREE.Matrix4().makeScale(d.s.x || 1e-4, d.s.y || 1e-4, d.s.z || 1e-4));
  m.multiply(new THREE.Matrix4().makeRotationFromQuaternion(d.r));
  return m;
}

function shadedBoxGeometry() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const shades = [0.62, 0.62, 1.0, 0.5, 0.82, 0.82];
  const col = [];
  for (let face = 0; face < 6; face++) for (let i = 0; i < 4; i++) col.push(shades[face], shades[face], shades[face]);
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

export class WorldView {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.showHidden = false;
    this.ambient = 1;
    this.boxGeo = shadedBoxGeometry();
    this.blockGeo = this.boxGeo.clone().translate(0.5, 0.5, 0.5);
    this.blockMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.blockMesh = null;
    this.objects = new Map(); // entity uuid -> THREE.Object3D
    this.warned = new Set();
    this.helperMat = new THREE.LineBasicMaterial({ color: 0xff55ff, transparent: true, opacity: 0.85, depthTest: false });
    this.mobMat = new THREE.LineBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.9 });
    this.edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  }

  setAmbient(a) { this.ambient = a; for (const o of this.objects.values()) o.userData.applyLight && o.userData.applyLight(); if (this.blockMesh) this.blockMat.color.setScalar(a); }

  clear() {
    for (const o of this.objects.values()) this.group.remove(o);
    this.objects.clear();
    if (this.blockMesh) { this.group.remove(this.blockMesh); this.blockMesh.dispose && this.blockMesh.dispose(); this.blockMesh = null; }
  }

  rebuildBlocks(rt) {
    if (this.blockMesh) { this.group.remove(this.blockMesh); this.blockMesh = null; }
    const list = [...rt.blocks.entries()].filter(([k, id]) => id !== 'minecraft:air' && +k.split(',')[1] >= 0);
    rt.blocksDirty = false;
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(this.blockGeo, this.blockMat, list.length);
    list.forEach(([k, id], i) => {
      const [x, y, z] = k.split(',').map(Number);
      mesh.setMatrixAt(i, _m.makeTranslation(x, y, z));
      const c = materialColor(id);
      mesh.setColorAt(i, new THREE.Color(c[0], c[1], c[2]));
    });
    this.blockMat.color.setScalar(this.ambient);
    this.blockMesh = mesh;
    this.group.add(mesh);
  }

  _makeDisplay(e) {
    const type = e.type;
    const holder = new THREE.Group();
    const inner = new THREE.Group();
    holder.add(inner);
    let mat;
    if (type === 'text_display') {
      const tex = this._textTexture(e);
      mat = new THREE.MeshBasicMaterial({ map: tex.texture, transparent: true, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(tex.w, tex.h).translate(0, tex.h / 2, 0), mat);
      inner.add(mesh);
      holder.userData.textKey = tex.key;
    } else {
      const id = type === 'block_display' ? blockId(e.nbt.block_state) : itemId(e.nbt.item);
      const c = materialColor(id);
      mat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(c[0], c[1], c[2]), transparent: /glass|ice/.test(id), opacity: /glass|ice/.test(id) ? 0.6 : 1 });
      const geo = type === 'block_display' ? this.blockGeo : this.boxGeo;
      const mesh = new THREE.Mesh(geo, mat);
      if (/:air$/.test(id)) mesh.visible = false;
      if (type === 'item_display') { mesh.scale.set(1, 1, 1 / 16); if (!this.warned.has('item')) { this.warned.add('item'); this.onWarn && this.onWarn('item_display는 아이템 모델 대신 색 판으로 근사해서 보여줍니다.'); } }
      inner.add(mesh);
      holder.userData.id = id;
    }
    holder.userData.mat = mat;
    holder.userData.baseColor = mat.color.clone();
    holder.userData.applyLight = () => {
      const b = e.nbt.brightness;
      const lit = b && (Math.max(+b.block || 0, +b.sky || 0) >= 15);
      const k = lit ? 1 : Math.max(this.ambient, b ? Math.max(+b.block || 0, +b.sky || 0) / 15 : 0);
      mat.color.copy(holder.userData.baseColor).multiplyScalar(type === 'text_display' ? 1 : k);
    };
    holder.userData.applyLight();
    holder.userData.inner = inner;
    return holder;
  }

  _textTexture(e) {
    const t = e.nbt.text;
    const parsed = parseTextArg(typeof t === 'string' ? t : JSON.stringify(t ?? ''));
    const bgVal = e.nbt.background;
    const bg = bgVal === undefined ? 0x40000000 : bgVal >>> 0;
    const key = textKey(e);
    const lines = parsed.text.split('\n');
    const px = 32;
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    g.font = `${px}px Silkscreen, "IBM Plex Sans KR", monospace`;
    const w = Math.max(...lines.map((l) => g.measureText(l).width), 8) + 16;
    const h = lines.length * px * 1.15 + 10;
    c.width = Math.ceil(w); c.height = Math.ceil(h);
    const a = ((bg >>> 24) & 255) / 255;
    g.fillStyle = `rgba(${(bg >> 16) & 255},${(bg >> 8) & 255},${bg & 255},${a})`;
    g.fillRect(0, 0, c.width, c.height);
    g.font = `${px}px Silkscreen, "IBM Plex Sans KR", monospace`;
    g.textBaseline = 'top';
    g.textAlign = 'center';
    g.fillStyle = parsed.color || '#ffffff';
    lines.forEach((l, i) => g.fillText(l, c.width / 2, 5 + i * px * 1.15));
    const texture = new THREE.CanvasTexture(c);
    texture.minFilter = THREE.LinearFilter;
    const scale = 0.025 * 9 / px; // vanilla: 1 text pixel = 0.025 blocks, 9px line height
    return { texture, w: c.width * scale, h: c.height * scale, key };
  }

  _makeHelper(e) {
    const visible = !INVISIBLE_TYPES.has(e.type) && !e.nbt.Invisible;
    const h = e.type === 'marker' || e.type === 'area_effect_cloud' ? 0.25 : e.type === 'armor_stand' ? (e.nbt.Small ? 0.9875 : 1.975) : e.type === 'item' ? 0.25 : e.type === 'falling_block' ? 0.98 : 1.8;
    const w = e.type === 'marker' || e.type === 'area_effect_cloud' ? 0.25 : e.type === 'armor_stand' ? 0.5 : e.type === 'item' ? 0.25 : e.type === 'falling_block' ? 0.98 : 0.6;
    const box = new THREE.LineSegments(this.edgeGeo, visible ? this.mobMat : this.helperMat);
    box.scale.set(w, h, w);
    box.position.y = h / 2;
    const g = new THREE.Group();
    g.add(box);
    if (!visible) {
      const axis = new THREE.AxesHelper(0.35);
      axis.material.depthTest = false;
      g.add(axis);
    }
    g.userData.helper = true;
    g.userData.hidden = !visible;
    g.renderOrder = 20;
    return g;
  }

  update(rt, pt, camera) {
    if (rt.blocksDirty) this.rebuildBlocks(rt);
    const seen = new Set();
    const now = rt.gameTime + pt;
    for (const e of rt.entities) {
      if (e === rt.player || !e.alive) continue;
      const isDisplay = DISPLAY_TYPES.has(e.type);
      let o = this.objects.get(e.uuid);
      if (isDisplay && o && e.type === 'text_display' && textKey(e) !== o.userData.textKey) { this.group.remove(o); o = null; }
      if (!o) {
        o = isDisplay ? this._makeDisplay(e) : this._makeHelper(e);
        this.objects.set(e.uuid, o);
        this.group.add(o);
      }
      seen.add(e.uuid);
      // position: displays interpolate teleports over teleport_duration, others over one tick
      const td = isDisplay ? Number(e.nbt.teleport_duration) || 0 : 1;
      let k = 1;
      if (td > 0 && e.tpTime >= 0) k = Math.min(1, (now - e.tpTime) / td);
      else if (!isDisplay) k = pt;
      o.position.set(e.prevPos[0] + (e.pos[0] - e.prevPos[0]) * k, e.prevPos[1] + (e.pos[1] - e.prevPos[1]) * k, e.prevPos[2] + (e.pos[2] - e.prevPos[2]) * k);
      if (isDisplay) {
        this._orient(o, e, camera);
        const d = e.disp;
        let tr;
        if (d) {
          const a = decompose(d.from), b = decompose(d.to);
          const f = d.dur > 0 ? Math.min(1, Math.max(0, (now - d.start) / d.dur)) : (now >= d.start ? 1 : 0);
          tr = lerpTransform(a, b, f);
          d.current = f >= 1 ? d.to : composeNbt(tr);
        } else tr = decompose(e.nbt.transformation);
        const inner = o.userData.inner;
        inner.matrixAutoUpdate = false;
        inner.matrix.copy(transformMatrix(tr));
        inner.matrixWorldNeedsUpdate = true;
        o.userData.applyLight();
      } else {
        o.rotation.set(0, -e.rot[0] * DEG, 0);
        o.visible = !o.userData.hidden || this.showHidden;
      }
    }
    for (const [id, o] of this.objects) if (!seen.has(id)) { this.group.remove(o); this.objects.delete(id); }
  }

  _orient(o, e, camera) {
    const mode = e.nbt.billboard || 'fixed';
    if (mode === 'center') { o.quaternion.copy(camera.quaternion); return; }
    _v.copy(camera.position).sub(o.position);
    const yaw = mode === 'vertical' ? Math.atan2(_v.x, _v.z) : -e.rot[0] * DEG;
    const pitch = mode === 'horizontal' ? -Math.atan2(_v.y, Math.hypot(_v.x, _v.z)) : mode === 'vertical' ? 0 : e.rot[1] * DEG;
    o.rotation.set(pitch, yaw, 0, 'YXZ');
  }
}

function composeNbt(tr) {
  return { translation: [tr.t.x, tr.t.y, tr.t.z], left_rotation: [tr.l.x, tr.l.y, tr.l.z, tr.l.w], scale: [tr.s.x, tr.s.y, tr.s.z], right_rotation: [tr.r.x, tr.r.y, tr.r.z, tr.r.w] };
}
function textKey(e) { const n = e.nbt; return JSON.stringify([n.text ?? '', n.background ?? null, n.line_width ?? 200]); }
function blockId(bs) { return typeof bs === 'string' ? bs : bs && bs.Name ? bs.Name : 'minecraft:air'; }
function itemId(it) { return typeof it === 'string' ? it : it && it.id ? it.id : 'minecraft:air'; }
