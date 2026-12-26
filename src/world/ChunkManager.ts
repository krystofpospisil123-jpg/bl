// Streams chunks in and out around the viewer and switches their level of detail.
import * as THREE from 'three';
import { buildGrass } from './builders/grass.ts';
import { settings } from '../config.ts';
import { realism } from '../render/realism.ts';
import { GrassField } from './builders/grassField.ts';
import type { WorldData, LoadedChunk } from './WorldData.ts';
import type { HeightField } from './HeightField.ts';
import type { Materials } from '../render/materials.ts';
import { buildTerrainGeometry } from './builders/terrain.ts';
import { GroundPainter } from './GroundPainter.ts';
import { buildBuildingsGeometry } from './builders/buildings.ts';
import { buildBuildingDetails } from './builders/buildingDetails.ts';
import { ChunkTrees } from './builders/trees.ts';
import { buildWaterGeometry, buildBridgeGeometry } from './builders/water.ts';
import { buildTrafficSigns, type ChunkSigns } from './builders/trafficSigns.ts';
import type { PhysicsChunkSource } from '../physics/PhysicsWorld.ts';
import { buildSigns, storeEntrances, type StoreEntrance } from './builders/signs.ts';
import { buildLamps, type LampSpot } from './builders/props.ts';
import { buildStreetProps } from './builders/streetProps.ts';
import { sceneFor } from './scenes.ts';
import { buildLandmarkExtras } from './builders/landmarkExtras.ts';

/** LOD settings: terrain sample stride, ground texture size, tree detail. */
const DESKTOP_LODS = [
  { maxDist: 260, stride: 1, tex: realism ? 2048 : 1024, trees: 0 },
  { maxDist: 650, stride: 5, tex: 256, trees: 1 },
  { maxDist: Infinity, stride: 5, tex: 128, trees: 1 },
];
const LOW_LODS = [
  { maxDist: 170, stride: 1, tex: 1024, trees: 0 },
  { maxDist: 450, stride: 5, tex: 256, trees: 1 },
  { maxDist: Infinity, stride: 5, tex: 128, trees: 1 },
];
const HYSTERESIS = 40;

interface ChunkState {
  cx: number;
  cz: number;
  rect: { minX: number; minZ: number; maxX: number; maxZ: number };
  data?: LoadedChunk;
  loading: boolean;
  lod: number; // currently built LOD, -1 = not built
  wantLod: number;
  group?: THREE.Group;
  terrain?: THREE.Mesh;
  trees?: ChunkTrees;
  /** Triangle positions used for collision (buildings, bridges). */
  collisionMeshes: Float32Array[];
  /** Collision boxes of props and parked cars, flat [x, y, z, yaw, hx, hy, hz, ...]. */
  propBoxes: number[];
  /** Small details shown only near the viewer (props, parked cars) / at medium range (lamps). */
  propsGroup?: THREE.Group;
  /** 3D building details (cornices, balconies…), only near the viewer. */
  details?: THREE.Mesh;
  /** 3D grass tufts (LOD 0, from the painted ground texture). */
  grass?: THREE.InstancedMesh;
  /** Grass spots for the dense field around the camera (graphics preview). */
  grassSpots?: Float32Array;
  trafficSigns?: THREE.Group;
  signItems?: ChunkSigns;
  lampMesh?: THREE.Object3D;
  signs?: { group: THREE.Group; dispose: () => void };
  lamps: LampSpot[];
  bins?: THREE.Vector3[];
  entrances?: (StoreEntrance & { y: number })[];
  /** Ground texture size currently shown / last requested from the worker. */
  texShown: number;
  /** Earliest time to retry loading after a failure. */
  retryAt: number;
  texRequested: number;
  disposables: { dispose(): void }[];
}

export interface ChunkStats {
  loaded: number;
  queued: number;
  lodCounts: number[];
}

