// A small emulation of the Minecraft client rendering API (1.21.x / NeoForge) on top of three.js,
// so entity/VFX renderer code ported from a mod can stay close to its Java original.
//
// Ported renderer code uses it like the game:
//   const ps = new PoseStack(); ps.translate(x, y, z); ps.mulPose(Axis.YP.rotationDegrees(90));
//   const vc = buffers.getBuffer(RenderUtil.vfxGlow(tex));
//   RenderUtil.v(vc, ps.last().pose(), x, y, z, argb);          // or vc.addVertex(m, x, y, z).setColor(...).setUv(...)
// Every frame the McRenderer collects the quads per render type and draws them in one pass.
//
// Coordinates are world space (x east, y up, z south), 1 unit = 1 block, like the game.
import * as THREE from 'three';

// ------------------------------------------------------------------ math helpers
const DEG = Math.PI / 180;
export const Mth = {
  PI: Math.PI,
  TWO_PI: Math.PI * 2,
  HALF_PI: Math.PI / 2,
  DEG_TO_RAD: DEG,
  RAD_TO_DEG: 180 / Math.PI,
  sin: Math.sin,
  cos: Math.cos,
  sqrt: Math.sqrt,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  clamp: (v, a, b) => (v < a ? a : v > b ? b : v),
  lerp: (t, a, b) => a + t * (b - a),
  inverseLerp: (v, a, b) => (v - a) / (b - a),
  frac: (v) => v - Math.floor(v),
  wrapDegrees(d) { d %= 360; if (d >= 180) d -= 360; if (d < -180) d += 360; return d; },
  rotLerp(t, a, b) { return a + t * Mth.wrapDegrees(b - a); },
  smoothstep: (t) => t * t * (3 - 2 * t),
  square: (v) => v * v,
  /** Java float -> int cast (truncates toward zero). */
  toInt: (v) => (v < 0 ? Math.ceil(v) : Math.floor(v)) | 0,
};

/** Java-style 32-bit int helpers for hash code ported from Java. */
export const JInt = {
  mul: Math.imul,
  /** a / b with Java int semantics. */
  div: (a, b) => (a / b) | 0,
};

export class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  static ZERO = new Vec3(0, 0, 0);
  add(x, y, z) { return x instanceof Vec3 ? new Vec3(this.x + x.x, this.y + x.y, this.z + x.z) : new Vec3(this.x + x, this.y + y, this.z + z); }
  subtract(x, y, z) { return x instanceof Vec3 ? new Vec3(this.x - x.x, this.y - x.y, this.z - x.z) : new Vec3(this.x - x, this.y - y, this.z - z); }
  scale(s) { return new Vec3(this.x * s, this.y * s, this.z * s); }
  multiply(x, y, z) { return new Vec3(this.x * x, this.y * y, this.z * z); }
  lengthSqr() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  length() { return Math.sqrt(this.lengthSqr()); }
  horizontalDistance() { return Math.sqrt(this.x * this.x + this.z * this.z); }
  horizontalDistanceSqr() { return this.x * this.x + this.z * this.z; }
  normalize() { const l = this.length(); return l < 1e-4 ? new Vec3(0, 0, 0) : this.scale(1 / l); }
  dot(o) { return this.x * o.x + this.y * o.y + this.z * o.z; }
  cross(o) { return new Vec3(this.y * o.z - this.z * o.y, this.z * o.x - this.x * o.z, this.x * o.y - this.y * o.x); }
  distanceTo(o) { return Math.sqrt(this.distanceToSqr(o)); }
  distanceToSqr(o) { const dx = this.x - o.x, dy = this.y - o.y, dz = this.z - o.z; return dx * dx + dy * dy + dz * dz; }
  lerp(o, t) { return new Vec3(this.x + (o.x - this.x) * t, this.y + (o.y - this.y) * t, this.z + (o.z - this.z) * t); }
  /** Vec3.yRot: rotate around the Y axis by `a` radians (game convention). */
  yRot(a) { const c = Math.cos(a), s = Math.sin(a); return new Vec3(this.x * c + this.z * s, this.y, this.z * c - this.x * s); }
  xRot(a) { const c = Math.cos(a), s = Math.sin(a); return new Vec3(this.x, this.y * c + this.z * s, this.z * c - this.y * s); }
  zRot(a) { const c = Math.cos(a), s = Math.sin(a); return new Vec3(this.x * c + this.y * s, this.y * c - this.x * s, this.z); }
  with(axis, v) { const r = new Vec3(this.x, this.y, this.z); r[axis] = v; return r; }
  get(axis) { return this[axis]; }
  toThree() { return new THREE.Vector3(this.x, this.y, this.z); }
  /** Entity look vector for yaw/pitch in degrees (Entity.calculateViewVector). */
  static directionFromRotation(pitchDeg, yawDeg) {
    const f = pitchDeg * DEG, g = -yawDeg * DEG;
    const h = Math.cos(g), i = Math.sin(g), j = Math.cos(f), k = Math.sin(f);
    return new Vec3(i * j, -k, h * j);
  }
}

