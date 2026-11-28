// Water surfaces (river ribbons, ponds) and bridge decks for one chunk.
import * as THREE from 'three';
import type { ChunkData, Polyline } from '../format.ts';
import type { HeightField } from '../HeightField.ts';

interface Rect { minX: number; minZ: number; maxX: number; maxZ: number }

const inRect = (x: number, z: number, r: Rect) => x >= r.minX && x < r.maxX && z >= r.minZ && z < r.maxZ;

/**
 * Walks a polyline in short steps and calls `emit` for every sub-segment whose midpoint
 * lies in this chunk (polylines are duplicated in neighbouring chunks).
 */
function walk(pl: Polyline, rect: Rect, maxStep: number, emit: (ax: number, az: number, bx: number, bz: number, ta: number, tb: number, seg: number) => void) {
  const p = pl.pts;
  for (let i = 0; i + 2 < p.length; i += 2) {
    const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
    const len = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(1, Math.ceil(len / maxStep));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps, t1 = (s + 1) / steps;
      const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0;
      const x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
      if (inRect((x0 + x1) / 2, (z0 + z1) / 2, rect)) emit(x0, z0, x1, z1, t0, t1, i / 2);
    }
  }
}

/** Roads that run on the ground (not bridges or tunnels): water must never cover them. */
function groundRoads(data: ChunkData) {
  const out: { pts: number[]; r: number; b: [number, number, number, number] }[] = [];
  for (const rd of data.roads) {
    if (rd.bridge || rd.tunnel || /^(footway|path|steps|cycleway|pedestrian|bridleway|platform)$/.test(rd.kind)) continue;
    const r = rd.w / 2 + 2.5;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < rd.pts.length; i += 2) { a = Math.min(a, rd.pts[i]); c = Math.max(c, rd.pts[i]); b = Math.min(b, rd.pts[i + 1]); d = Math.max(d, rd.pts[i + 1]); }
    out.push({ pts: rd.pts, r, b: [a - r, b - r, c + r, d + r] });
  }
  return out;
}

