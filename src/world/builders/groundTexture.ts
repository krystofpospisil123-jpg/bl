// Paints the ground cover of one chunk (land use, water, rails, roads) into a canvas
// that is draped over the terrain mesh. Roads are therefore always glued to the terrain.
// Runs inside a Web Worker (OffscreenCanvas) as well as on the main thread.
import { MarkKind, type ChunkData, type Polyline } from '../format.ts';
import { parkingSlots } from '../parking.ts';
import { createCanvas, makeNoiseCanvas, makeSpeckleCanvas, type AnyCanvas } from '../../render/noise.ts';

/** Half size of the OpenStreetMap square (Blansko); outside it the aerial photo is coarse (3 m/px). */
const OSM_HALF = 1500;

/** Detail patterns per land cover (1 px = 25 cm, 256 px = 64 m tiles). */
let patterns: Record<string, AnyCanvas> | null = null;
function groundPatterns(): Record<string, AnyCanvas> {
  if (patterns) return patterns;
  const grass = makeSpeckleCanvas(256, 3, ['#86ad55', '#5f8a37', '#9cbc63', '#4f7a2e', '#a8b86a'], 2200, [1.5, 3.5]);
  const forest = makeSpeckleCanvas(256, 5, ['#5a4528', '#6e5532', '#3f3420', '#4d5e2c', '#7a6038', '#36452a'], 2600, [1.2, 3]);
  const field = makeSpeckleCanvas(256, 7, ['#8a7346', '#a08a55', '#6f5a36', '#b5a26a'], 1200, [1, 2.5], 32);
  const scrub = makeSpeckleCanvas(256, 9, ['#4d6a30', '#6b8a3e', '#5a4a2c', '#3f5a28'], 2200, [1.5, 3.5]);
  return (patterns = { grass, forest, field, scrub });
}
const PATTERN_OF: Record<string, string> = {
  forest: 'forest', scrub: 'scrub', farmland: 'field', orchard: 'grass', allotments: 'grass', grass: 'grass', park: 'grass',
  cemetery: 'grass', residential: 'grass',
};

const BASE = '#6f8f4a'; // meadow
const AREA_FILL: Record<string, string> = {
  farmland: '#a39a63', orchard: '#7c9450', allotments: '#7b8f4c', grass: '#6c9448', park: '#5f8c40', sport: '#5e9a4a',
  cemetery: '#66874a', residential: '#78904f', commercial: '#9a958c', industrial: '#8e8a84', railway: '#857a6c',
  construction: '#8f7b5c', parking: '#8f8c88', plaza: '#b3aea6', forest: '#4b5e30', scrub: '#5f7339',
};
// Drawing order: later kinds paint over earlier ones.
const AREA_ORDER = [
  'farmland', 'orchard', 'residential', 'commercial', 'industrial', 'railway', 'construction', 'allotments', 'grass',
  'cemetery', 'park', 'scrub', 'forest', 'sport', 'parking', 'plaza',
];
const ROAD_FILL: Record<string, string> = {
  primary: '#4d5155', secondary: '#4f5357', tertiary: '#53575b', residential: '#5a5d61', unclassified: '#5a5d61',
  living_street: '#7d7870', service: '#5f6265', pedestrian: '#a59c90', footway: '#a69d91', path: '#94805f',
  track: '#8a7556', cycleway: '#8b6f68', steps: '#9c978f', bridleway: '#8a7556', construction: '#7a6e5e',
  platform: '#9e9a94', raceway: '#4f5357',
};
const MAJOR = new Set(['primary', 'secondary', 'tertiary', 'primary_link', 'secondary_link', 'tertiary_link', 'trunk']);
const PAVED_EDGE = new Set([...MAJOR, 'residential', 'unclassified', 'service', 'living_street']);

let noiseCanvas: AnyCanvas | null = null;