const quat = (axis, rad) => new THREE.Quaternion().setFromAxisAngle(axis, rad);
const AX = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };
function axisOf(v, sign) {
  return {
    rotationDegrees: (d) => quat(v, sign * d * DEG),
    rotation: (r) => quat(v, sign * r),
  };
}
export const Axis = {
  XP: axisOf(AX.X, 1), XN: axisOf(AX.X, -1),
  YP: axisOf(AX.Y, 1), YN: axisOf(AX.Y, -1),
  ZP: axisOf(AX.Z, 1), ZN: axisOf(AX.Z, -1),
};

/** JOML-like Quaternionf helpers used by ported code. */
export const Quaternionf = {
  rotationZYX(z, y, x) { return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'ZYX')); },
  rotationXYZ(x, y, z) { return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'XYZ')); },
  rotationYXZ(y, x, z) { return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ')); },
  axisAngle(x, y, z, rad) { return quat(new THREE.Vector3(x, y, z).normalize(), rad); },
};

// ------------------------------------------------------------------ PoseStack
class Pose {
  constructor(m = new THREE.Matrix4(), n = new THREE.Matrix3()) { this.m = m; this.n = n; }
  pose() { return this.m; }
  normal() { return this.n; }
  copy() { return new Pose(this.m.clone(), this.n.clone()); }
}

const _tm = new THREE.Matrix4();
export class PoseStack {
  constructor(base) {
    const p = new Pose();
    if (base) { p.m.copy(base); p.n.getNormalMatrix(base); }
    this.stack = [p];
  }
  last() { return this.stack[this.stack.length - 1]; }
  pushPose() { this.stack.push(this.last().copy()); }
  popPose() { if (this.stack.length > 1) this.stack.pop(); }
  translate(x, y, z) {
    if (x && typeof x === 'object') { z = x.z; y = x.y; x = x.x; }
    this.last().m.multiply(_tm.makeTranslation(x, y, z));
  }
  scale(x, y, z) {
    const p = this.last();
    p.m.multiply(_tm.makeScale(x, y, z));
    if (x === y && y === z) { if (x < 0) p.n.multiplyScalar(-1); }
    else p.n.multiply(new THREE.Matrix3().set(1 / x, 0, 0, 0, 1 / y, 0, 0, 0, 1 / z));
  }
  mulPose(q) {
    const p = this.last();
    _tm.makeRotationFromQuaternion(q);
    p.m.multiply(_tm);
    p.n.multiply(new THREE.Matrix3().setFromMatrix4(_tm));
  }
  rotateAround(q, x, y, z) { this.translate(x, y, z); this.mulPose(q); this.translate(-x, -y, -z); }
  mulPoseMatrix(m4) { this.last().m.multiply(m4); this.last().n.multiply(new THREE.Matrix3().setFromMatrix4(m4)); }
  setIdentity() { this.last().m.identity(); this.last().n.identity(); }
}

