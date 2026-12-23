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

/** A handful of meadow flowers: thin stems with open blossoms (petals take the instance colour). */
function flowerGeometry() {
  const rnd = seeded(9), pos: number[] = [], nor: number[] = [], col: number[] = [], petal: number[] = [];
  const tri = (p: number[][], c: number[], own: number) => {
    for (const q of p) { pos.push(...q); nor.push(0, 1, 0); col.push(...c); petal.push(own); }
  };
  for (let b = 0; b < 11; b++) {
    const a = rnd() * 6.283, r = Math.sqrt(rnd()) * 0.8, x = Math.cos(a) * r, z = Math.sin(a) * r, h = 0.15 + rnd() * 0.16, R = 0.03 + rnd() * 0.018, tx = (rnd() - 0.5) * 0.5, tz = (rnd() - 0.5) * 0.5;
    tri([[x - 0.004, 0, z], [x + 0.004, 0, z], [x, h, z]], [0.08, 0.16, 0.03], 0);
    const rim = (t: number, k: number) => [x + Math.cos(t) * R * k, h + 0.006 + (Math.cos(t) * tx + Math.sin(t) * tz) * R * k, z + Math.sin(t) * R * k];
    for (let i = 0; i < 6; i++) {
      const t = (i / 6) * 6.283, s = 0.85 + rnd() * 0.25;
      tri([[x, h, z], rim(t + 0.48, 1), rim(t - 0.48, 1)], [s, s, s], 1);
      tri([[x, h + 0.008, z], rim(t + 0.53, 0.36), rim(t - 0.53, 0.36)].map((q) => [q[0], q[1] + 0.004, q[2]]), [0.75, 0.42, 0.02], 0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('petal', new THREE.Float32BufferAttribute(petal, 1));
  return g;
}

/** Dandelions, daisies, poppies, bluebells, clover. */
const FLOWERS = [0xffc800, 0xffc800, 0xffffff, 0xffffff, 0xf0301c, 0x5a6cf0, 0xe070c0].map((h) => new THREE.Color(h));

export class GrassField {
  readonly mesh: THREE.InstancedMesh;
  private flowers: THREE.InstancedMesh;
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
    const f = m.clone();
    f.onBeforeCompile = (s, r) => {
      m.onBeforeCompile(s, r);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float petal;')
        .replace('#include <color_vertex>', 'vColor = vec4(color * mix(vec3(1.0), instanceColor.rgb, petal), 1.0);');
    };
    f.customProgramCacheKey = () => 'flower-field-v1';
    this.flowers = new THREE.InstancedMesh(flowerGeometry(), f, 900);
    this.flowers.setColorAt(0, new THREE.Color(1, 1, 1));
    this.flowers.count = 0;
    this.flowers.frustumCulled = false;
    this.flowers.receiveShadow = true;
    this.mesh.add(this.flowers);
  }

  /** Refills the field when the camera has moved a few metres (or `force`). */
  update(cam: THREE.Vector3, spots: Iterable<Float32Array>, force = false) {
    if (!force && Math.hypot(cam.x - this.at.x, cam.z - this.at.z) < 5) return;
    this.at.copy(cam);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color(), n = new THREE.Vector3();
    const tilt = new THREE.Quaternion();
    let k = 0, fk = 0;
    for (const list of spots) for (let i = 0; i < list.length && k < MAX; i += 2) {
      const x = list[i], z = list[i + 1], dx = x - cam.x, dz = z - cam.z;
      if (dx * dx + dz * dz > (RANGE + 5) ** 2) continue;
      const h = this.heights;
      n.set(h.sample(x - 1, z) - h.sample(x + 1, z), 2, h.sample(x, z - 1) - h.sample(x, z + 1)).normalize();
      const r = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1, r2 = (r * 7.31) % 1;
      q.setFromAxisAngle(up, r * 6.283).premultiply(tilt.setFromUnitVectors(up, n));
      this.mesh.setMatrixAt(k, m.compose(p.set(x, h.sample(x, z) - 0.01, z), q, s.set(1, 0.75 + r2 * 0.6, 1)));
      // Flowers grow in loose groups, each group mostly of one kind.
      const group = Math.sin(x * 0.11 + 1.3) * Math.sin(z * 0.13 + 0.4) + 0.5 * Math.sin(x * 0.31 - z * 0.27);
      if (group > -0.05 && r2 < 0.6 && fk < 900) {
        const kind = Math.floor(Math.abs(Math.sin(Math.floor(x / 9) * 127.1 + Math.floor(z / 9) * 311.7) * 43758.5) % 1 * FLOWERS.length);
        this.flowers.setMatrixAt(fk, m.scale(s.set(1, 1.25, 1)));
        this.flowers.setColorAt(fk++, FLOWERS[r > 0.8 ? 2 : kind]);
      }
      this.mesh.setColorAt(k++, c.setRGB(0.88 + r * 0.24, 0.9 + r2 * 0.16, 0.85 + r * 0.2));
    }
    this.mesh.count = k;
    this.flowers.count = fk;
    this.flowers.instanceMatrix.needsUpdate = true;
    if (this.flowers.instanceColor) this.flowers.instanceColor.needsUpdate = true;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