/** Paints the chunk's ground cover; canvas row 0 is the chunk's north edge (min z). */
export function paintGround(
  data: ChunkData, minX: number, minZ: number, chunkSize: number, size: number,
  /** Orthophoto patch covering the chunk plus `photoMargin` (in metres) on each side. */
  photo?: CanvasImageSource, photoMargin = 0,
): AnyCanvas {
  const c = createCanvas(size, size);
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const s = size / chunkSize;
  g.setTransform(s, 0, 0, s, -minX * s, -minZ * s);
  const px = 1 / s;
  g.lineCap = 'round';
  g.lineJoin = 'round';

  g.fillStyle = BASE;
  g.fillRect(minX, minZ, chunkSize, chunkSize);
  // Outside Blansko the photo is coarse and blotchy: it only tints, painted land cover leads.
  const cx = minX + chunkSize / 2, cz = minZ + chunkSize / 2;
  const coarse = Math.abs(cx) > OSM_HALF || Math.abs(cz) > OSM_HALF;
  if (photo) {
    // Real colours of fields, meadows and woods from the aerial image.
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    // Partly transparent so dark tree canopies and shadows in the photo do not stain the ground.
    g.globalAlpha = coarse ? 0.3 : 0.65;
    g.drawImage(photo, minX - photoMargin, minZ - photoMargin, chunkSize + 2 * photoMargin, chunkSize + 2 * photoMargin);
    // Land-use colours only tint the photo, so its texture shows through.
    g.globalAlpha = 0.4;
  }

  // Under the land-use tint: a verge along every drivable road, so the aerial photo's shadows and blur do not
  // stain the ground right next to the asphalt.
  if (photo) {
    const roads = data.roads.filter((r) => !r.tunnel && !r.bridge);
    g.globalAlpha = 0.85;
    g.strokeStyle = '#587a40'; // between meadow and forest green
    for (const r of roads) {
      if (!PAVED_EDGE.has(r.kind) && r.kind !== 'tertiary' && r.kind !== 'track') continue;
      g.lineWidth = r.w + (r.kind === 'track' ? 4 : 8);
      g.stroke(linePath(r.pts));
    }
    g.globalAlpha = 1;
  }

  // --- Land use
  const areas = data.areas.slice().sort((a, b) => AREA_ORDER.indexOf(a.kind) - AREA_ORDER.indexOf(b.kind));
  const PAVED = new Set(['parking', 'plaza', 'sport', 'railway']);
  for (const a of areas) {
    if (photo) g.globalAlpha = PAVED.has(a.kind) ? 0.92 : coarse ? 0.72 : 0.4;
    g.fillStyle = AREA_FILL[a.kind] ?? BASE;
    g.fill(ringsPath(a.rings), 'evenodd');
  }
  g.globalAlpha = 1;

  // Fine detail: grass blades, forest litter, furrows – aligned to world coordinates.
  if (s >= 1.5) {
    const pt = groundPatterns();
    const mk = (k: string) => {
      const p = g.createPattern(pt[k] as CanvasImageSource, 'repeat');
      p?.setTransform(new DOMMatrix().scale(0.25));
      return p;
    };
    const grassP = mk('grass');
    g.globalAlpha = coarse ? 0.55 : 0.3;
    if (grassP) {
      g.fillStyle = grassP;
      g.fillRect(minX, minZ, chunkSize, chunkSize);
    }
    for (const a of areas) {
      const k = PATTERN_OF[a.kind];
      if (!k || k === 'grass') continue;
      const p = mk(k);
      if (!p) continue;
      g.globalAlpha = coarse ? 0.7 : 0.4;
      g.fillStyle = p;
      g.fill(ringsPath(a.rings), 'evenodd');
    }
    g.globalAlpha = 1;
  }

  // Large-scale tonal noise, aligned to world coordinates so it is seamless across chunks.
  noiseCanvas ??= makeNoiseCanvas(128, 7);
  const noise = g.createPattern(noiseCanvas as CanvasImageSource, 'repeat');
  if (noise) {
    noise.setTransform(new DOMMatrix().scale(125 / 128));
    g.globalAlpha = photo ? 0.12 : 0.28;
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = noise;
    g.fillRect(minX, minZ, chunkSize, chunkSize);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }

  // Parking bays: white lines either side of each slot (under the aisles painted later).
  if (s >= 0.9) paintParkingBays(g, data);

  // --- Water
  g.fillStyle = '#35545b';
  g.strokeStyle = '#35545b';
  for (const w of data.water) g.fill(ringsPath(w.rings), 'evenodd');
  for (const w of data.waterways) {
    if (w.tunnel) continue;
    g.lineWidth = w.w;
    g.stroke(linePath(w.pts));
  }

  // --- Railways: ballast, sleepers, rails
  for (const r of data.rails) {
    if (r.tunnel || r.bridge || r.kind === 'abandoned') continue;
    const p = linePath(r.pts);
    g.strokeStyle = '#857b70';
    g.lineWidth = 3.6;
    g.stroke(p);
    if (r.kind === 'disused') continue;
    g.strokeStyle = '#5c4c3e';
    g.lineWidth = 2.5;
    g.setLineDash([0.25, 0.4]);
    g.lineCap = 'butt';
    g.stroke(p);
    g.setLineDash([]);
    g.strokeStyle = '#3c3c3e';
    g.lineWidth = 1.6;
    g.stroke(p);
    g.strokeStyle = '#6e6458';
    g.lineWidth = 1.3;
    g.stroke(p);
    g.lineCap = 'round';
  }

  // --- Roads: narrow first, then wide; curbs first, then surfaces, then markings.
  const roads = data.roads.filter((r) => !r.tunnel && !r.bridge).sort((a, b) => a.w - b.w);
  for (const r of roads) {
    if (!PAVED_EDGE.has(r.kind)) continue;
    g.strokeStyle = '#8f8d88';
    g.lineWidth = r.w + 0.8;
    g.stroke(linePath(r.pts));
  }
  for (const r of roads) {
    g.strokeStyle = r.surface === 'sett' || r.surface === 'cobblestone' || r.surface === 'unhewn_cobblestone' ? '#7a756e'
      : r.surface === 'paving_stones' ? '#8e8a84' : ROAD_FILL[r.kind] ?? '#5a5d61';
    g.lineWidth = Math.max(r.w, 2 * px);
    if (r.kind === 'steps') {
      g.lineCap = 'butt';
      g.setLineDash([0.3, 0.3]);
    }
    g.stroke(linePath(r.pts));
    g.setLineDash([]);
    g.lineCap = 'round';
  }
  // Zebra crossings where footpaths cross streets (too small to see on coarse textures).
  if (s >= 0.9) paintCrossings(g, roads);

  // Centre and edge lines on main roads (only when the texture is detailed enough).
  if (s >= 1) {
    g.strokeStyle = 'rgba(235,235,225,0.85)';
    g.lineCap = 'butt';
    for (const r of roads) {
      if (!MAJOR.has(r.kind)) continue;
      g.lineWidth = 0.15;
      if (!r.oneway) {
        g.setLineDash([3, 6]);
        g.stroke(linePath(r.pts));
        g.setLineDash([]);
      }
      strokeOffset(g, r, r.w / 2 - 0.35);
      strokeOffset(g, r, -(r.w / 2 - 0.35));
    }
    g.lineCap = 'round';
  }
  if (s >= 0.9 && data.marks?.length) paintMarks(g, data.marks);

  return c;
}

