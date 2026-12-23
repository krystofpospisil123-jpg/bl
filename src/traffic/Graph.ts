// Runtime helpers for the drive/walk graphs: adjacency and sampling along edges.
import type { GraphEdge, RoadGraph } from '../world/format.ts';

/** A directed way to travel along an edge: dir = 1 means a -> b, -1 means b -> a. */
export interface Lane {
  edge: number;
  dir: 1 | -1;
}

const CELL = 60;

export class Graph {
  readonly edges: GraphEdge[];
  readonly nodes: number[];
  /** Cumulative distance at each polyline point, per edge. */
  private cum: Float32Array[];
  /** Outgoing lanes per node. */
  readonly out: Lane[][];

  constructor(g: RoadGraph, directed: boolean) {
    this.edges = g.edges;
    this.nodes = g.nodes;
    this.cum = g.edges.map((e) => {
      const n = e.pts.length / 3;
      const c = new Float32Array(n);
      for (let i = 1; i < n; i++) {
        const dx = e.pts[i * 3] - e.pts[i * 3 - 3], dz = e.pts[i * 3 + 2] - e.pts[i * 3 - 1];
        c[i] = c[i - 1] + Math.hypot(dx, dz);
      }
      return c;
    });
    this.out = Array.from({ length: g.nodes.length / 3 }, () => []);
    g.edges.forEach((e, i) => {
      const fwdOk = !directed || !e.oneway || !e.reverse;
      const backOk = !directed || !e.oneway || !!e.reverse;
      if (fwdOk) this.out[e.a].push({ edge: i, dir: 1 });
      if (backOk && e.a !== e.b) this.out[e.b].push({ edge: i, dir: -1 });
    });
  }

  /** Grid cell "x,z" (CELL m) -> edges passing through it, built on first use. */
  private cells?: Map<string, number[]>;
  private nearCache = { key: '', edges: [] as number[], weights: [] as number[], total: 0 };

  /**
   * A random edge that passes within about `radius` m of (x, z), longer edges more often;
   * -1 when there is none. The map is large, so picking from all edges would nearly always miss.
   */
  randomEdgeNear(x: number, z: number, radius: number): number {
    if (!this.cells) {
      this.cells = new Map();
      this.edges.forEach((e, i) => {
        const seen = new Set<string>();
        for (let k = 0; k + 5 < e.pts.length; k += 3) {
          const ax = e.pts[k], az = e.pts[k + 2], bx = e.pts[k + 3], bz = e.pts[k + 5];
          const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL / 2)));
          for (let j = 0; j <= n; j++) seen.add(`${Math.floor((ax + ((bx - ax) * j) / n) / CELL)},${Math.floor((az + ((bz - az) * j) / n) / CELL)}`);
        }
        for (const key of seen) this.cells!.get(key)?.push(i) ?? this.cells!.set(key, [i]);
      });
    }
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL), r = Math.ceil(radius / CELL);
    const c = this.nearCache, key = `${cx},${cz},${r}`;
    if (c.key !== key) {
      const set = new Set<number>();
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (const e of this.cells.get(`${cx + i},${cz + j}`) ?? []) set.add(e);
      c.key = key;
      c.edges = [...set];
      c.weights = c.edges.map((e) => Math.min(this.length(e), radius * 2));
      c.total = c.weights.reduce((a, b) => a + b, 0);
    }
    let pick = Math.random() * c.total;
    for (let i = 0; i < c.edges.length; i++) if ((pick -= c.weights[i]) <= 0) return c.edges[i];
    return c.edges[c.edges.length - 1] ?? -1;
  }

  length(edge: number): number {
    const c = this.cum[edge];
    return c[c.length - 1];
  }

  /** Node a lane ends at. */
  endNode(l: Lane): number {
    const e = this.edges[l.edge];
    return l.dir === 1 ? e.b : e.a;
  }

  startNode(l: Lane): number {
    const e = this.edges[l.edge];
    return l.dir === 1 ? e.a : e.b;
  }

  nodePos(n: number): [number, number, number] {
    return [this.nodes[n * 3], this.nodes[n * 3 + 1], this.nodes[n * 3 + 2]];
  }

  /**
   * Samples a lane at distance s from its start: writes position (x, y, z) and the
   * unit travel direction (dx, dz) into `out`.
   */
  sample(l: Lane, s: number, out: { x: number; y: number; z: number; dx: number; dz: number }) {
    const e = this.edges[l.edge];
    const c = this.cum[l.edge];
    const total = c[c.length - 1];
    const d = Math.min(total, Math.max(0, l.dir === 1 ? s : total - s));
    // Binary search for the segment containing d.
    let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid] <= d) lo = mid;
      else hi = mid;
    }
    const seg = c[hi] - c[lo] || 1;
    const t = (d - c[lo]) / seg;
    const p = e.pts;
    const ax = p[lo * 3], ay = p[lo * 3 + 1], az = p[lo * 3 + 2];
    const bx = p[hi * 3], by = p[hi * 3 + 1], bz = p[hi * 3 + 2];
    out.x = ax + (bx - ax) * t;
    out.y = ay + (by - ay) * t;
    out.z = az + (bz - az) * t;
    const len = Math.hypot(bx - ax, bz - az) || 1;
    out.dx = ((bx - ax) / len) * l.dir;
    out.dz = ((bz - az) / len) * l.dir;
  }

  /** Lanes leaving the end of `l`, excluding the U-turn unless it is the only option. */
  next(l: Lane): Lane[] {
    const n = this.endNode(l);
    const opts = this.out[n].filter((o) => !(o.edge === l.edge && o.dir !== l.dir));
    if (opts.length) return opts;
    if (this.out[n].length) return this.out[n];
    // Dead end (e.g. the far end of a one-way street): turn around on the same edge.
    return [{ edge: l.edge, dir: l.dir === 1 ? -1 : 1 }];
  }
}
