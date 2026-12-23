// Rapier world with colliders streamed around the player: terrain heightfields,
// building and bridge triangle meshes, plus walls around the playable area.
import RAPIER from '@dimforge/rapier3d-compat';
import type { Manifest } from '../world/format.ts';

export interface PhysicsChunkSource {
  heights: Float32Array; // row-major, row = z
  n: number; // samples per side
  minX: number;
  minZ: number;
  size: number;
  meshes: Float32Array[]; // non-indexed triangle positions (buildings, bridges)
  boxes?: number[]; // flat [x, y, z, yaw, hx, hy, hz, ...] (props, parked cars)
}

export const FIXED_DT = 1 / 60;

export class PhysicsWorld {
  readonly R = RAPIER;
  readonly world: RAPIER.World;
  private chunkColliders = new Map<string, RAPIER.Collider[]>();
  private acc = 0;
  /** Radius (m) around the focus point within which chunk colliders exist. */
  radius = 260;

  static async create(m: Manifest): Promise<PhysicsWorld> {
    await RAPIER.init();
    return new PhysicsWorld(m);
  }

  private constructor(private m: Manifest) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    // Invisible walls along the edges of the generated area.
    const b = m.bounds, y = (m.elevation.min + m.elevation.max) / 2, hh = (m.elevation.max - m.elevation.min) / 2 + 200;
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2, wx = (b.maxX - b.minX) / 2 + 2, wz = (b.maxZ - b.minZ) / 2 + 2;
    for (const [x, z, hx, hz] of [[b.maxX + 1, cz, 1, wz], [b.minX - 1, cz, 1, wz], [cx, b.maxZ + 1, wx, 1], [cx, b.minZ - 1, wx, 1]]) {
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hh, hz).setTranslation(x, y, z));
    }
  }

  /**
   * Ensures colliders exist for chunks near `focus` and removes distant ones.
   * `source` returns null while a chunk's data or meshes are not ready yet.
   */
  updateStreaming(fx: number, fz: number, source: (cx: number, cz: number) => PhysicsChunkSource | null): boolean {
    const { chunkSize: S, chunksX, chunksZ } = this.m;
    const { minX: X0, minZ: Z0 } = this.m.bounds;
    let focusReady = false;
    let built = 0; // limit collider builds per frame to keep frames short
    const wanted = new Set<string>();
    const r = this.radius;
    const cxa = Math.max(0, Math.floor((fx - r - X0) / S)), cxb = Math.min(chunksX - 1, Math.floor((fx + r - X0) / S));
    const cza = Math.max(0, Math.floor((fz - r - Z0) / S)), czb = Math.min(chunksZ - 1, Math.floor((fz + r - Z0) / S));
    for (let cz = cza; cz <= czb; cz++)
      for (let cx = cxa; cx <= cxb; cx++) {
        const minX = X0 + cx * S, minZ = Z0 + cz * S;
        const dx = Math.max(minX - fx, 0, fx - (minX + S)), dz = Math.max(minZ - fz, 0, fz - (minZ + S));
        if (Math.hypot(dx, dz) > this.radius) continue;
        const key = `${cx},${cz}`;
        wanted.add(key);
        const inside = dx === 0 && dz === 0;
        if (this.chunkColliders.has(key)) {
          if (inside) focusReady = true;
          continue;
        }
        if (built >= 2 && !inside) continue;
        const src = source(cx, cz);
        if (!src) continue;
        built++;
        this.chunkColliders.set(key, this.buildChunk(src));
        if (inside) focusReady = true;
      }
    for (const [key, cols] of this.chunkColliders) {
      if (wanted.has(key)) continue;
      for (const c of cols) this.world.removeCollider(c, false);
      this.chunkColliders.delete(key);
    }
    return focusReady;
  }

  /** Is there ground (chunk colliders) under a spot and `margin` m around it? */
  hasGround(x: number, z: number, margin = 0): boolean {
    const { chunkSize: S, chunksX, chunksZ, bounds } = this.m;
    for (const ox of [-margin, margin]) for (const oz of [-margin, margin]) {
      const cx = Math.floor((x + ox - bounds.minX) / S), cz = Math.floor((z + oz - bounds.minZ) / S);
      if (cx < 0 || cz < 0 || cx >= chunksX || cz >= chunksZ) continue; // beyond the edge of the map
      if (!this.chunkColliders.has(`${cx},${cz}`)) return false;
    }
    return true;
  }

  private buildChunk(src: PhysicsChunkSource): RAPIER.Collider[] {
    const cols: RAPIER.Collider[] = [];
    const n = src.n, cells = n - 1;
    // Rapier heightfields are column-major with rows along Z: index = x * n + z.
    const hf = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) hf[i * n + j] = src.heights[j * n + i];
    cols.push(
      this.world.createCollider(
        RAPIER.ColliderDesc.heightfield(cells, cells, hf, { x: src.size, y: 1, z: src.size })
          .setTranslation(src.minX + src.size / 2, 0, src.minZ + src.size / 2)
          .setFriction(1.0),
      ),
    );
    for (const pos of src.meshes) {
      if (pos.length < 9) continue;
      const idx = new Uint32Array(pos.length / 3);
      for (let i = 0; i < idx.length; i++) idx[i] = i;
      const desc = RAPIER.ColliderDesc.trimesh(pos, idx);
      if (desc) cols.push(this.world.createCollider(desc.setFriction(0.4)));
    }
    const b = src.boxes ?? [];
    for (let i = 0; i + 6 < b.length; i += 7) {
      const yaw = b[i + 3];
      cols.push(
        this.world.createCollider(
          RAPIER.ColliderDesc.cuboid(b[i + 4], b[i + 5], b[i + 6])
            .setTranslation(b[i], b[i + 1], b[i + 2])
            .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
            .setFriction(0.5),
        ),
      );
    }
    return cols;
  }

  /** Advances the simulation with a fixed step; `beforeStep` runs before every sub-step. */
  /**
   * How far the render time is between the last two physics steps (0..1). Rendered poses are
   * blended by this so motion stays smooth when the frame rate is not exactly 60 Hz.
   */
  get alpha(): number {
    return Math.min(1, this.acc / FIXED_DT);
  }

  step(dt: number, beforeStep: (dt: number) => void) {
    this.acc = Math.min(this.acc + dt, FIXED_DT * 5);
    while (this.acc >= FIXED_DT) {
      beforeStep(FIXED_DT);
      this.world.timestep = FIXED_DT;
      this.world.step();
      this.acc -= FIXED_DT;
    }
  }

  /**
   * True when a car-sized box (half extents hx, hy, hz, turned by yaw) at `center` touches
   * nothing but the terrain: parked cars, walls, poles and the like all count.
   */
  boxFree(center: { x: number; y: number; z: number }, hx: number, hy: number, hz: number, yaw: number, exclude?: RAPIER.RigidBody): boolean {
    const rot = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const hit = this.world.intersectionWithShape(center, rot, new RAPIER.Cuboid(hx, hy, hz), undefined, undefined, undefined, exclude,
      (c) => c.shape.type !== RAPIER.ShapeType.HeightField && !c.isSensor());
    return !hit;
  }

  /** Distance along a ray to the first static obstacle (for camera collision), or `max`. */
  castRay(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, max: number, exclude?: RAPIER.RigidBody): number {
    const hit = this.world.castRay(new RAPIER.Ray(origin, dir), max, true, undefined, undefined, undefined, exclude);
    return hit ? hit.timeOfImpact : max;
  }
}