function paintParkingBays(g: CanvasRenderingContext2D, data: ChunkData) {
  g.fillStyle = 'rgba(236,236,230,0.85)';
  for (const a of data.areas) {
    if (a.kind !== 'parking') continue;
    for (const sl of parkingSlots(a.rings)) {
      g.save();
      g.translate(sl.x, sl.z);
      g.rotate(-sl.yaw); // local +y = car direction
      for (const side of [-1.25, 1.25]) g.fillRect(side - 0.06, -2.5, 0.12, 5);
      g.restore();
    }
  }
}

/** Arrow shapes in a local frame pointing to +y (metres). */
function arrowPath(kind: number): Path2D {
  const p = new Path2D();
  // Shaft with a head at the far end.
  p.rect(-0.15, -2.4, 0.3, 3.2);
  p.moveTo(-0.6, 0.8); p.lineTo(0, 2.4); p.lineTo(0.6, 0.8); p.closePath();
  if (kind === MarkKind.arrowRight || kind === MarkKind.arrowLeft) {
    const d = kind === MarkKind.arrowRight ? -1 : 1; // canvas x flips with the yaw rotation
    p.moveTo(0, -0.9); p.lineTo(d * 1.1, -0.2); p.lineTo(d * 1.1, -0.55); p.lineTo(0, -1.3); p.closePath();
    p.moveTo(d * 1.6, 0.1); p.lineTo(d * 0.95, -0.85); p.lineTo(d * 0.75, 0.25); p.closePath();
  }
  return p;
}

function paintMarks(g: CanvasRenderingContext2D, marks: number[]) {
  g.fillStyle = 'rgba(240,240,236,0.9)';
  const shapes = new Map<number, Path2D>();
  for (let i = 0; i < marks.length; i += 4) {
    const [x, z, yaw, kind] = [marks[i], marks[i + 1], marks[i + 2], marks[i + 3]];
    g.save();
    g.translate(x, z);
    g.rotate(-yaw);
    if (kind === MarkKind.dash) g.fillRect(-0.07, -1.25, 0.14, 2.5);
    else {
      if (!shapes.has(kind)) shapes.set(kind, arrowPath(kind));
      g.fill(shapes.get(kind)!);
    }
    g.restore();
  }
}

const CROSSABLE = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'primary_link', 'secondary_link', 'tertiary_link']);
const WALKWAYS = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway']);

function segIntersect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): [number, number] | null {
  const r1x = bx - ax, r1z = bz - az, r2x = dx - cx, r2z = dz - cz;
  const den = r1x * r2z - r1z * r2x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * r2z - (cz - az) * r2x) / den;
  const u = ((cx - ax) * r1z - (cz - az) * r1x) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
}