export function buildWaterGeometry(data: ChunkData, rect: Rect, heights: HeightField): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const roads = groundRoads(data);
  const onRoad = (x: number, z: number, extra = 0): boolean => {
    for (const rd of roads) {
      if (x < rd.b[0] - extra || x > rd.b[2] + extra || z < rd.b[1] - extra || z > rd.b[3] + extra) continue;
      const p = rd.pts, lim = rd.r + extra;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (z - p[i + 1]) * dz) / l2));
        if (Math.hypot(p[i] + dx * t - x, p[i + 1] + dz * t - z) < lim) return true;
      }
    }
    return false;
  };
  const quad = (ax: number, az: number, bx: number, bz: number, w: number, ya: number, yb: number) => {
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    // Extend slightly along the direction so consecutive pieces overlap without gaps.
    const ex = (dx / len) * 0.3, ez = (dz / len) * 0.3;
    const nx = (-dz / len) * (w / 2), nz = (dx / len) * (w / 2);
    const a1 = [ax - ex + nx, ya, az - ez + nz], a2 = [ax - ex - nx, ya, az - ez - nz];
    const b1 = [bx + ex + nx, yb, bz + ez + nz], b2 = [bx + ex - nx, yb, bz + ez - nz];
    pushUp(pos, a1, b1, b2);
    pushUp(pos, a1, b2, a2);
  };
  for (const w of data.waterways) {
    if (w.tunnel) continue;
    walk(w, rect, 4, (ax, az, bx, bz) => !onRoad((ax + bx) / 2, (az + bz) / 2, w.w / 2) && quad(ax, az, bx, bz, w.w, heights.sample(ax, az) + 0.12, heights.sample(bx, bz) + 0.12));
  }
  // Ponds and riverbank polygons, draped per vertex.
  for (const a of data.water) {
    const contour = toVec2(a.rings[0]);
    const holes = a.rings.slice(1).map(toVec2);
    const all = contour.concat(...holes);
    let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
    for (const p of contour) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.y); bz1 = Math.max(bz1, p.y); }
    if (roads.some((rd) => rd.b[0] < bx1 && rd.b[2] > bx0 && rd.b[1] < bz1 && rd.b[3] > bz0)) {
      // A road crosses or borders this water: fill it in small cells and leave the road free.
      const cell = Math.max(2, Math.sqrt(((bx1 - bx0) * (bz1 - bz0)) / 30000));
      const inside = (x: number, z: number) => {
        let ins = false;
        for (const ring of a.rings) {
          for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
            if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) ins = !ins;
          }
        }
        return ins;
      };
      const y = (x: number, z: number) => heights.sample(x, z) + 0.1;
      for (let x = bx0; x < bx1; x += cell) for (let z = bz0; z < bz1; z += cell) {
        const mx = x + cell / 2, mz = z + cell / 2;
        if (!inside(mx, mz) || onRoad(mx, mz, cell * 0.35)) continue;
        const A = [x, y(x, z), z], B = [x + cell, y(x + cell, z), z], C = [x + cell, y(x + cell, z + cell), z + cell], D = [x, y(x, z + cell), z + cell];
        pushUp(pos, A, D, C);
        pushUp(pos, A, C, B);
      }
      continue;
    }
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, holes)) {
      const v = (p: THREE.Vector2) => [p.x, heights.sample(p.x, p.y) + 0.1, p.y];
      pushUp(pos, v(all[i]), v(all[j]), v(all[k]));
    }
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Bridge decks: group 0 = road surface, group 1 = concrete beams and underside, group 2 = railings. */
export function buildBridgeGeometry(data: ChunkData, rect: Rect): THREE.BufferGeometry | null {
  const top: number[] = [];
  const side: number[] = [];
  const rail: number[] = [];
  const add = (pl: Polyline, w: number) => {
    const e = pl.elev!;
    walk(pl, rect, 6, (ax, az, bx, bz, t0, t1, seg) => {
      const ya = e[seg] + (e[seg + 1] - e[seg]) * t0 + 0.05;
      const yb = e[seg] + (e[seg + 1] - e[seg]) * t1 + 0.05;
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (-dz / len) * (w / 2), nz = (dx / len) * (w / 2);
      const L = [ax + nx, az + nz, bx + nx, bz + nz], R = [ax - nx, az - nz, bx - nx, bz - nz];
      pushUp(top, [L[0], ya, L[1]], [L[2], yb, L[3]], [R[2], yb, R[3]]);
      pushUp(top, [L[0], ya, L[1]], [R[2], yb, R[3]], [R[0], ya, R[1]]);
      // Underside
      const d = 1.0;
      const down = [0, -1, 0];
      pushOriented(side, [L[0], ya - d, L[1]], [R[2], yb - d, R[3]], [L[2], yb - d, L[3]], down);
      pushOriented(side, [L[0], ya - d, L[1]], [R[0], ya - d, R[1]], [R[2], yb - d, R[3]], down);
      // Sides from underside up to the parapet top (0.9 m above the deck).
      for (const [s, sign] of [[L, 1], [R, -1]] as const) {
        const want = [nx * sign, 0, nz * sign];
        const back = [-want[0], 0, -want[2]];
        // Concrete edge beam from the underside up to just above the deck...
        const a0 = [s[0], ya - d, s[1]], b0 = [s[2], yb - d, s[3]], a1 = [s[0], ya + 0.2, s[1]], b1 = [s[2], yb + 0.2, s[3]];
        pushOriented(side, a0, b0, b1, want);
        pushOriented(side, a0, b1, a1, want);
        pushOriented(side, a0, b1, b0, back);
        pushOriented(side, a0, a1, b1, back);
        // ...and a steel railing panel on top (painted blue, like Blansko's bridges over the Svitava).
        const r0 = [s[0], ya + 0.2, s[1]], r1 = [s[2], yb + 0.2, s[3]], t0 = [s[0], ya + 1.1, s[1]], t1 = [s[2], yb + 1.1, s[3]];
        pushOriented(rail, r0, r1, t1, want);
        pushOriented(rail, r0, t1, t0, want);
        pushOriented(rail, r0, t1, r1, back);
        pushOriented(rail, r0, t0, t1, back);
      }
    });
  };
  for (const r of data.roads) if (r.bridge && r.elev && !r.tunnel) add(r, r.w);
  for (const r of data.rails) if (r.bridge && r.elev) add(r, 4.5);
  if (!top.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...top, ...side, ...rail], 3));
  g.addGroup(0, top.length / 3, 0);
  g.addGroup(top.length / 3, side.length / 3, 1);
  g.addGroup((top.length + side.length) / 3, rail.length / 3, 2);
  g.computeVertexNormals();
  return g;
}

function toVec2(r: number[]): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < r.length; i += 2) out.push(new THREE.Vector2(r[i], r[i + 1]));
  return out;
}

function pushOriented(out: number[], a: number[], b: number[], c: number[], want: number[]) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nx * want[0] + ny * want[1] + nz * want[2] < 0) out.push(...a, ...c, ...b);
  else out.push(...a, ...b, ...c);
}

/** Pushes a triangle oriented to face upward. */
function pushUp(out: number[], a: number[], b: number[], c: number[]) {
  pushOriented(out, a, b, c, [0, 1, 0]);
}