const DOOR_GEO = new THREE.PlaneGeometry(2.2, 2.5);
const DOOR_MAT = new THREE.MeshStandardMaterial({ color: 0xbfe3ff, emissive: 0xffe8b0, emissiveIntensity: 0.9, roughness: 0.1, metalness: 0.2 });
const RING_GEO = new THREE.RingGeometry(1.0, 1.35, 32).rotateX(-Math.PI / 2);
const RING_MAT = new THREE.MeshBasicMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.55, depthWrite: false });
const GARAGE_DOOR_GEO = new THREE.PlaneGeometry(4, 3.2);
const GARAGE_DOOR_MAT = new THREE.MeshStandardMaterial({ color: 0x3a3f45, emissive: 0xff8a1f, emissiveIntensity: 0.35, roughness: 0.5, metalness: 0.4 });
const GARAGE_RING_GEO = new THREE.RingGeometry(2.6, 3.1, 40).rotateX(-Math.PI / 2);
const GARAGE_RING_MAT = new THREE.MeshBasicMaterial({ color: 0xff9a2e, transparent: true, opacity: 0.6, depthWrite: false });

export class ChunkManager {
  /** Chunks closer than this (to the chunk's nearest edge) are kept loaded. */
  viewDistance = 1500;
  /** Per-frame time budget for building meshes, in ms. */
  budgetMs = 6;
  readonly root = new THREE.Group();
  private lods = DESKTOP_LODS;

  /** Lighter settings for phones: shorter view distance, smaller ground textures. */
  /** Phones: fewer shadows and details. */
  private mobile = false;

  useMobileProfile() {
    this.mobile = true;
    this.viewDistance = 1000;
    this.budgetMs = 4;
    this.lods = [
      { maxDist: 200, stride: 1, tex: 512, trees: 1 }, // simple trees everywhere on phones
      { maxDist: 500, stride: 5, tex: 128, trees: 1 },
      { maxDist: Infinity, stride: 5, tex: 64, trees: 1 },
    ];
  }

  /** Low preset: shorter view, smaller ground textures, shorter building steps. */
  setLow(low: boolean) {
    if (this.mobile) return;
    this.viewDistance = low ? 1000 : 1500;
    this.budgetMs = low ? 3 : 6;
    const lods = low ? LOW_LODS : DESKTOP_LODS;
    if (lods === this.lods) return;
    this.lods = lods;
    // Ground textures of another size are painted again.
    for (const st of this.states.values()) if (st.lod >= 0 && st.texRequested !== lods[st.lod].tex) st.texRequested = 0;
    if (this.field) this.field.mesh.visible = !low;
  }
  private states = new Map<string, ChunkState>();
  private terrainMaterials = new Map<string, THREE.MeshStandardMaterial>();
  readonly painter = new GroundPainter();
  /** Ground textures painted by the worker, waiting to be uploaded (one per frame). */
  private readyTextures: { st: ChunkState; size: number; tex: THREE.Texture }[] = [];
  /** Uploads a texture to the GPU right away (set by the game; spreads upload cost over frames). */
  uploadTexture?: (t: THREE.Texture) => void;
  private placeholder: THREE.Texture;

  constructor(private world: WorldData, private heights: HeightField, private mats: Materials) {
    // 1x1 meadow-coloured texture so the ground material keeps the same shader while waiting.
    const data = new Uint8Array([111, 143, 74, 255]);
    this.placeholder = new THREE.DataTexture(data, 1, 1);
    this.placeholder.colorSpace = THREE.SRGBColorSpace;
    this.placeholder.needsUpdate = true;
  }

  /** Set to false once shared inputs (e.g. the ground photo) are ready. */
  paused = true;

  private field?: GrassField;
  private fieldDirty = false;

  private updateField(viewer: THREE.Vector3) {
    if (!realism || this.mobile || settings.quality === 'low') return;
    if (!this.field) this.root.add((this.field = new GrassField(this.heights)).mesh);
    const near = [...this.states.values()].filter((s) => s.grassSpots && s.lod === 0 && viewer.x > s.rect.minX - 55 && viewer.x < s.rect.maxX + 55 && viewer.z > s.rect.minZ - 55 && viewer.z < s.rect.maxZ + 55);
    this.field.update(viewer, near.map((s) => s.grassSpots!), this.fieldDirty);
    this.fieldDirty = false;
  }