/** White stripes parallel to the traffic, across the full road width. */
function bbox(pts: number[]) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
    minZ = Math.min(minZ, pts[i + 1]); maxZ = Math.max(maxZ, pts[i + 1]);
  }
  return { minX, minZ, maxX, maxZ };
}

function paintCrossings(g: CanvasRenderingContext2D, roads: Polyline[]) {
  const done: [number, number][] = [];
  // Zebras only where OSM maps a marked crossing (the same ones that get IP6 signs).
  const walks = roads.filter((r) => WALKWAYS.has(r.kind) && r.crossing && r.crossing !== 'unmarked').map((r) => ({ r, b: bbox(r.pts) }));
  for (const road of roads) {
    if (!CROSSABLE.has(road.kind) || road.w < 5) continue;
    const p = road.pts;
    const rb = bbox(p);
    for (const { r: walk, b } of walks) {
      if (b.maxX < rb.minX || b.minX > rb.maxX || b.maxZ < rb.minZ || b.minZ > rb.maxZ) continue;
      const q = walk.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        for (let j = 0; j + 3 < q.length; j += 2) {
          const hit = segIntersect(p[i], p[i + 1], p[i + 2], p[i + 3], q[j], q[j + 1], q[j + 2], q[j + 3]);
          if (!hit) continue;
          const x = p[i] + (p[i + 2] - p[i]) * hit[0], z = p[i + 1] + (p[i + 3] - p[i + 1]) * hit[0];
          if (done.some(([ox, oz]) => Math.hypot(ox - x, oz - z) < 8)) continue;
          done.push([x, z]);
          const ang = Math.atan2(p[i + 3] - p[i + 1], p[i + 2] - p[i]);
          g.save();
          g.translate(x, z);
          g.rotate(ang);
          g.fillStyle = 'rgba(240,240,236,0.92)';
          // Local frame: +x along the road, +y across it.
          for (let t = -road.w / 2 + 0.5; t <= road.w / 2 - 0.5; t += 1.0) g.fillRect(-1.6, t - 0.25, 3.2, 0.5);
          g.restore();
        }
      }
    }
  }
}

/** Strokes a line parallel to the polyline at a lateral offset (simple miter-less offset). */
function strokeOffset(g: CanvasRenderingContext2D, r: Polyline, off: number) {
  const p = r.pts;
  const path = new Path2D();
  for (let i = 0; i < p.length; i += 2) {
    const ia = Math.max(0, i - 2), ib = Math.min(p.length - 2, i + 2);
    const dx = p[ib] - p[ia], dz = p[ib + 1] - p[ia + 1];
    const len = Math.hypot(dx, dz) || 1;
    const x = p[i] + (-dz / len) * off, z = p[i + 1] + (dx / len) * off;
    if (i === 0) path.moveTo(x, z);
    else path.lineTo(x, z);
  }
  g.stroke(path);
}

function linePath(pts: number[]): Path2D {
  const p = new Path2D();
  p.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
  return p;
}

function ringsPath(rings: number[][]): Path2D {
  const p = new Path2D();
  for (const r of rings) {
    p.moveTo(r[0], r[1]);
    for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]);
    p.closePath();
  }
  return p;
}

/**
 * Spots for 3D grass tufts: a jittered 2 m grid over the painted chunk, kept where the ground
 * is a light, clearly green meadow / lawn (not forest floor, fields, roads, water or paving).
 * Returns flat [x, z, ...] in world metres.
 */
export function grassSpots(c: AnyCanvas, minX: number, minZ: number, chunkSize: number, size: number): Float32Array {
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const img = g.getImageData(0, 0, size, size).data;
  const out: number[] = [];
  const step = 1.6, s = size / chunkSize;
  let h = 12345 + Math.round(minX) * 31 + Math.round(minZ) * 17;
  const rnd = () => ((h = (h * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let z = step / 2; z < chunkSize; z += step)
    for (let x = step / 2; x < chunkSize; x += step) {
      const px = x + (rnd() - 0.5) * step, pz = z + (rnd() - 0.5) * step;
      const i = (Math.min(size - 1, Math.floor(pz * s)) * size + Math.min(size - 1, Math.floor(px * s))) * 4;
      const r = img[i], gg = img[i + 1], b = img[i + 2];
      const lum = 0.3 * r + 0.59 * gg + 0.11 * b;
      if (gg > r + 6 && gg > b + 22 && lum > 72 && lum < 175) out.push(minX + px, minZ + pz);
    }
  return new Float32Array(out);
}
