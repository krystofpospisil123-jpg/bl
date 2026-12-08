// 3D grass tufts on meadows and lawns near the viewer (LOD 0 chunks only). Each tuft is a few
// tapered blades; one instanced mesh per chunk, swaying in the wind in the vertex shader.
import * as THREE from 'three';
import type { HeightField } from '../HeightField.ts';
import { timeUniform } from '../../render/materials.ts';

let geometry: THREE.BufferGeometry | null = null;
let material: THREE.MeshStandardMaterial | null = null;

function tuftGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [];
  const blades = 9;
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + i * 0.7;
    const r = 0.04 + (i % 4) * 0.07;
    const bx = Math.cos(a) * r, bz = Math.sin(a) * r;
    const h = 0.28 + ((i * 37) % 10) / 10 * 0.32;
    const lean = 0.12 + (i % 2) * 0.08;
    const w = 0.045;
    const px = -Math.sin(a) * w, pz = Math.cos(a) * w;
    const tx = bx + Math.cos(a) * lean, tz = bz + Math.sin(a) * lean;
    pos.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, tx, h, tz);
    const dark = [0.16, 0.26, 0.09], light = [0.38, 0.52, 0.2];
    col.push(...dark, ...dark, ...light);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  // Blades point up for lighting (flat blades look dark from behind otherwise).
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  return g;
}

function grassMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wp = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sway = sin(uTime * 1.7 + wp.x * 0.35 + wp.z * 0.21) * 0.6 + sin(uTime * 3.1 + wp.x * 1.3) * 0.25;
        transformed.x += sway * 0.12 * position.y * position.y * 4.0;
        transformed.z += sway * 0.06 * position.y * position.y * 4.0;`);
  };
  m.customProgramCacheKey = () => 'grass-v1';
  return m;
}

/** Instanced tufts at the given spots (flat [x, z, ...]); null when there are none. */
export function buildGrass(spots: Float32Array, heights: HeightField): THREE.InstancedMesh | null {
  const n = spots.length / 2;
  if (!n) return null;
  geometry ??= tuftGeometry();
  material ??= grassMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const x = spots[i * 2], z = spots[i * 2 + 1];
    const r = Math.abs(Math.sin(x * 12.9898 + z * 78.233)) * 43758.5453 % 1;
    const s = 0.85 + r * 0.55;
    m.compose(p.set(x, heights.sample(x, z) - 0.03, z), q.setFromAxisAngle(up, r * 6.28), sc.set(s, s * (0.8 + r * 0.5), s));
    mesh.setMatrixAt(i, m);
    // A little colour variety: yellower and bluer tufts.
    c.setRGB(0.85 + r * 0.3, 0.9 + (1 - r) * 0.2, 0.75 + r * 0.2);
    mesh.setColorAt(i, c);
  }
  mesh.computeBoundingSphere();
  mesh.receiveShadow = true;
  return mesh;
}