  update(viewer: THREE.Vector3) {
    if (this.paused) return;
    this.updateField(viewer);
    const m = this.world.manifest;
    const { minX: X0, minZ: Z0 } = m.bounds, S = m.chunkSize;
    const reach = this.viewDistance + HYSTERESIS;
    const rectDist = (minX: number, minZ: number) => Math.hypot(Math.max(minX - viewer.x, 0, viewer.x - (minX + S)), Math.max(minZ - viewer.z, 0, viewer.z - (minZ + S)));
    // Far chunks go first (only the area around the viewer is scanned below).
    for (const [key, st] of this.states) if (rectDist(st.rect.minX, st.rect.minZ) > reach) this.unload(key, st);
    const cxa = Math.max(0, Math.floor((viewer.x - reach - X0) / S)), cxb = Math.min(m.chunksX - 1, Math.floor((viewer.x + reach - X0) / S));
    const cza = Math.max(0, Math.floor((viewer.z - reach - Z0) / S)), czb = Math.min(m.chunksZ - 1, Math.floor((viewer.z + reach - Z0) / S));
    // 1. Decide which chunks are wanted and at which LOD.
    for (let cz = cza; cz <= czb; cz++) {
      for (let cx = cxa; cx <= cxb; cx++) {
        const minX = X0 + cx * S, minZ = Z0 + cz * S;
        const d = rectDist(minX, minZ);
        const key = `${cx},${cz}`;
        let st = this.states.get(key);
        if (d > this.viewDistance + (st ? HYSTERESIS : 0)) {
          if (st) this.unload(key, st);
          continue;
        }
        if (!this.world.chunkInfo(cx, cz)) continue;
        if (!st) {
          st = { cx, cz, rect: { minX, minZ, maxX: minX + S, maxZ: minZ + S }, loading: false, lod: -1, wantLod: 0, collisionMeshes: [], propBoxes: [], lamps: [], texShown: 0, texRequested: 0, retryAt: 0, disposables: [] };
          this.states.set(key, st);
        }
        // LOD with hysteresis around the current level.
        let lod = this.lods.findIndex((l) => d < l.maxDist);
        if (st.lod >= 0 && lod !== st.lod) {
          const keep = lod > st.lod ? d < this.lods[st.lod].maxDist + HYSTERESIS : d > this.lods[lod].maxDist - HYSTERESIS;
          if (keep) lod = st.lod;
        }
        st.wantLod = lod;
        if (!st.data && !st.loading && performance.now() >= st.retryAt) this.load(st);
      }
    }

    // 2. Apply at most one finished ground texture per frame (GPU upload is the costly part).
    const ready = this.readyTextures.shift();
    if (ready) this.applyTexture(ready.st, ready.size, ready.tex);

    // 3. Build the most urgent chunks within the time budget.
    const pending = [...this.states.values()]
      .filter((s) => s.data && (s.lod !== s.wantLod || (s.lod >= 0 && s.texRequested === 0)))
      .sort((a, b) => a.wantLod - b.wantLod || dist2(a, viewer) - dist2(b, viewer));
    const t0 = performance.now();
    for (const st of pending) {
      this.build(st);
      if (performance.now() - t0 > this.budgetMs) break;
    }
  }

  /** Collision data for a chunk once it has been built (null until then). */
  physicsSource(cx: number, cz: number): PhysicsChunkSource | null {
    const st = this.states.get(`${cx},${cz}`);
    if (!st || !st.data || st.lod < 0) return null;
    return {
      heights: st.data.heights, n: st.data.n, minX: st.rect.minX, minZ: st.rect.minZ,
      size: this.world.manifest.chunkSize, meshes: st.collisionMeshes, boxes: st.propBoxes,
    };
  }

  private groundAt = (x: number, z: number) => this.heights.sample(x, z);

  /** Rebuilds all name signs (after switching real/generic names). */
  rebuildSigns() {
    for (const st of this.states.values()) {
      if (!st.group || !st.data || !st.signs) continue;
      st.group.remove(st.signs.group);
      st.signs.dispose();
      st.signs = buildSigns(st.data.data, this.groundAt);
      st.signs.group.visible = st.lod <= 1;
      st.group.add(st.signs.group);
    }
  }