/** Transform a local point by a pose matrix (Matrix4f.transformPosition). */
export function transformPosition(m, x, y, z) {
  const v = new THREE.Vector3(x, y, z).applyMatrix4(m.m ? m.m : m);
  return new Vec3(v.x, v.y, v.z);
}

// ------------------------------------------------------------------ render types
const TYPES = new Map();
function renderType(kind, tex) {
  const key = kind + '|' + (tex || '');
  let t = TYPES.get(key);
  if (!t) { t = { kind, tex: tex || WHITE, key }; TYPES.set(key, t); }
  return t;
}
export const WHITE = 'builtin:white';
/** Namespaced resource id helper: id('absolute', 'textures/x.png') -> 'absolute:textures/x.png'. */
export const ResourceLocation = (ns, path) => `${ns}:${path}`;

export const RenderType = {
  entityTranslucent: (tex) => renderType('entityTranslucent', tex),
  entityCutoutNoCull: (tex) => renderType('entityCutout', tex),
  entityCutout: (tex) => renderType('entityCutout', tex),
  eyes: (tex) => renderType('glow', tex),
  lightning: () => renderType('glow', WHITE),
};

export const OverlayTexture = { NO_OVERLAY: 655360 };
export const FULL_BRIGHT = 15728880;

/** Mirrors the mod's RenderUtil (vfxGlow = additive, vfxTranslucent = alpha blend; both no depth write, no cull). */
export const RenderUtil = {
  FULL_BRIGHT,
  WHITE_TEX: WHITE,
  isShadowPass: () => false,
  isShaderPackInUse: () => false,
  vfxGlow: (tex) => renderType('glow', tex),
  vfxTranslucent: (tex) => renderType('translucent', tex),
  v(vc, m, x, y, z, argb) {
    vc.addVertex(m, x, y, z).setColor((argb >>> 16) & 255, (argb >>> 8) & 255, argb & 255, argb >>> 24).setUv(0.5, 0.5).setNormal(0, 1, 0);
  },
  vertex(vc, pose, x, y, z, u, v, light, alpha, nx, ny, nz, rgb = 0xffffff) {
    vc.addVertex(pose, x, y, z).setColor((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, alpha).setUv(u, v).setLight(light).setNormal(pose, nx, ny, nz);
  },
  quadXY(vc, pose, x0, y0, x1, y1, z, u0, v0, u1, v1, light, alpha) {
    RenderUtil.vertex(vc, pose, x0, y0, z, u0, v1, light, alpha, 0, 0, 1);
    RenderUtil.vertex(vc, pose, x1, y0, z, u1, v1, light, alpha, 0, 0, 1);
    RenderUtil.vertex(vc, pose, x1, y1, z, u1, v0, light, alpha, 0, 0, 1);
    RenderUtil.vertex(vc, pose, x0, y1, z, u0, v0, light, alpha, 0, 0, 1);
  },
  quadXZ(vc, pose, x0, z0, x1, z1, y, u0, v0, u1, v1, light, alpha, rgb = 0xffffff) {
    RenderUtil.vertex(vc, pose, x0, y, z0, u0, v0, light, alpha, 0, 1, 0, rgb);
    RenderUtil.vertex(vc, pose, x0, y, z1, u0, v1, light, alpha, 0, 1, 0, rgb);
    RenderUtil.vertex(vc, pose, x1, y, z1, u1, v1, light, alpha, 0, 1, 0, rgb);
    RenderUtil.vertex(vc, pose, x1, y, z0, u1, v0, light, alpha, 0, 1, 0, rgb);
  },
  quadXZAlongZ(vc, pose, halfW, z0, z1, y, light, alpha, rgb = 0xffffff) {
    RenderUtil.vertex(vc, pose, -halfW, y, z0, 0, 0, light, alpha, 0, 1, 0, rgb);
    RenderUtil.vertex(vc, pose, -halfW, y, z1, 1, 0, light, alpha, 0, 1, 0, rgb);
    RenderUtil.vertex(vc, pose, halfW, y, z1, 1, 1, light, alpha, 0, 1, 0, rgb);
    RenderUtil.vertex(vc, pose, halfW, y, z0, 0, 1, light, alpha, 0, 1, 0, rgb);
  },
};

// ------------------------------------------------------------------ vertex consumer / buffers
const _v3 = new THREE.Vector3();
class VertexConsumer {
  constructor(type) {
    this.type = type;
    this.pos = []; this.col = []; this.uv = []; this.nrm = [];
    this.count = 0;
  }
  reset() { this.pos.length = 0; this.col.length = 0; this.uv.length = 0; this.nrm.length = 0; this.count = 0; }
  addVertex(m, x, y, z) {
    if (typeof m === 'number') { z = y; y = x; x = m; m = null; }
    const mat = m ? (m.m ? m.m : m) : null;
    _v3.set(x, y, z);
    if (mat) _v3.applyMatrix4(mat);
    this.pos.push(_v3.x, _v3.y, _v3.z);
    this.col.push(1, 1, 1, 1);
    this.uv.push(0, 0);
    this.nrm.push(0, 1, 0);
    this.count++;
    return this;
  }
  /** Java setColor(int r, int g, int b, int a): 0-255 channels. */
  setColor(r, g, b, a = 255) {
    const i = (this.count - 1) * 4;
    this.col[i] = r / 255; this.col[i + 1] = g / 255; this.col[i + 2] = b / 255; this.col[i + 3] = a / 255;
    return this;
  }
  /** Java setColor(float r, float g, float b, float a): 0-1 channels. */
  setColorF(r, g, b, a = 1) {
    const i = (this.count - 1) * 4;
    this.col[i] = r; this.col[i + 1] = g; this.col[i + 2] = b; this.col[i + 3] = a;
    return this;
  }
  /** Java setColor(int argb). */
  setColorARGB(c) { return this.setColor((c >>> 16) & 255, (c >>> 8) & 255, c & 255, (c >>> 24) & 255); }
  setUv(u, v) { const i = (this.count - 1) * 2; this.uv[i] = u; this.uv[i + 1] = v; return this; }
  setUv1() { return this; }
  setUv2() { return this; }
  setOverlay() { return this; }
  setLight() { return this; }
  setNormal(p, x, y, z) {
    const i = (this.count - 1) * 3;
    if (typeof p === 'number') { z = y; y = x; x = p; p = null; }
    _v3.set(x, y, z);
    if (p && p.n) _v3.applyMatrix3(p.n).normalize();
    this.nrm[i] = _v3.x; this.nrm[i + 1] = _v3.y; this.nrm[i + 2] = _v3.z;
    return this;
  }
  /** Full-format helper some code paths use. */
  addVertexFull(x, y, z, argb, u, v, overlay, light, nx, ny, nz) {
    this.addVertex(null, x, y, z).setColorARGB(argb).setUv(u, v).setNormal(nx, ny, nz);
  }
}

export class BufferSource {
  constructor() { this.consumers = new Map(); }
  getBuffer(type) {
    let c = this.consumers.get(type.key);
    if (!c) { c = new VertexConsumer(type); this.consumers.set(type.key, c); }
    return c;
  }
  reset() { for (const c of this.consumers.values()) c.reset(); }
}

// ------------------------------------------------------------------ textures
export class TextureBank {
  constructor() {
    this.map = new Map();
    this.resolver = null; // (resourceId) => url | null
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    white.needsUpdate = true;
    this.white = white;
  }
  get(id) {
    if (!id || id === WHITE) return this.white;
    let t = this.map.get(id);
    if (t) return t;
    t = new THREE.Texture();
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.userData.loaded = false;
    this.map.set(id, t);
    const url = this.resolver && this.resolver(id);
    if (url) {
      const img = new Image();
      img.onload = () => { t.image = img; t.needsUpdate = true; t.userData.loaded = true; t.userData.w = img.width; t.userData.h = img.height; };
      img.src = url;
    }
    return t;
  }
  clear() { for (const t of this.map.values()) t.dispose(); this.map.clear(); }
}

// ------------------------------------------------------------------ renderer
const VERT = /* glsl */`
attribute vec4 color; // position, normal and uv are declared by three.js
varying vec4 vColor;
varying vec2 vUv;
varying float vShade;
uniform float uLit;
void main() {
  vColor = color;
  vUv = uv;
  vec3 n = normalize(normal);
  vec3 L0 = normalize(vec3(0.2, 1.0, -0.7));
  vec3 L1 = normalize(vec3(-0.2, 1.0, 0.7));
  float d = max(0.0, dot(L0, n)) * 0.6 + max(0.0, dot(L1, n)) * 0.6;
  vShade = mix(1.0, min(1.0, d + 0.4), uLit);
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const FRAG = /* glsl */`
uniform sampler2D map;
uniform float uCutout;
uniform float uAmbient;
varying vec4 vColor;
varying vec2 vUv;
varying float vShade;
void main() {
  vec4 t = texture2D(map, vUv);
  vec4 c = t * vColor;
  if (c.a < uCutout) discard;
  c.rgb *= vShade * uAmbient;
  gl_FragColor = c;
}`;

/** Draws everything written into a BufferSource during a frame. */
export class McRenderer {
  constructor(scene, textures) {
    this.scene = scene;
    this.textures = textures;
    this.meshes = new Map();
    this.group = new THREE.Group();
    this.group.renderOrder = 15;
    scene.add(this.group);
    this.ambient = 1;
  }
  _mesh(type) {
    let m = this.meshes.get(type.key);
    if (m) return m;
    const geo = new THREE.BufferGeometry();
    const glow = type.kind === 'glow';
    const cut = type.kind === 'entityCutout';
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: this.textures.get(type.tex) },
        uCutout: { value: cut ? 0.1 : 0.004 },
        uLit: { value: type.kind === 'entityCutout' || type.kind === 'entityTranslucent' ? 1 : 0 },
        uAmbient: { value: 1 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: !cut,
      depthWrite: cut || type.kind === 'entityTranslucent',
      depthTest: true,
      side: THREE.DoubleSide,
      blending: glow ? THREE.CustomBlending : THREE.NormalBlending,
    });
    if (glow) {
      mat.blendSrc = THREE.SrcAlphaFactor;
      mat.blendDst = THREE.OneFactor;
      mat.blendEquation = THREE.AddEquation;
    }
    m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.renderOrder = cut ? 1 : type.kind === 'entityTranslucent' ? 2 : glow ? 4 : 3;
    m.userData.cap = 0;
    this.meshes.set(type.key, m);
    this.group.add(m);
    return m;
  }
  setAmbient(a) { this.ambient = a; }
  /** Upload the quads collected in `buffers` (QUADS mode: every 4 vertices form one quad). */
  flush(buffers) {
    const used = new Set();
    for (const c of buffers.consumers.values()) {
      const m = this._mesh(c.type);
      used.add(c.type.key);
      const n = c.count - (c.count % 4);
      const geo = m.geometry;
      m.material.uniforms.map.value = this.textures.get(c.type.tex);
      m.material.uniforms.uAmbient.value = c.type.kind === 'glow' ? 1 : Math.max(this.ambient, 0.35);
      if (n === 0) { m.visible = false; continue; }
      m.visible = true;
      if (m.userData.cap < n) {
        const cap = Math.max(256, 1 << Math.ceil(Math.log2(n)));
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
        const idx = new Uint32Array((cap / 4) * 6);
        for (let q = 0, i = 0; q < cap; q += 4) { idx[i++] = q; idx[i++] = q + 1; idx[i++] = q + 2; idx[i++] = q; idx[i++] = q + 2; idx[i++] = q + 3; }
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
        m.userData.cap = cap;
      }
      geo.attributes.position.array.set(c.pos.length > n * 3 ? c.pos.slice(0, n * 3) : c.pos);
      geo.attributes.color.array.set(c.col.length > n * 4 ? c.col.slice(0, n * 4) : c.col);
      geo.attributes.uv.array.set(c.uv.length > n * 2 ? c.uv.slice(0, n * 2) : c.uv);
      geo.attributes.normal.array.set(c.nrm.length > n * 3 ? c.nrm.slice(0, n * 3) : c.nrm);
      for (const k of ['position', 'color', 'uv', 'normal']) geo.attributes[k].needsUpdate = true;
      geo.setDrawRange(0, (n / 4) * 6);
    }
    for (const [k, m] of this.meshes) if (!used.has(k)) m.visible = false;
  }
  clear() { for (const m of this.meshes.values()) m.visible = false; }
}

// ------------------------------------------------------------------ model parts (ModelPart / Cube)
export class ModelPart {
  /** cubes: [{u, v, x, y, z, w, h, d, grow, mirror}] in model pixels; texture size tw×th. */
  constructor(cubes = [], pivot = [0, 0, 0], tw = 64, th = 64) {
    this.x = pivot[0]; this.y = pivot[1]; this.z = pivot[2];
    this.xRot = 0; this.yRot = 0; this.zRot = 0;
    this.xScale = 1; this.yScale = 1; this.zScale = 1;
    this.visible = true;
    this.children = {};
    this.polys = cubes.flatMap((c) => cubePolygons(c, tw, th));
    this.initial = { x: this.x, y: this.y, z: this.z };
  }
  translateAndRotate(ps) {
    ps.translate(this.x / 16, this.y / 16, this.z / 16);
    if (this.xRot !== 0 || this.yRot !== 0 || this.zRot !== 0) ps.mulPose(Quaternionf.rotationZYX(this.zRot, this.yRot, this.xRot));
    if (this.xScale !== 1 || this.yScale !== 1 || this.zScale !== 1) ps.scale(this.xScale, this.yScale, this.zScale);
  }
  copyFrom(o) { this.xRot = o.xRot; this.yRot = o.yRot; this.zRot = o.zRot; this.x = o.x; this.y = o.y; this.z = o.z; }
  render(ps, vc, light, overlay, argb = 0xffffffff) {
    if (!this.visible) return;
    ps.pushPose();
    this.translateAndRotate(ps);
    const pose = ps.last();
    const a = (argb >>> 24) & 255, r = (argb >>> 16) & 255, g = (argb >>> 8) & 255, b = argb & 255;
    for (const p of this.polys) {
      for (const vt of p.v) {
        vc.addVertex(pose, vt[0] / 16, vt[1] / 16, vt[2] / 16).setColor(r, g, b, a).setUv(vt[3], vt[4]).setNormal(pose, p.n[0], p.n[1], p.n[2]);
      }
    }
    for (const c of Object.values(this.children)) c.render(ps, vc, light, overlay, argb);
    ps.popPose();
  }
}

/** Vanilla ModelPart.Cube box-UV layout. */
function cubePolygons(c, tw, th) {
  const g = c.grow || 0;
  let x0 = c.x - g, y0 = c.y - g, z0 = c.z - g;
  let x1 = c.x + c.w + g, y1 = c.y + c.h + g, z1 = c.z + c.d + g;
  if (c.mirror) [x0, x1] = [x1, x0];
  const V = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const u = c.u, v = c.v, w = c.w, h = c.h, d = c.d;
  const f4 = u, f5 = u + d, f6 = u + d + w, f7 = u + d + w + w, f8 = u + d + w + d, f9 = u + d + w + d + w;
  const f10 = v, f11 = v + d, f12 = v + d + h;
  const faces = [
    { vi: [5, 4, 0, 1], uv: [f5, f10, f6, f11], n: [0, -1, 0] },
    { vi: [2, 3, 7, 6], uv: [f6, f11, f7, f10], n: [0, 1, 0] },
    { vi: [0, 4, 7, 3], uv: [f4, f11, f5, f12], n: [-1, 0, 0] },
    { vi: [1, 0, 3, 2], uv: [f5, f11, f6, f12], n: [0, 0, -1] },
    { vi: [5, 1, 2, 6], uv: [f6, f11, f8, f12], n: [1, 0, 0] },
    { vi: [4, 5, 6, 7], uv: [f8, f11, f9, f12], n: [0, 0, 1] },
  ];
  return faces.map((f) => {
    const [u1, v1, u2, v2] = f.uv;
    const uvs = [[u2, v1], [u1, v1], [u1, v2], [u2, v2]];
    let verts = f.vi.map((k, i) => [V[k][0], V[k][1], V[k][2], uvs[i][0] / tw, uvs[i][1] / th]);
    let n = f.n;
    if (c.mirror) { verts = verts.reverse(); n = [-n[0], n[1], n[2]]; }
    return { v: verts, n };
  });
}

/** Vanilla PlayerModel geometry (slim = Alex arms). Model space: pixels, y down, origin at the neck. */
export function createPlayerModel(slim = true) {
  const a = slim ? 3 : 4;
  const P = (cubes, pivot) => new ModelPart(cubes, pivot);
  const m = {
    head: P([{ u: 0, v: 0, x: -4, y: -8, z: -4, w: 8, h: 8, d: 8 }], [0, 0, 0]),
    hat: P([{ u: 32, v: 0, x: -4, y: -8, z: -4, w: 8, h: 8, d: 8, grow: 0.5 }], [0, 0, 0]),
    body: P([{ u: 16, v: 16, x: -4, y: 0, z: -2, w: 8, h: 12, d: 4 }], [0, 0, 0]),
    jacket: P([{ u: 16, v: 32, x: -4, y: 0, z: -2, w: 8, h: 12, d: 4, grow: 0.25 }], [0, 0, 0]),
    rightArm: P([{ u: 40, v: 16, x: -(a - 1), y: -2, z: -2, w: a, h: 12, d: 4 }], [-5, slim ? 2.5 : 2, 0]),
    rightSleeve: P([{ u: 40, v: 32, x: -(a - 1), y: -2, z: -2, w: a, h: 12, d: 4, grow: 0.25 }], [-5, slim ? 2.5 : 2, 0]),
    leftArm: P([{ u: 32, v: 48, x: -1, y: -2, z: -2, w: a, h: 12, d: 4 }], [5, slim ? 2.5 : 2, 0]),
    leftSleeve: P([{ u: 48, v: 48, x: -1, y: -2, z: -2, w: a, h: 12, d: 4, grow: 0.25 }], [5, slim ? 2.5 : 2, 0]),
    rightLeg: P([{ u: 0, v: 16, x: -2, y: 0, z: -2, w: 4, h: 12, d: 4 }], [-1.9, 12, 0]),
    rightPants: P([{ u: 0, v: 32, x: -2, y: 0, z: -2, w: 4, h: 12, d: 4, grow: 0.25 }], [-1.9, 12, 0]),
    leftLeg: P([{ u: 16, v: 48, x: -2, y: 0, z: -2, w: 4, h: 12, d: 4 }], [1.9, 12, 0]),
    leftPants: P([{ u: 0, v: 48, x: -2, y: 0, z: -2, w: 4, h: 12, d: 4, grow: 0.25 }], [1.9, 12, 0]),
  };
  m.parts = Object.values(m);
  m.renderToBuffer = (ps, vc, light, overlay, argb = 0xffffffff) => { for (const p of m.parts) p.render(ps, vc, light, overlay, argb); };
  return m;
}

// ------------------------------------------------------------------ simple hash helpers often found in VFX code
export function hash01(i) {
  let h = Math.imul(i | 0, 0x27d4eb2d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b | 0);
  h ^= h >>> 13;
  return (h & 0xffff) / 65535;
}
