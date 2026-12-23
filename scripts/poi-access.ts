// Gives banks, cash machines and petrol stations an access point: OSM often maps them inside the
// building, where neither the player nor a car can get. Writes ax/az next to x/z in the manifest.
//   npx tsx scripts/poi-access.ts        (run after build-chunks.ts)
import fs from 'node:fs';
import type { ChunkData, Manifest, RoadGraphs } from '../src/world/format.ts';

const FILE = 'public/data/manifest.json';
const m = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Manifest;
const roads = JSON.parse(fs.readFileSync('public/data/roads.json', 'utf8')) as RoadGraphs;

function segDist(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l));
  return Math.hypot(ax + dx * t - x, az + dz * t - z);
}

/** Signed distance to a ring: negative inside. */
function ringDist(x: number, z: number, r: number[]) {
  let inside = false, d = Infinity;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    d = Math.min(d, segDist(x, z, r[i], r[i + 1], r[j], r[j + 1]));
    if (r[i + 1] > z !== r[j + 1] > z && x < ((r[j] - r[i]) * (z - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
  }
  return inside ? -d : d;
}

for (const p of m.pois) {
  if (p.kind !== 'fuel' && p.kind !== 'bank' && p.kind !== 'atm') continue;
  const fuel = p.kind === 'fuel', R = 45;
  const rings: number[][] = [], trees: [number, number][] = [];
  const cx = Math.floor((p.x - m.bounds.minX) / m.chunkSize), cz = Math.floor((p.z - m.bounds.minZ) / m.chunkSize);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const f = `public/data/chunks/c_${cx + i}_${cz + j}.json`;
    if (!fs.existsSync(f)) continue;
    const c = JSON.parse(fs.readFileSync(f, 'utf8')) as ChunkData;
    for (const b of c.buildings) if (ringDist(p.x, p.z, b.rings[0]) < R + 10) rings.push(b.rings[0]);
    for (let k = 0; k < c.trees.length; k += 4) trees.push([c.trees[k], c.trees[k + 1]]);
  }
  const near = (graph: RoadGraphs['drive']) => graph.edges.flatMap((e) => {
    const out: { s: [number, number, number, number]; service: boolean }[] = [];
    for (let k = 0; k + 5 < e.pts.length; k += 3) {
      const s: [number, number, number, number] = [e.pts[k], e.pts[k + 2], e.pts[k + 3], e.pts[k + 5]];
      if (segDist(p.x, p.z, ...s) < R + 40) out.push({ s, service: e.kind === 'service' });
    }
    return out;
  });
  const drive = near(roads.drive), walk = near(roads.walk);
  let best: [number, number] | null = null, bs = Infinity;
  for (let dx = -R; dx <= R; dx += 0.5) for (let dz = -R; dz <= R; dz += 0.5) {
    const x = p.x + dx, z = p.z + dz;
    let score = Math.hypot(dx, dz);
    if (score > R || score >= bs) continue;
    const wall = Math.min(Infinity, ...rings.map((r) => ringDist(x, z, r)));
    if (fuel ? wall < 4 : wall < 0.9) continue;
    const road = Math.min(60, ...drive.filter((e) => !e.service).map((e) => segDist(x, z, ...e.s)));
    if (road < (fuel ? 6 : 4)) continue; // not in the traffic
    const way = Math.min(60, ...(fuel ? drive : walk).map((e) => segDist(x, z, ...e.s)));
    score += way * 0.6;
    if (score >= bs || (fuel && trees.some(([a, b]) => Math.hypot(a - x, b - z) < 3.5))) continue;
    bs = score;
    best = [x, z];
  }
  const before = Math.min(Infinity, ...rings.map((r) => ringDist(p.x, p.z, r)));
  if (best) [p.ax, p.az] = best.map((v) => Math.round(v * 10) / 10);
  console.log(p.kind.padEnd(5), (p.name ?? '-').padEnd(20), 'wall before', before.toFixed(1), '->', best ? `moved ${Math.hypot(p.ax! - p.x, p.az! - p.z).toFixed(1)} m` : 'NO SPOT');
}
fs.writeFileSync(FILE, JSON.stringify(m, null, 1));
