// three.js stage: Minecraft-scale world (1 unit = 1 block), sky/ground presets,
// a player-sized reference figure and camera presets (incl. first person).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export const PLAYER_POS = new THREE.Vector3(0.5, 0, 0.5);
export const EYE_HEIGHT = 1.62;
const GROUND_SIZE = 41;

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pixelTexture(size, paint) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  paint(g, size);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function noiseFill(g, size, palette, seed) {
  const r = rng(seed);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    g.fillStyle = palette[Math.floor(r() * palette.length)];
    g.fillRect(x, y, 1, 1);
  }
}

const GROUND_STYLES = {
  grass: {
    top: ['#5b8f37', '#649d3c', '#6ea644', '#548532', '#77ae4a', '#5f963a'],
    side: ['#7a553a', '#8a6245', '#6b4a31', '#93694a', '#81593d'],
    sideTop: ['#5b8f37', '#649d3c', '#548532'],
  },
  stone: {
    top: ['#7d7d7d', '#858585', '#747474', '#8d8d8d', '#6f6f6f', '#7a7a7a'],
    side: ['#6c6c6c', '#757575', '#666666', '#7c7c7c'],
  },
  dark: {
    top: ['#1b222c', '#1d2530', '#19202a', '#1f2833'],
    side: ['#151b23', '#171e27', '#131820'],
  },
};

const SKIES = {
  day: { top: '#6f9fff', bottom: '#c3dbff', fog: '#b9d3f6', ambient: 1.0, stars: false },
  sunset: { top: '#2e3f7d', bottom: '#f2a065', fog: '#c98a6a', ambient: 0.78, stars: false },
  night: { top: '#03050c', bottom: '#111d36', fog: '#0d1629', ambient: 0.32, stars: true },
  black: { top: '#000000', bottom: '#05070a', fog: '#000000', ambient: 0.5, stars: false },
  green: { top: '#00b140', bottom: '#00b140', fog: '#00b140', ambient: 1.0, stars: false, noFog: true },
};

