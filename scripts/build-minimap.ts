// Paints the minimap's ground layer (land use, water, buildings) for the WHOLE map from the
// finished chunk files, so the radar and the big map are complete without loading every chunk.
// Output: public/data/minimap.jpg (same pixel grid the Minimap class uses). Run after data:build.
import fs from 'node:fs/promises';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { OUT_DIR } from './lib/config.ts';

const BASE = 4096; // keep in sync with src/ui/Minimap.ts
const COL = { land: '#2f3a3c', building: '#4a5557', park: '#33503a', forest: '#2c4630', water: '#3f86b8', farm: '#384437' };
const rgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

const manifest = JSON.parse(await fs.readFile(path.join(OUT_DIR, 'manifest.json'), 'utf8'));
const b = manifest.bounds;
const bw = b.maxX - b.minX, bh = b.maxZ - b.minZ;
const s = Math.min(1, BASE / Math.max(bw, bh));
const W = Math.round(bw * s), H = Math.round(bh * s);
const img = Buffer.alloc(W * H * 4);
const [lr, lg, lb] = rgb(COL.land);
for (let i = 0; i < W * H; i++) { img[i * 4] = lr; img[i * 4 + 1] = lg; img[i * 4 + 2] = lb; img[i * 4 + 3] = 255; }

/** Even-odd scanline fill of rings (flat [x, z, ...] in world metres). */
function fill(rings: number[][], color: [number, number, number]) {
  let y0 = Infinity, y1 = -Infinity;
  const pr = rings.map((r) => {
    const p: number[] = [];
    for (let i = 0; i < r.length; i += 2) { p.push((r[i] - b.minX) * s, (r[i + 1] - b.minZ) * s); y0 = Math.min(y0, p[p.length - 1]); y1 = Math.max(y1, p[p.length - 1]); }
    return p;
  });
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) {
    const yc = y + 0.5, xs: number[] = [];
    for (const p of pr) {
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const ay = p[j + 1], by = p[i + 1];
        if (ay > yc !== by > yc) xs.push(p[j] + ((yc - ay) / (by - ay)) * (p[i] - p[j]));
      }
    }
    xs.sort((a, c) => a - c);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.round(xs[k])); x < Math.min(W, Math.round(xs[k + 1])); x++) {
        const o = (y * W + x) * 4;
        img[o] = color[0]; img[o + 1] = color[1]; img[o + 2] = color[2];
      }
    }
  }
}
/** A polyline as a chain of thin quads. */
function stroke(pts: number[], width: number, color: [number, number, number]) {
  const hw = Math.max(0.8, width * s) / s / 2;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
    const l = Math.hypot(bx - ax, bz - az) || 1, nx = (-(bz - az) / l) * hw, nz = ((bx - ax) / l) * hw;
    fill([[ax + nx, az + nz, bx + nx, bz + nz, bx - nx, bz - nz, ax - nx, az - nz]], color);
  }
}

const files = (await fs.readdir(path.join(OUT_DIR, 'chunks'))).filter((f) => f.endsWith('.json'));
const chunks = [];
for (const f of files) chunks.push(JSON.parse(await fs.readFile(path.join(OUT_DIR, 'chunks', f), 'utf8')));
const col = (k: string) => (k === 'forest' || k === 'scrub' ? COL.forest : /park|grass|cemetery|sport|allotments|orchard/.test(k) ? COL.park : k === 'farmland' ? COL.farm : null);
// Layers in order; polygons clipped to chunks are simply painted per chunk.
for (const c of chunks) for (const a of c.areas) { const k = col(a.kind); if (k) fill(a.rings, rgb(k)); }
for (const c of chunks) for (const w of c.water) fill(w.rings, rgb(COL.water));
for (const c of chunks) for (const w of c.waterways) stroke(w.pts, w.w, rgb(COL.water));
for (const c of chunks) for (const bl of c.buildings) fill(bl.rings, rgb(COL.building));
const jpg = jpeg.encode({ data: img, width: W, height: H }, 88).data;
await fs.writeFile(path.join(OUT_DIR, 'minimap.jpg'), jpg);
console.log(`minimap.jpg ${W}x${H}, ${(jpg.length / 1e3).toFixed(0)} kB`);
