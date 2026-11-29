// GPU billboards for Java particles: one instanced draw call, camera-facing quads like the game
// (quads face the camera's rotation, not its position), sub-tick interpolation, and an
// ambient-light uniform so non-emissive particles dim at night while fullbright ones glow.
import * as THREE from 'three';

const VERT = /* glsl */`
attribute vec3 iPos;
attribute vec4 iColor;
attribute vec4 iUV;
attribute vec3 iMisc; // size, roll, lit
uniform float uAmbient;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
  float c = cos(iMisc.y), s = sin(iMisc.y);
  vec2 p = position.xy;
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  mv.xy += p * iMisc.x;
  gl_Position = projectionMatrix * mv;
  vUv = mix(iUV.xy, iUV.zw, uv);
  float light = mix(uAmbient, 1.0, iMisc.z);
  vColor = vec4(iColor.rgb * light, iColor.a);
}`;

const FRAG = /* glsl */`
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 c = texture2D(map, vUv) * vColor;
  if (c.a < 0.1) discard;
  gl_FragColor = c;
}`;

export class ParticleRenderer {
  constructor(scene, atlas, capacity = 30000) {
    this.atlas = atlas;
    this.capacity = capacity;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const mk = (n) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.aPos = mk(3); this.aColor = mk(4); this.aUV = mk(4); this.aMisc = mk(3);
    geo.setAttribute('iPos', this.aPos);
    geo.setAttribute('iColor', this.aColor);
    geo.setAttribute('iUV', this.aUV);
    geo.setAttribute('iMisc', this.aMisc);
    geo.instanceCount = 0;
    this.geo = geo;
    this.material = new THREE.ShaderMaterial({
      uniforms: { map: { value: atlas.texture }, uAmbient: { value: 1 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    scene.add(this.mesh);
  }

  setAmbient(a) { this.material.uniforms.uAmbient.value = a; }

  update(particles, pt) {
    const P = this.aPos.array, C = this.aColor.array, U = this.aUV.array, M = this.aMisc.array;
    let n = 0;
    for (let i = 0; i < particles.length && n < this.capacity; i++) {
      const p = particles[i];
      if (p.dead || p.invisible) continue;
      const size = p.size(pt);
      if (!(size > 0)) continue;
      const col = p.color(pt);
      if (col[3] <= 0.01) continue;
      const j3 = n * 3, j4 = n * 4;
      P[j3] = p.xo + (p.x - p.xo) * pt;
      P[j3 + 1] = p.yo + (p.y - p.yo) * pt;
      P[j3 + 2] = p.zo + (p.z - p.zo) * pt;
      C[j4] = col[0]; C[j4 + 1] = col[1]; C[j4 + 2] = col[2]; C[j4 + 3] = col[3];
      let uv = this.atlas.uv(p.sprite);
      if (p.uvJitter) {
        if (!p._uv) {
          const w = (uv[2] - uv[0]) / 4, h = (uv[3] - uv[1]) / 4;
          const ox = Math.floor(Math.random() * 3) * w, oy = Math.floor(Math.random() * 3) * h;
          p._uv = [uv[0] + ox, uv[1] + oy, uv[0] + ox + w, uv[1] + oy + h];
        }
        uv = p._uv;
      }
      U[j4] = uv[0]; U[j4 + 1] = uv[1]; U[j4 + 2] = uv[2]; U[j4 + 3] = uv[3];
      M[j3] = size;
      M[j3 + 1] = p.oRoll + (p.roll - p.oRoll) * pt;
      M[j3 + 2] = p.lit;
      n++;
    }
    this.geo.instanceCount = n;
    if (n) {
      for (const a of [this.aPos, this.aColor, this.aUV, this.aMisc]) {
        a.updateRange.offset = 0;
        a.updateRange.count = n * a.itemSize;
        a.needsUpdate = true;
      }
    }
    return n;
  }
}