export class Viewport {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.03, 600);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.maxDistance = 90;
    this.controls.minDistance = 0.4;
    this.controls.autoRotateSpeed = 1.2;
    this.controls.target.set(PLAYER_POS.x, 1.1, PLAYER_POS.z);

    this.ambient = 1;
    this.playerYaw = 0;
    this.playerPitch = 0;
    this.cameraMode = 'default';
    this.figureVisible = true;
    this.shake = 0;
    this.onUpdate = null;
    this.onAmbientChange = null;
    this._tween = null;

    const hemi = new THREE.HemisphereLight(0xffffff, 0x556070, 0.85);
    const sun = new THREE.DirectionalLight(0xffffff, 0.55);
    sun.position.set(3, 6, 2);
    this.lights = { hemi, sun };
    this.scene.add(hemi, sun);

    this._buildGround();
    this._buildFigure();
    this._buildStars();
    this.axes = new THREE.AxesHelper(2.5);
    this.axes.position.set(PLAYER_POS.x, 0.01, PLAYER_POS.z);
    this.axes.visible = false;
    this.scene.add(this.axes);

    this.shift = { x: 0, y: 0 };
    this._resize = () => {
      const w = container.clientWidth || 1, h = container.clientHeight || 1;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this._applyShift();
    };
    new ResizeObserver(this._resize).observe(container);
    this._resize();

    this.setSky('day');
    this.setGround('grass');
    this.setPlayerRotation(0, 0);
    this.setCameraPreset('default', true);

    this.clock = new THREE.Clock();
    const loop = () => {
      this._raf = requestAnimationFrame(loop);
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this._stepTween(dt);
      this.controls.update();
      if (this.onUpdate) this.onUpdate(dt);
      // camera shake (ClientShake from mods): offset only for this frame's render
      const s = this.shake;
      let ox = 0, oy = 0, oz = 0;
      if (s > 0.002) {
        const t = performance.now() / 1000;
        const k = Math.min(0.35, s * 0.28);
        ox = (Math.sin(t * 61) + Math.sin(t * 37)) * 0.5 * k;
        oy = (Math.sin(t * 53) + Math.sin(t * 29)) * 0.5 * k;
        oz = (Math.sin(t * 47) + Math.sin(t * 31)) * 0.5 * k;
        this.camera.position.x += ox; this.camera.position.y += oy; this.camera.position.z += oz;
        this.shake *= Math.exp(-dt * 5);
      }
      this.renderer.render(this.scene, this.camera);
      if (ox || oy || oz) { this.camera.position.x -= ox; this.camera.position.y -= oy; this.camera.position.z -= oz; }
    };
    loop();
  }

  // ---------- world ----------
  _buildGround() {
    const geo = new THREE.BoxGeometry(GROUND_SIZE, 1, GROUND_SIZE);
    this.groundMats = [0.62, 0.62, 1.0, 0.5, 0.82, 0.82].map((shade) => {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(shade, shade, shade) });
      m.userData.shade = shade;
      return m;
    });
    this.ground = new THREE.Mesh(geo, this.groundMats);
    this.ground.position.set(0.5, -0.5, 0.5);
    this.scene.add(this.ground);
    this.grid = new THREE.GridHelper(GROUND_SIZE, GROUND_SIZE, 0x3a4758, 0x26303d);
    this.grid.position.set(0.5, 0.002, 0.5);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.9;
    this.scene.add(this.grid);
  }

  setGround(style) {
    this.groundStyle = style;
    if (style === 'none') {
      this.ground.visible = false;
      this.grid.visible = false;
      return;
    }
    const s = GROUND_STYLES[style] || GROUND_STYLES.grass;
    const top = pixelTexture(16, (g, n) => noiseFill(g, n, s.top, 7));
    top.repeat.set(GROUND_SIZE, GROUND_SIZE);
    const side = pixelTexture(16, (g, n) => {
      noiseFill(g, n, s.side, 11);
      if (s.sideTop) {
        const r = rng(3);
        for (let x = 0; x < n; x++) {
          const depth = 2 + Math.floor(r() * 3);
          for (let y = 0; y < depth; y++) { g.fillStyle = s.sideTop[Math.floor(r() * s.sideTop.length)]; g.fillRect(x, y, 1, 1); }
        }
      }
    });
    side.repeat.set(GROUND_SIZE, 1);
    this.groundMats.forEach((m, i) => {
      if (m.map) m.map.dispose();
      m.map = i === 2 ? top : i === 3 ? side.clone() : side;
      m.map.needsUpdate = true;
      m.needsUpdate = true;
    });
    this.ground.visible = true;
    this.grid.visible = style === 'dark';
    this._applyAmbient();
  }

  _buildFigure() {
    const px = 1.8 / 32;
    const g = new THREE.Group();
    const mk = (w, h, d, x, y, z, color) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w * px, h * px, d * px), new THREE.MeshLambertMaterial({ color }));
      m.position.set(x * px, y * px, z * px);
      g.add(m);
      return m;
    };
    mk(4, 12, 4, -2, 6, 0, 0x4f6478);
    mk(4, 12, 4, 2, 6, 0, 0x4f6478);
    mk(8, 12, 4, 0, 18, 0, 0x6f8aa3);
    mk(4, 12, 4, -6, 18, 0, 0x7f9ab3);
    mk(4, 12, 4, 6, 18, 0, 0x7f9ab3);
    const head = new THREE.Group();
    head.position.set(0, 24 * px, 0);
    const headBox = new THREE.Mesh(new THREE.BoxGeometry(8 * px, 8 * px, 8 * px), new THREE.MeshLambertMaterial({ color: 0xc9d3dd }));
    headBox.position.y = 4 * px;
    const visor = new THREE.Mesh(new THREE.BoxGeometry(6 * px, 1.6 * px, 0.6 * px), new THREE.MeshBasicMaterial({ color: 0x1b2330 }));
    visor.position.set(0, 4.6 * px, 4.1 * px);
    head.add(headBox, visor);
    g.add(head);
    this.figureHead = head;

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.35); arrowShape.lineTo(0.22, 0); arrowShape.lineTo(-0.22, 0); arrowShape.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape), new THREE.MeshBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }));
    arrow.rotation.x = Math.PI / 2;
    arrow.position.set(0, 0.012, 0.75);
    arrow.scale.set(1, -1, 1);
    g.add(arrow);

    g.position.copy(PLAYER_POS);
    this.figure = g;
    this.scene.add(g);
  }

  _buildStars() {
    const r = rng(42);
    const pos = [];
    for (let i = 0; i < 700; i++) {
      const theta = r() * Math.PI * 2, phi = Math.acos(r() * 0.95);
      pos.push(Math.sin(phi) * Math.cos(theta) * 250, Math.cos(phi) * 250, Math.sin(phi) * Math.sin(theta) * 250);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.stars = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85 }));
    this.scene.add(this.stars);
  }

  setSky(name) {
    const s = SKIES[name] || SKIES.day;
    this.skyName = name;
    const c = document.createElement('canvas');
    c.width = 2; c.height = 256;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, s.top); grad.addColorStop(1, s.bottom);
    g.fillStyle = grad; g.fillRect(0, 0, 2, 256);
    if (this.scene.background && this.scene.background.dispose) this.scene.background.dispose();
    this.scene.background = new THREE.CanvasTexture(c);
    this.scene.fog = s.noFog ? null : new THREE.Fog(new THREE.Color(s.fog), 26, 70);
    this.stars.visible = !!s.stars;
    this.ambient = s.ambient;
    this._applyAmbient();
  }

  _applyAmbient() {
    const a = this.ambient;
    for (const m of this.groundMats) {
      const shade = m.userData.shade * a;
      m.color.setRGB(shade, shade, shade);
    }
    this.lights.hemi.intensity = 0.85 * a;
    this.lights.sun.intensity = 0.55 * a;
    if (this.onAmbientChange) this.onAmbientChange(a);
  }

  addShake(strength) { this.shake = Math.min(1.5, this.shake + (strength || 0)); }

  setFigureVisible(v) { this.figureVisible = v; this.figure.visible = v && this.cameraMode !== 'fp'; }
  setAxesVisible(v) { this.axes.visible = v; }
  setAutoRotate(v) { this.controls.autoRotate = v; }

  setPlayerRotation(yaw, pitch) {
    this.playerYaw = yaw; this.playerPitch = pitch;
    this.figure.rotation.y = -THREE.MathUtils.degToRad(yaw);
    this.figureHead.rotation.x = THREE.MathUtils.degToRad(pitch);
    if (this.cameraMode === 'fp') this.setCameraPreset('fp', true);
  }

  /** Keep the subject centred in the part of the canvas not covered by panels (px). */
  setViewShift(x, y) {
    this.shift = { x, y };
    this._applyShift();
  }

  _applyShift() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    const { x, y } = this.shift;
    if (x || y) this.camera.setViewOffset(w, h, -x, y, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  // ---------- camera ----------
  _basis() {
    const y = THREE.MathUtils.degToRad(this.playerYaw);
    const f = new THREE.Vector3(-Math.sin(y), 0, Math.cos(y));
    const r = new THREE.Vector3(-Math.cos(y), 0, -Math.sin(y));
    return { f, r };
  }

  setCameraPreset(name, instant = false) {
    const { f, r } = this._basis();
    const P = PLAYER_POS;
    let pos, target;
    const fp = name === 'fp';
    switch (name) {
      case 'front': pos = P.clone().addScaledVector(f, 6).add(new THREE.Vector3(0, 1.5, 0)); target = P.clone().add(new THREE.Vector3(0, 1.2, 0)); break;
      case 'side': pos = P.clone().addScaledVector(r, 6.5).addScaledVector(f, 1).add(new THREE.Vector3(0, 1.5, 0)); target = P.clone().addScaledVector(f, 1).add(new THREE.Vector3(0, 1.2, 0)); break;
      case 'back': pos = P.clone().addScaledVector(f, -4.5).add(new THREE.Vector3(0, 2.6, 0)); target = P.clone().addScaledVector(f, 2.5).add(new THREE.Vector3(0, 1.2, 0)); break;
      case 'top': pos = P.clone().add(new THREE.Vector3(0, 13, 0)).addScaledVector(f, -0.01); target = P.clone(); break;
      case 'fp': {
        const eye = P.clone().add(new THREE.Vector3(0, EYE_HEIGHT, 0));
        const yaw = THREE.MathUtils.degToRad(this.playerYaw), pitch = THREE.MathUtils.degToRad(this.playerPitch);
        const dir = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
        pos = eye; target = eye.clone().addScaledVector(dir, 0.08);
        break;
      }
      default: {
        // Over-the-shoulder 3/4 view: player in the foreground, the space in front of them mid-frame.
        const k = this.camera.aspect < 0.8 ? 1.2 : 1;
        target = P.clone().addScaledVector(f, this.camera.aspect < 0.8 ? 1.0 : 2.4).add(new THREE.Vector3(0, 0.6, 0));
        pos = P.clone().addScaledVector(f, -4.2 * k).addScaledVector(r, 4.6 * k).add(new THREE.Vector3(0, 4.2 * k, 0));
      }
    }
    this.cameraMode = name;
    this.controls.enableZoom = !fp;
    this.controls.enablePan = !fp;
    this.controls.minDistance = fp ? 0.01 : 0.4;
    this.camera.fov = 70;
    this._applyShift();
    this.figure.visible = this.figureVisible && !fp;
    if (instant) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this._tween = null;
    } else {
      this._tween = { t: 0, p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos, t1: target };
    }
  }

  /** Re-aim the orbit at a point, keeping the current viewing direction (used to frame mod bosses). */
  focus(p, dist, instant = false) {
    const dir = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(1, 0.6, 1);
    dir.normalize();
    if (dir.y < 0.25) { dir.y = 0.35; dir.normalize(); }
    const target = new THREE.Vector3(p.x, p.y, p.z);
    const pos = target.clone().addScaledVector(dir, dist);
    if (instant) { this.camera.position.copy(pos); this.controls.target.copy(target); this._tween = null; return; }
    this._tween = { t: 0, p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos, t1: target };
  }

  _stepTween(dt) {
    const tw = this._tween;
    if (!tw) return;
    tw.t = Math.min(1, tw.t + dt / 0.45);
    const k = tw.t < 0.5 ? 2 * tw.t * tw.t : 1 - Math.pow(-2 * tw.t + 2, 2) / 2;
    this.camera.position.lerpVectors(tw.p0, tw.p1, k);
    this.controls.target.lerpVectors(tw.t0, tw.t1, k);
    if (tw.t >= 1) this._tween = null;
  }

  // ---------- capture ----------
  screenshotBlob() {
    this.renderer.render(this.scene, this.camera);
    return new Promise((resolve) => this.renderer.domElement.toBlob(resolve, 'image/png'));
  }

  startRecording() {
    const canvas = this.renderer.domElement;
    if (!canvas.captureStream || typeof MediaRecorder === 'undefined') throw new Error('이 브라우저는 화면 녹화를 지원하지 않습니다.');
    const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
    const stream = canvas.captureStream(60);
    const rec = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 12_000_000 } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((resolve) => {
      rec.onstop = () => {
        const type = rec.mimeType || mimeType || 'video/webm';
        resolve({ blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm' });
      };
    });
    rec.start(250);
    return { stop: () => { rec.stop(); stream.getTracks().forEach((t) => t.stop()); return done; } };
  }
}
