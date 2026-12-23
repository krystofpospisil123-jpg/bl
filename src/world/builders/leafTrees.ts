// Realistic trees (graphics preview): crowns built from leaf cards, unit height 1.
// Level 0 is for nearby trees, level 1 is three crossed pictures of the whole tree.
import * as THREE from 'three';
import { seeded } from '../../render/realism.ts';

class Builder {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; col: number[] = [];
  /** Quad from centre c with half axes a, b; atlas rectangle [u0, v0, u1, v1] (v from the top row). */
  quad(c: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, r: number[], normalOf: (p: THREE.Vector3) => THREE.Vector3, shade: (p: THREE.Vector3) => number) {
    const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => ({ p: c.clone().addScaledVector(a, s).addScaledVector(b, t), u: s < 0 ? r[0] : r[2], v: t < 0 ? r[3] : r[1] }));
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const q = P[i], n = normalOf(q.p), k = shade(q.p);
      this.pos.push(q.p.x, q.p.y, q.p.z);
      this.nor.push(n.x, n.y, n.z);
      this.uv.push(q.u, q.v);
      this.col.push(k, k, k);
    }
  }
  limb(from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number, seg = 7) {
    const g = new THREE.CylinderGeometry(r1, r0, from.distanceTo(to), seg, 1, true).toNonIndexed();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    g.applyQuaternion(q).translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    const uv = g.attributes.uv;
    this.pos.push(...g.attributes.position.array);
    this.nor.push(...g.attributes.normal.array);
    for (let i = 0; i < uv.count; i++) {
      this.uv.push(0.77 + uv.getX(i) * 0.21, 0.52 + uv.getY(i) * 0.46);
      this.col.push(1, 1, 1);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

const TWIG = [0, 0, 0.5, 0.5], SPRUCE = [0.5, 0, 1, 0.5], CROWN = [0, 0.5, 0.5, 1], SPRUCE_FAR = [0.5, 0.5, 0.75, 1];
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Leafy bush about 1.8 m wide, standing on the ground. */
export function makeLeafShrub() {
  const rnd = seeded(41), b = new Builder(), n = 34;
  const nor = (p: THREE.Vector3) => p.clone().add(V(0, 0.25, 0)).normalize();
  for (let i = 0; i < n; i++) {
    const u = 0.98 - (i / n) * 1.0, a = i * 2.39996, s = Math.sqrt(Math.max(0, 1 - u * u));
    const out = V(Math.cos(a) * s, u, Math.sin(a) * s), k = 0.72 + rnd() * 0.2;
    const c = V(out.x * 0.82 * k, 0.32 + out.y * 0.62 * k, out.z * 0.7 * k);
    const x = V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).cross(out).normalize();
    const y = out.clone().multiplyScalar(0.5).add(V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5)).cross(x).normalize();
    const size = 0.3 + rnd() * 0.08;
    b.quad(c, x.multiplyScalar(size), y.multiplyScalar(size), TWIG, nor, (p) => THREE.MathUtils.clamp(0.55 + p.y * 0.5, 0.5, 1.05));
  }
  return b.build();
}

export function makeLeafGeometries() {
  const rnd = seeded(77);
  // ---- Broadleaf: trunk, five limbs, leaf cards on the shell of several lobes.
  const mid = V(0, 0.62, 0);
  const round = (p: THREE.Vector3) => p.clone().sub(mid).multiply(V(1, 0.9, 1)).add(V(0, 0.12, 0)).normalize();
  const depthShade = (p: THREE.Vector3) => {
    const r = Math.hypot(p.x / 0.36, (p.y - 0.62) / 0.38, p.z / 0.36);
    return THREE.MathUtils.clamp(0.5 + 0.55 * r * r, 0.5, 1.08) * (0.82 + 0.3 * THREE.MathUtils.clamp((p.y - 0.3) / 0.6, 0, 1));
  };
  const d0 = new Builder();
  d0.limb(V(0, 0, 0), V(0.01, 0.42, 0), 0.03, 0.02);
  const lobes = [{ c: V(0, 0.76, 0), r: 0.2 }];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rnd() * 0.6, c = V(Math.cos(a) * 0.19, 0.5 + rnd() * 0.2, Math.sin(a) * 0.19);
    lobes.push({ c, r: 0.14 + rnd() * 0.05 });
    d0.limb(V(0.005, 0.3 + rnd() * 0.12, 0), c, 0.012, 0.004, 4);
  }
  for (const [k, o] of lobes.entries()) {
    const n = k ? 13 : 20;
    for (let i = 0; i < n; i++) {
      const u = 1 - (2 * (i + 0.5)) / n, a = i * 2.39996 + k, s = Math.sqrt(1 - u * u);
      const out = V(Math.cos(a) * s, u, Math.sin(a) * s);
      const c = o.c.clone().addScaledVector(out, o.r * (0.6 + rnd() * 0.35));
      const x = V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).cross(out).normalize();
      const y = out.clone().multiplyScalar(0.45).add(V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5)).cross(x).normalize();
      const size = 0.085 + rnd() * 0.035;
      d0.quad(c, x.multiplyScalar(size), y.multiplyScalar(size), TWIG, round, depthShade);
    }
  }
  const d1 = new Builder();
  d1.limb(V(0, 0, 0), V(0, 0.4, 0), 0.028, 0.02, 3);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    d1.quad(V(0, 0.62, 0), V(Math.cos(a) * 0.39, 0, Math.sin(a) * 0.39), V(0, 0.4, 0), CROWN, round, () => 0.95);
  }
  // ---- Spruce: whorls of drooping branches.
  const cone = (p: THREE.Vector3) => V(p.x, 0.12 + Math.hypot(p.x, p.z) * 0.6, p.z).normalize();
  const c0 = new Builder();
  c0.limb(V(0, 0, 0), V(0, 0.96, 0), 0.022, 0.004, 6);
  const whorls = 17;
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1), y = 0.14 + t * 0.78, len = 0.225 * (1 - t) + 0.035, n = w > 13 ? 5 : 9;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + w * 1.3 + rnd() * 0.3, droop = 0.38 - t * 0.75;
      const dir = V(Math.cos(a), -droop, Math.sin(a)).normalize(), side = V(-Math.sin(a), (rnd() - 0.5) * 0.7, Math.cos(a)).normalize();
      c0.quad(V(0, y, 0).addScaledVector(dir, len * 0.5), side.multiplyScalar(len * 0.6), dir.clone().multiplyScalar(len * 0.52), SPRUCE, cone,
        (p) => 0.62 + 0.55 * Math.min(1, Math.hypot(p.x, p.z) / (len + 0.01)));
    }
  }
  // Treetop.
  for (let i = 0; i < 2; i++) c0.quad(V(0, 0.95, 0), i ? V(0.035, 0, 0) : V(0, 0, 0.035), V(0, 0.07, 0), SPRUCE, cone, () => 1.1);
  const c1 = new Builder();
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    c1.quad(V(0, 0.52, 0), V(Math.cos(a) * 0.24, 0, Math.sin(a) * 0.24), V(0, 0.5, 0), SPRUCE_FAR, cone, () => 1);
  }
  return { deciduous: [d0.build(), d1.build()], conifer: [c0.build(), c1.build()] };
}
