// Dense grass around the camera (realistic graphics): patches of thin curved blades at the grass
// spots of the nearby chunks. The set follows the camera, blades shrink away at the edge.
import * as THREE from 'three';
import type { HeightField } from '../HeightField.ts';
import { timeUniform } from '../../render/materials.ts';
import { seeded } from '../../render/realism.ts';

const RANGE = 48, MAX = 4200, BLADES = 46;

function patchGeometry() {
  const rnd = seeded(3), pos: number[] = [], col: number[] = [], idx: number[] = [];
  for (let b = 0; b < BLADES; b++) {
    const a = rnd() * 6.283, r = Math.sqrt(rnd()) * 0.95, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = 0.07 + rnd() * rnd() * 0.17, d = rnd() * 6.283, lean = h * (0.25 + rnd() * 0.6), w = 0.005 + rnd() * 0.005;
    const sx = -Math.sin(d) * w, sz = Math.cos(d) * w, lx = Math.cos(d) * lean, lz = Math.sin(d) * lean;
    const k = pos.length / 3;
    pos.push(x - sx, 0, z - sz, x + sx, 0, z + sz, x - sx * 0.8 + lx * 0.35, h * 0.6, z - sz * 0.8 + lz * 0.35, x + sx * 0.8 + lx * 0.35, h * 0.6, z + sz * 0.8 + lz * 0.35, x + lx, h, z + lz);
    idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3, k + 2, k + 3, k + 4);
    const dry = rnd() < 0.1, t = 0.8 + rnd() * 0.4;
    const tip = dry ? [0.42 * t, 0.36 * t, 0.17 * t] : [0.2 * t, 0.27 * t, 0.075 * t];
    for (const s of [0.4, 0.4, 0.8, 0.8, 1.15]) col.push(tip[0] * s, tip[1] * s, tip[2] * s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex(idx);
  return g;
}

export class GrassField {
  readonly mesh: THREE.InstancedMesh;
  private at = new THREE.Vector3(1e9, 0, 0);

  constructor(private heights: HeightField) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide });
    m.onBeforeCompile = (s) => {
      s.uniforms.uTime = timeUniform;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 wp = instanceMatrix[3].xyz;
        float edge = 1.0 - smoothstep(${(RANGE * 0.6).toFixed(1)}, ${RANGE.toFixed(1)}, distance(wp.xz, cameraPosition.xz));
        float gust = sin(uTime * 1.5 + wp.x * 0.3 + wp.z * 0.2) * 0.6 + sin(uTime * 3.3 + position.x * 5.0 + wp.x) * 0.3;
        transformed.xz += vec2(0.9, 0.5) * gust * position.y * position.y * 0.9;
        transformed.y *= edge;`);
      // Blades are lit like the ground they grow from, on both sides.
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
    };
    m.customProgramCacheKey = () => 'grass-field-v1';
    this.mesh = new THREE.InstancedMesh(patchGeometry(), m, MAX);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }

  /** Refills the field when the camera has moved a few metres (or `force`). */
  update(cam: THREE.Vector3, spots: Iterable<Float32Array>, force = false) {
    if (!force && Math.hypot(cam.x - this.at.x, cam.z - this.at.z) < 5) return;
    this.at.copy(cam);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color(), n = new THREE.Vector3();
    const tilt = new THREE.Quaternion();
    let k = 0;
    for (const list of spots) for (let i = 0; i < list.length && k < MAX; i += 2) {
      const x = list[i], z = list[i + 1], dx = x - cam.x, dz = z - cam.z;
      if (dx * dx + dz * dz > (RANGE + 5) ** 2) continue;
      const h = this.heights;
      n.set(h.sample(x - 1, z) - h.sample(x + 1, z), 2, h.sample(x, z - 1) - h.sample(x, z + 1)).normalize();
      const r = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1, r2 = (r * 7.31) % 1;
      q.setFromAxisAngle(up, r * 6.283).premultiply(tilt.setFromUnitVectors(up, n));
      this.mesh.setMatrixAt(k, m.compose(p.set(x, h.sample(x, z) - 0.01, z), q, s.set(1, 0.75 + r2 * 0.6, 1)));
      this.mesh.setColorAt(k++, c.setRGB(0.88 + r * 0.24, 0.9 + r2 * 0.16, 0.85 + r * 0.2));
    }
    this.mesh.count = k;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