  /** The kind of road under a point ('track', 'residential' …), or null off-road. */
  roadAt(x: number, z: number): string | null {
    const st = this.states.get(`${Math.floor((x - this.world.manifest.bounds.minX) / this.world.manifest.chunkSize)},${Math.floor((z - this.world.manifest.bounds.minZ) / this.world.manifest.chunkSize)}`);
    if (!st?.data) return null;
    let best: string | null = null, bd = Infinity;
    for (const r of st.data.data.roads) {
      if (r.tunnel || r.bridge) continue;
      const p = r.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (z - p[i + 1]) * dz) / l2));
        const d = Math.hypot(p[i] + dx * t - x, p[i + 1] + dz * t - z) - r.w / 2;
        if (d < 0.5 && d < bd) { bd = d; best = r.kind; }
      }
    }
    return best;
  }

  /** Walk-in store entrances within `radius` of a point. */
  entrancesNear(p: THREE.Vector3, radius: number, kind: StoreEntrance['kind'] = 'store'): (StoreEntrance & { y: number })[] {
    const out: (StoreEntrance & { y: number })[] = [];
    for (const st of this.states.values()) for (const e of st.entrances ?? []) if (e.kind === kind && Math.hypot(e.x - p.x, e.z - p.z) < radius) out.push(e);
    return out;
  }

  /** Litter bins within `radius` of a point (searchable for money). */
  /** Called with each chunk's data when it loads (the minimap paints it). */
  onChunkData?: (data: import('./format.ts').ChunkData) => void;

  /** Every chunk loaded so far (for painting the map after it is created). */
  loadedData(): import('./format.ts').ChunkData[] {
    return [...this.states.values()].flatMap((s) => (s.data ? [s.data.data] : []));
  }

  /** A car drove through (x, z): knocks over traffic signs there. Returns how many fell. */
  knockSigns(x: number, z: number, radius: number, dx: number, dz: number): number {
    let n = 0;
    for (const st of this.states.values()) {
      const r = st.rect;
      if (!st.signItems || x < r.minX - radius || x > r.maxX + radius || z < r.minZ - radius || z > r.maxZ + radius) continue;
      n += st.signItems.knock(x, z, radius, dx, dz);
    }
    return n;
  }

  /** Falling / standing-up animation of knocked-over signs. */
  updateSigns(dt: number) {
    for (const st of this.states.values()) st.signItems?.update(dt);
  }

  binsNear(p: THREE.Vector3, radius: number): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    for (const st of this.states.values()) for (const b of st.bins ?? []) if (b.distanceTo(p) < radius) out.push(b);
    return out;
  }

  /** Street lamp light positions in all built chunks (for night lighting). */
  lampSpots(): LampSpot[] {
    const out: LampSpot[] = [];
    for (const st of this.states.values()) out.push(...st.lamps);
    return out;
  }

  stats(): ChunkStats {
    const lodCounts = this.lods.map(() => 0);
    let loaded = 0, queued = 0;
    for (const s of this.states.values()) {
      if (s.lod >= 0) {
        loaded++;
        lodCounts[s.lod]++;
      }
      if (s.lod !== s.wantLod || s.texShown !== s.texRequested) queued++;
    }
    return { loaded, queued, lodCounts };
  }

  private load(st: ChunkState) {
    st.loading = true;
    this.world.loadChunk(st.cx, st.cz).then(
      (data) => {
        st.loading = false;
        if (this.states.get(`${st.cx},${st.cz}`) !== st) return; // unloaded meanwhile
        st.data = data;
        this.heights.setChunk(st.cx, st.cz, data.heights);
        this.onChunkData?.(data.data);
      },
      (err) => {
        st.loading = false;
        st.retryAt = performance.now() + 5000; // back off instead of retrying every frame
        console.error(`Chunk ${st.cx},${st.cz} failed to load`, err);
      },
    );
  }

  private build(st: ChunkState) {
    const data = st.data!;
    const lod = this.lods[st.wantLod];
    const m = this.world.manifest;
    const { minX, minZ } = st.rect;

    if (!st.group) {
      // First build: static content that does not depend on LOD.
      st.group = new THREE.Group();
      st.group.name = `chunk ${st.cx},${st.cz}`;
      // Hand-placed scene details (paved square, extra trees) join the chunk's own data.
      const scene = sceneFor(st.rect);
      data.data.areas.push(...scene.areas);
      data.data.trees.push(...scene.trees);
      if (scene.marks.length) data.data.marks = scene.marks;
      if (scene.pylons.length) data.data.pylons = scene.pylons;
      const bGeo = buildBuildingsGeometry(data.data.buildings);
      if (bGeo) {
        const mesh = new THREE.Mesh(bGeo, [this.mats.walls, this.mats.roofs, this.mats.flatRoofs]);
        mesh.castShadow = mesh.receiveShadow = true;
        st.group.add(mesh);
        st.disposables.push(bGeo);
        st.collisionMeshes.push(bGeo.attributes.position.array as Float32Array);
      }
      const dGeo = buildBuildingDetails(data.data);
      if (dGeo) {
        st.details = new THREE.Mesh(dGeo, this.mats.buildingDetails);
        st.details.receiveShadow = true;
        st.details.castShadow = !this.mobile;
        st.group.add(st.details);
        st.disposables.push(dGeo);
      }
      const wGeo = buildWaterGeometry(data.data, st.rect, this.heights);
      if (wGeo) {
        const mesh = new THREE.Mesh(wGeo, this.mats.water);
        mesh.receiveShadow = true;
        mesh.renderOrder = 1;
        st.group.add(mesh);
        st.disposables.push(wGeo);
      }
      const brGeo = buildBridgeGeometry(data.data, st.rect);
      if (brGeo) {
        const mesh = new THREE.Mesh(brGeo, [this.mats.bridgeDeck, this.mats.bridge, this.mats.bridgeRail]);
        mesh.castShadow = mesh.receiveShadow = true;
        st.group.add(mesh);
        st.disposables.push(brGeo);
        st.collisionMeshes.push(brGeo.attributes.position.array as Float32Array);
      }
      st.signs = buildSigns(data.data, this.groundAt);
      // Walk-in stores: a lit glass door on the facade and a ring on the pavement.
      st.entrances = storeEntrances(data.data).map((e) => ({ ...e, y: this.heights.sample(e.x, e.z) }));
      for (const e of st.entrances) {
        const garage = e.kind === 'garage';
        const back = garage ? 3.15 : 0.85;
        const door = new THREE.Mesh(garage ? GARAGE_DOOR_GEO : DOOR_GEO, garage ? GARAGE_DOOR_MAT : DOOR_MAT);
        door.position.set(e.x - e.nx * back, e.y + (garage ? 1.6 : 1.25), e.z - e.nz * back);
        door.rotation.y = Math.atan2(e.nx, e.nz);
        const ring = new THREE.Mesh(garage ? GARAGE_RING_GEO : RING_GEO, garage ? GARAGE_RING_MAT : RING_MAT);
        ring.position.set(e.x, e.y + 0.07, e.z);
        st.group.add(door, ring);
      }
      st.group.add(st.signs.group);
      const lamps = buildLamps(data.data, st.rect, this.heights, this.mats.props, scene.lamps);
      if (lamps.mesh) {
        st.group.add(lamps.mesh);
        for (const c of lamps.mesh.children) st.disposables.push(c as THREE.InstancedMesh);
      }
      st.lamps = lamps.lamps;
      const props = buildStreetProps(data.data, st.rect, this.heights, scene.props, this.mats);
      st.group.add(props.group);
      st.disposables.push(props);
      st.propsGroup = props.group;
      st.lampMesh = lamps.mesh ?? undefined;
      st.propBoxes = props.boxes;
      const ts = data.data.signs ? buildTrafficSigns(data.data.signs, this.heights) : null;
      if (ts) {
        st.group.add(ts.group);
        st.disposables.push(ts);
        st.trafficSigns = ts.group;
        st.signItems = ts;
      }
      st.bins = props.bins;
      if (scene.extras.length) {
        // Landmark features stay visible at every distance.
        const extras = buildLandmarkExtras(scene.extras, this.heights, this.mats.props, data.data);
        st.group.add(extras.group);
        st.disposables.push(extras);
        st.propBoxes = st.propBoxes.concat(extras.boxes);
      }
      st.trees = new ChunkTrees(data.data.trees, this.heights, this.mats.trees, lod.trees);
      st.group.add(st.trees.group);
      this.root.add(st.group);
    } else {
      st.trees?.setLod(lod.trees);
    }

    // Terrain mesh and ground texture depend on the LOD.
    const prevLod = st.lod >= 0 ? this.lods[st.lod] : undefined;
    if (!prevLod || prevLod.stride !== lod.stride) {
      const geo = buildTerrainGeometry(data, minX, minZ, m.heightStep, lod.stride);
      if (st.terrain) {
        st.terrain.geometry.dispose();
        st.terrain.geometry = geo;
      } else {
        const mat = this.mats.makeGround(this.placeholder);
        this.terrainMaterials.set(`${st.cx},${st.cz}`, mat);
        st.terrain = new THREE.Mesh(geo, mat);
        st.terrain.receiveShadow = true;
        st.terrain.renderOrder = 2; // after the houses, cars and people that hide it
        st.group.add(st.terrain);
      }
    }
    if (st.texRequested !== lod.tex) {
      // Painted in a worker; applied later by update() so this frame stays short.
      const size = lod.tex;
      st.texRequested = size;
      const key = `${st.cx},${st.cz}`;
      this.painter.paint(key, data.data, minX, minZ, m.chunkSize, size).then((tex) => {
        if (!tex) {
          // Superseded or failed: ask again on a later frame if this chunk still needs it.
          if (this.states.get(key) === st && st.texRequested === size) st.texRequested = 0;
          return;
        }
        if (this.states.get(key) !== st || st.texRequested !== size) {
          tex.dispose();
          return;
        }
        this.readyTextures.push({ st, size, tex });
      });
    }
    st.lod = st.wantLod;
    // Small details only where they can be seen.
    if (st.propsGroup) st.propsGroup.visible = st.lod === 0;
    if (st.details) st.details.visible = st.lod === 0;
    if (st.grass) st.grass.visible = st.lod === 0;
    if (st.trafficSigns) st.trafficSigns.visible = st.lod <= 1;
    if (st.lampMesh) st.lampMesh.visible = st.lod <= 1;
    if (st.signs) st.signs.group.visible = st.lod <= 1;
  }

  private applyTexture(st: ChunkState, size: number, tex: THREE.Texture) {
    const mat = this.terrainMaterials.get(`${st.cx},${st.cz}`);
    if (!mat || this.states.get(`${st.cx},${st.cz}`) !== st || st.texRequested !== size) {
      tex.dispose();
      return;
    }
    if (mat.map && mat.map !== this.placeholder) mat.map.dispose();
    // Same material features as before, so no shader recompile is needed.
    mat.map = tex;
    st.texShown = size;
    // Grass tufts come with the detailed texture; coarser textures drop them.
    if (st.grass) {
      st.group?.remove(st.grass);
      st.grass.dispose();
      st.grass = undefined;
    }
    const spots = tex.userData.grass as Float32Array | undefined;
    if (realism) {
      st.grassSpots = spots;
      this.fieldDirty = true;
    } else if (spots && !this.mobile && settings.quality !== 'low' && st.group) {
      st.grass = buildGrass(spots, this.heights) ?? undefined;
      if (st.grass) {
        st.grass.visible = st.lod === 0;
        st.group.add(st.grass);
      }
    }
    this.uploadTexture?.(tex);
  }

  private unload(key: string, st: ChunkState) {
    this.states.delete(key);
    this.painter.cancel(key);
    this.readyTextures = this.readyTextures.filter((r) => {
      if (r.st !== st) return true;
      r.tex.dispose();
      return false;
    });
    this.heights.setChunk(st.cx, st.cz, undefined);
    this.world.unloadChunk(st.cx, st.cz);
    if (st.group) this.root.remove(st.group);
    st.terrain?.geometry.dispose();
    const mat = this.terrainMaterials.get(key);
    if (mat) {
      if (mat.map !== this.placeholder) mat.map?.dispose();
      mat.dispose();
      this.terrainMaterials.delete(key);
    }
    st.trees?.dispose();
    st.grass?.dispose();
    st.signs?.dispose();
    for (const d of st.disposables) d.dispose();
  }
}

function dist2(s: ChunkState, v: THREE.Vector3) {
  const x = (s.rect.minX + s.rect.maxX) / 2 - v.x, z = (s.rect.minZ + s.rect.maxZ) / 2 - v.z;
  return x * x + z * z;
}
