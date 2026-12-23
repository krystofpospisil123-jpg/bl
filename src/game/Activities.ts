// GTA-style activities around the map:
//  • Jobs (J menu): taxi, pizza delivery, courier, tow truck – pick up at a marker, drive to the
//    destination, get paid by distance and speed. Jobs chain until you stop them.
//  • Street races: four routes (e.g. Blansko → Jedovnice). Stop in the purple start ring, three
//    rivals start with you, checkpoints along the route; prize money for a podium, best times kept.
//  • Fuel: cars burn fuel; at petrol stations stop in the ring to fill up or use the car wash.
//  • ATMs at banks and petrol stations: deposit cash in the bank (safe from fines) or withdraw.
//  • 40 hidden golden stalactites (Sošky krasu) and stunt jumps (ramps and any big jump pays).
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { RoadGraph, Poi } from '../world/format.ts';
import type { HeightField } from '../world/HeightField.ts';
import type { Navigation } from '../ui/Navigation.ts';
import { CarModel } from '../vehicle/CarModel.ts';
import { CAR_GROUND, type CarType } from '../assets/models.ts';
import { HumanCrowd, idlePose, restPose, type Outfit } from '../character/HumanRig.ts';
import { formatKc } from '../combat/Arsenal.ts';

type Rapier = typeof RAPIER_NS;

export interface ActCar {
  position: THREE.Vector3;
  yaw: number;
  speed: number;
  /** Wheels touching the ground (for jumps). */
  grounded: boolean;
}

export interface ActContext {
  say(text: string, seconds?: number): void;
  money(): number;
  addMoney(n: number): void;
  sound(kind: 'pickup' | 'cash' | 'beep' | 'go'): void;
  /** 'car' / 'foot' / other. */
  mode(): string;
  car(): ActCar | null;
  playerPos(): THREE.Vector3;
  inside(): boolean;
  setWaypoint(p: { x: number; z: number } | null): void;
  setRoute(r: number[] | null, gps: string): void;
  wanted(): number;
  /** Slow motion for `seconds` (stunts). */
  slowMo(seconds: number): void;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const hash = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ------------------------------------------------------------------ markers

class Marker {
  readonly group = new THREE.Group();
  private ring: THREE.Mesh;
  private beam: THREE.Mesh;
  constructor(color: number, radius = 3.2, beamH = 40) {
    this.ring = new THREE.Mesh(new THREE.RingGeometry(radius - 0.5, radius, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7, depthWrite: false, toneMapped: false }));
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.25, radius * 0.25, beamH, 16, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.beam.position.y = beamH / 2;
    this.ring.position.y = 0.08;
    this.group.add(this.ring, this.beam);
  }
  place(x: number, y: number, z: number) {
    this.group.position.set(x, y, z);
    this.group.visible = true;
  }
  hide() {
    this.group.visible = false;
  }
  pulse(t: number) {
    (this.ring.material as THREE.MeshBasicMaterial).opacity = 0.45 + Math.sin(t * 4) * 0.25;
  }
  dispose() {
    for (const m of [this.ring, this.beam]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  }
}

// ------------------------------------------------------------------ data

type JobKind = 'taxi' | 'pizza' | 'courier' | 'tow';
const JOBS: Record<JobKind, { name: string; icon: string; pickup: string; drop: string; rate: number; timed: boolean }> = {
  taxi: { name: 'Taxi', icon: '🚕', pickup: 'Vyzvedni zákazníka', drop: 'Odvez zákazníka do cíle', rate: 1.6, timed: false },
  pizza: { name: 'Rozvoz pizzy', icon: '🍕', pickup: 'Vyzvedni pizzu', drop: 'Doruč pizzu, než vystydne', rate: 1.3, timed: true },
  courier: { name: 'Kurýr', icon: '📦', pickup: 'Vyzvedni balík', drop: 'Doruč balík', rate: 1.1, timed: false },
  tow: { name: 'Odtahovka', icon: '🛻', pickup: 'Dojeď k porouchanému autu', drop: 'Odtáhni auto do servisu', rate: 1.9, timed: false },
};

interface RaceDef { name: string; from: [number, number]; to: [number, number]; via?: [number, number] }
const RACES: RaceDef[] = [
  { name: 'Blansko → Jedovnice', from: [180, -300], to: [8050, 2030] },
  { name: 'Okruh centrem Blanska', from: [-60, 120], to: [-60, 140], via: [700, -600] },
  { name: 'Kuničky sprint', from: [900, -1500], to: [2650, -7990] },
  { name: 'Krasové serpentiny', from: [4970, -1930], to: [8560, -2180] },
];

const OUTFITS: Outfit[] = [
  { skin: 0xe8c0a0, hair: 0x3a2a1e, top: 0x2f5a8a, legs: 0x2e3442, shoes: 0x1f1f1f, hairStyle: 'short' },
  { skin: 0xf1d0b5, hair: 0xc9a66b, top: 0xc8102e, legs: 0x1e1e22, shoes: 0x8a1f1f, female: true, hairStyle: 'ponytail', build: 0.85 },
  { skin: 0xd6a684, hair: 0x1d1612, top: 0xe7e2d6, legs: 0x4a5a7a, shoes: 0x2a3550, hairStyle: 'cap' },
];

interface Rival { model: CarModel; dist: number; speed: number; top: number; done: number | null }

/** Price of a litre of petrol (Kč). */
const LITRE = 39;
const BANK_KEY = 'blansko-bank';
const COLLECT_KEY = 'blansko-sosky';
const RACE_KEY = 'blansko-race-best';
const STUNT_KEY = 'blansko-stunts';
const read = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

export class Activities {
  readonly group = new THREE.Group();
  private menu = document.createElement('div');
  private panel = document.createElement('div');
  menuOpen = false;
  panelOpen: 'fuel' | 'atm' | null = null;
  private time = 0;

  // Jobs
  private job: { kind: JobKind; stage: 'pickup' | 'drop'; x: number; z: number; from: THREE.Vector3; timer: number; limit: number; stop: number; done: number; earned: number } | null = null;
  private jobMarker = new Marker(0xffd21e);
  private passenger = new HumanCrowd(1, false);
  private towCar: CarModel | null = null;
  private pose = restPose();

  /** Bridge points of the road graph -> height of the deck. */
  private decks = new Map<string, number>();

  // Races
  private race: { def: RaceDef; idx: number; route: number[]; cum: number[]; checkpoints: number[]; next: number; stage: 'to-start' | 'wait' | 'count' | 'run'; t: number; wait: number; rivals: Rival[]; player: number } | null = null;
  private raceMarker = new Marker(0xb45cff, 5, 60);
  private best: Record<string, number> = JSON.parse(read(RACE_KEY, '{}'));

  // Fuel, ATMs
  /** Fuel of the car you drive (0..1); the game swaps it when you change cars. */
  fuel = 1;
  private stations: Poi[] = [];
  private atms: Poi[] = [];
  private stationMarkers = new Map<number, Marker>();
  private lastCarPos: THREE.Vector3 | null = null;
  bank = Number(read(BANK_KEY, '0')) || 0;

  // Collectibles and stunts
  private spots: { x: number; z: number }[] = [];
  private found = new Set<number>(JSON.parse(read(COLLECT_KEY, '[]')));
  private statues = new Map<number, THREE.Group>();
  private statueGeo = new THREE.ConeGeometry(0.35, 1.3, 7);
  private statueMat = new THREE.MeshStandardMaterial({ color: 0xffc83a, emissive: 0x8a5a00, emissiveIntensity: 0.8, metalness: 0.9, roughness: 0.25 });
  private ramps: { x: number; z: number; yaw: number; built?: { mesh: THREE.Mesh; body: RAPIER_NS.RigidBody } }[] = [];
  private rampMat = new THREE.MeshStandardMaterial({ color: 0xd7d2c4, roughness: 0.7 });
  private rampStripe = new THREE.MeshStandardMaterial({ color: 0xe0a21a, roughness: 0.6 });
  private air: { t: number; from: THREE.Vector3; maxY: number } | null = null;
  private stuntsDone = Number(read(STUNT_KEY, '0')) || 0;

  constructor(private ctx: ActContext, private drive: RoadGraph, walk: RoadGraph, private nav: Navigation, private heights: HeightField, pois: Poi[], private R: Rapier, private world: RAPIER_NS.World) {
    this.group.add(this.jobMarker.group, this.raceMarker.group, this.passenger.group);
    this.jobMarker.hide();
    this.raceMarker.hide();
    this.passenger.setOutfit(0, OUTFITS[0]);
    this.passenger.count = 0;
    // OSM maps many of these inside the building: use the spot outside where you can get to them.
    pois = pois.map((p) => ({ ...p, x: p.ax ?? p.x, z: p.az ?? p.z }));
    this.stations = pois.filter((p) => p.kind === 'fuel');
    // Height of the road deck where it runs over a bridge.
    for (const e of drive.edges) for (let i = 0; i < e.pts.length; i += 3) {
      if (e.pts[i + 1] > heights.sample(e.pts[i], e.pts[i + 2]) + 1.5) this.decks.set(deckKey(e.pts[i], e.pts[i + 2]), e.pts[i + 1]);
    }
    this.atms = [...pois.filter((p) => p.kind === 'bank' || p.kind === 'atm'), ...this.stations];
    // 40 statues spread over the map at walkable places, deterministic.
    const n = walk.nodes.length / 3;
    const cand: { x: number; z: number }[] = [];
    for (let i = 0; i < n; i++) if (hash(i) < 0.08) cand.push({ x: walk.nodes[i * 3], z: walk.nodes[i * 3 + 2] });
    for (const c of cand) {
      if (this.spots.length >= 40) break;
      if (this.spots.every((s) => Math.hypot(s.x - c.x, s.z - c.z) > 350)) this.spots.push(c);
    }
    // Ramps on long straight country roads outside Blansko.
    const edges = drive.edges.map((e, i) => ({ e, i })).filter(({ e }) => (e.kind === 'unclassified' || e.kind === 'tertiary' || e.kind === 'residential') && e.len > 70);
    for (const { e, i } of edges) {
      if (this.ramps.length >= 8) break;
      const p = e.pts, k = Math.floor(p.length / 6) * 3;
      if (k + 3 >= p.length) continue;
      const x = p[k], z = p[k + 2], dx = p[k + 3] - x, dz = p[k + 5] - z;
      if (Math.hypot(x, z) < 1700 || hash(i + 3) > 0.25) continue;
      if (this.ramps.some((r) => Math.hypot(r.x - x, r.z - z) < 1200)) continue;
      this.ramps.push({ x, z, yaw: Math.atan2(dx, dz) });
    }
    this.menu.id = 'jobs';
    this.menu.hidden = true;
    this.panel.id = 'actpanel';
    this.panel.hidden = true;
    document.body.append(this.menu, this.panel);
    this.menu.addEventListener('click', (e) => this.onMenu(e));
    this.panel.addEventListener('click', (e) => this.onPanel(e));
  }

  // ------------------------------------------------------------ helpers

  /** A random point on a road 'min'..'max' metres (straight line) from p. */
  private roadPoint(p: THREE.Vector3, min: number, max: number): { x: number; z: number } | null {
    // Collect every fitting point first: random picks over the whole map often found none in the outskirts.
    const found: { x: number; z: number }[] = [];
    for (const e of this.drive.edges) {
      if (e.kind === 'service') continue;
      for (let k = 0; k < e.pts.length; k += 3) {
        const x = e.pts[k], z = e.pts[k + 2], d = Math.hypot(x - p.x, z - p.z);
        if (d >= min && d <= max) found.push({ x, z });
      }
    }
    return found[Math.floor(Math.random() * found.length)] ?? null;
  }

  /** Ground height; at a bridge point of the road graph, the deck. */
  private ground(x: number, z: number) {
    return this.decks.get(deckKey(x, z)) ?? this.heights.sample(x, z);
  }

  /** Map marks for the minimap / big map. */
  marks(): { pos: THREE.Vector3; label: string; color: string; name: string }[] {
    const out = this.stations.map((s) => ({ pos: new THREE.Vector3(s.x, 0, s.z), label: 'P', color: '#ff6b3d', name: s.name ?? 'Čerpací stanice' }));
    if (!this.race && !this.job) for (const r of RACES) out.push({ pos: new THREE.Vector3(r.from[0], 0, r.from[1]), label: 'R', color: '#b45cff', name: `Závod: ${r.name}` });
    return out;
  }

  get busy() {
    return !!this.job || !!this.race;
  }

  /** Prompt text for the HUD (or ''). */
  prompt(): string {
    if (this.nearAtm() && this.ctx.mode() === 'foot' && !this.panelOpen) return 'F – bankomat';
    if (this.race?.stage === 'wait') return 'Stůj v kruhu – závod za chvíli začne';
    return '';
  }

  nearAtm(): boolean {
    const p = this.ctx.playerPos();
    return this.atms.some((a) => Math.hypot(a.x - p.x, a.z - p.z) < 4);
  }

  // ------------------------------------------------------------ menu (J)

  toggleMenu() {
    this.menuOpen = !this.menuOpen;
    this.menu.hidden = !this.menuOpen;
    if (this.menuOpen) {
      document.exitPointerLock?.();
      this.renderMenu();
    }
  }

  private renderMenu() {
    const job = this.job, race = this.race;
    const jobs = (Object.keys(JOBS) as JobKind[]).map((k) => `<button data-a="job" data-k="${k}" ${job || race ? 'disabled' : ''}><i>${JOBS[k].icon}</i><b>${JOBS[k].name}</b><small>${k === 'pizza' ? 'na čas, spropitné za rychlost' : k === 'tow' ? 'nejlíp placená, auto táhneš za sebou' : k === 'taxi' ? 'platí podle vzdálenosti' : 'klidná práce'}</small></button>`).join('');
    const races = RACES.map((r, i) => {
      const b = this.best[r.name];
      return `<button data-a="race" data-i="${i}" ${job || race ? 'disabled' : ''}><i>🏁</i><b>${r.name}</b><small>${b ? `nejlepší čas ${fmtTime(b)}` : 'zatím nejetý'} · výhra 3 000 Kč</small></button>`;
    }).join('');
    this.menu.innerHTML = `<header><h2>Práce a závody</h2><button data-a="close" class="x">✕</button></header>
      ${job ? `<p class="cur">${JOBS[job.kind].icon} Právě děláš: <b>${JOBS[job.kind].name}</b> · hotovo ${job.done} · vyděláno ${formatKc(job.earned)}</p><button data-a="stop" class="stop">Ukončit práci</button>` : ''}
      ${race ? `<p class="cur">🏁 Závod: <b>${race.def.name}</b></p><button data-a="stop" class="stop">Vzdát závod</button>` : ''}
      <h3>Práce (potřebuješ auto)</h3><div class="grid">${jobs}</div>
      <h3>Pouliční závody</h3><div class="grid">${races}</div>
      <h3>Sběratelství</h3><p class="info">🗿 Sošky krasu: <b>${this.found.size}/40</b> (500 Kč za každou) · 🏍️ Skoky: <b>${this.stuntsDone}</b> · 💳 Na účtu: <b>${formatKc(this.bank)}</b></p>`;
  }

  private onMenu(e: Event) {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-a]');
    if (!b) return;
    switch (b.dataset.a) {
      case 'close': return this.toggleMenu();
      case 'stop':
        this.stopAll('Ukončeno.');
        return this.renderMenu();
      case 'job':
        this.startJob(b.dataset.k as JobKind);
        return this.toggleMenu();
      case 'race':
        this.startRace(RACES[Number(b.dataset.i)]);
        return this.toggleMenu();
    }
  }

  stopAll(msg = '') {
    if (this.job) {
      this.ctx.say(`${msg} Práce: ${this.job.done}× hotovo, vyděláno ${formatKc(this.job.earned)}.`, 4);
      this.job = null;
    }
    if (this.race) this.endRace(null);
    this.jobMarker.hide();
    this.passenger.count = 0;
    this.setTow(false);
    this.ctx.setWaypoint(null);
  }

  // ------------------------------------------------------------ jobs

  private startJob(kind: JobKind) {
    const p = this.ctx.playerPos();
    const t = this.roadPoint(p, 120, 600);
    if (!t) return this.ctx.say('Teď tu žádná zakázka není.');
    this.job = { kind, stage: 'pickup', x: t.x, z: t.z, from: p.clone(), timer: 0, limit: 0, stop: 0, done: 0, earned: 0 };
    this.showTarget();
    this.ctx.say(`${JOBS[kind].icon} ${JOBS[kind].pickup} (žlutý kruh, GPS ukazuje cestu)`, 5);
  }

  private showTarget() {
    const j = this.job!;
    this.jobMarker.place(j.x, this.ground(j.x, j.z), j.z);
    this.ctx.setWaypoint({ x: j.x, z: j.z });
    if (j.kind === 'taxi' && j.stage === 'pickup') {
      this.passenger.setOutfit(0, OUTFITS[Math.floor(Math.random() * OUTFITS.length)]);
      this.passenger.count = 1;
    } else this.passenger.count = 0;
    if (j.kind === 'tow' && j.stage === 'pickup') {
      this.towCar?.dispose();
      const types: CarType[] = ['hatch', 'liftback', 'estate', 'city'];
      this.towCar = new CarModel([0x8a2f2f, 0x3a4a6a, 0xb3b7bc, 0x2f6a3a][Math.floor(Math.random() * 4)], types[Math.floor(Math.random() * types.length)]);
      this.towCar.wheelAnchors?.forEach((a, k) => this.towCar!.wheels[k].position.copy(a));
      this.towCar.root.position.set(j.x + 3, this.ground(j.x + 3, j.z) - CAR_GROUND, j.z);
      this.towCar.root.rotation.y = Math.random() * 6;
      this.group.add(this.towCar.root);
    }
  }

  private setTow(on: boolean) {
    if (!on && this.towCar) {
      this.towCar.dispose();
      this.towCar = null;
    }
  }

  private updateJob(dt: number) {
    const j = this.job;
    if (!j) return;
    const car = this.ctx.car();
    j.timer += dt;
    this.jobMarker.pulse(this.time);
    // Waiting passenger.
    if (this.passenger.count) {
      idlePose(this.pose, this.time);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(j.x + 2.5, this.ground(j.x + 2.5, j.z + 1), j.z + 1), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
      this.passenger.setPose(0, m, this.pose);
      this.passenger.commit();
    }
    // A towed car follows behind yours.
    if (this.towCar && j.stage === 'drop' && car) {
      const back = new THREE.Vector3(-Math.sin(car.yaw), 0, -Math.cos(car.yaw)).multiplyScalar(6.2);
      const tp = car.position.clone().add(back);
      // On a bridge the towed car stays level with yours instead of sinking to the ground below.
      const terrain = this.heights.sample(tp.x, tp.z), level = car.position.y - 0.74;
      this.towCar.root.position.set(tp.x, (car.grounded && level > terrain + 1.5 ? level : terrain) - CAR_GROUND + 0.15, tp.z);
      this.towCar.root.rotation.set(-0.08, car.yaw, 0);
    }
    if (j.stage === 'drop' && j.limit) {
      const left = j.limit - j.timer;
      this.ctx.setRoute(null, `${JOBS[j.kind].icon} zbývá ${Math.max(0, Math.ceil(left))} s`);
      if (left < 0) {
        this.ctx.say('Pizza vystydla, zákazník nezaplatil. Zkus další.', 4);
        return this.nextJob();
      }
    }
    if (!car || this.ctx.mode() !== 'car') return;
    const d = Math.hypot(car.position.x - j.x, car.position.z - j.z);
    if (d < 5 && Math.abs(car.speed) < 2.5) {
      j.stop += dt;
      if (j.stop < 1.2) return;
      j.stop = 0;
      if (j.stage === 'pickup') {
        const p = car.position.clone();
        const far = j.kind === 'pizza' ? [300, 1100] : j.kind === 'tow' ? [500, 1800] : [400, 2200];
        const t = this.roadPoint(p, far[0], far[1]);
        if (!t) return;
        j.stage = 'drop';
        j.from = p;
        j.x = t.x;
        j.z = t.z;
        j.timer = 0;
        const dist = Math.hypot(t.x - p.x, t.z - p.z);
        j.limit = JOBS[j.kind].timed ? Math.round(dist / 9 + 25) : 0;
        this.showTarget();
        this.ctx.sound('beep');
        this.ctx.say(`${JOBS[j.kind].icon} ${JOBS[j.kind].drop}${j.limit ? ` – máš ${j.limit} s` : ''}`, 4);
      } else {
        const dist = Math.hypot(j.x - j.from.x, j.z - j.from.z);
        const speedBonus = j.limit ? Math.max(0, (j.limit - j.timer) * 4) : Math.max(0, 120 - j.timer) * 2;
        const pay = Math.round((80 + dist * JOBS[j.kind].rate * 0.5 + speedBonus) / 10) * 10;
        this.ctx.addMoney(pay);
        this.ctx.sound('cash');
        j.done++;
        j.earned += pay;
        this.ctx.say(`${JOBS[j.kind].icon} Hotovo! +${formatKc(pay)}${speedBonus > 30 ? ' (i se spropitným)' : ''}`, 4);
        this.nextJob();
      }
    } else j.stop = 0;
  }

  private nextJob() {
    const j = this.job!;
    this.setTow(false);
    const p = this.ctx.car()?.position ?? this.ctx.playerPos();
    const t = this.roadPoint(p, 150, 700);
    if (!t) return this.stopAll();
    Object.assign(j, { stage: 'pickup', x: t.x, z: t.z, timer: 0, limit: 0, stop: 0 });
    this.ctx.setRoute(null, '');
    this.showTarget();
  }

  // ------------------------------------------------------------ races

  private startRace(def: RaceDef) {
    const go = def.via ? [...(this.nav.route(def.from[0], def.from[1], def.via[0], def.via[1], true) ?? []), ...(this.nav.route(def.via[0], def.via[1], def.to[0], def.to[1], true) ?? [])]
      : this.nav.route(def.from[0], def.from[1], def.to[0], def.to[1], true);
    if (!go || go.length < 6) return this.ctx.say('Trasa závodu se nedá najít.');
    const cum = [0];
    for (let i = 2; i < go.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(go[i] - go[i - 2], go[i + 1] - go[i - 1]));
    const total = cum[cum.length - 1];
    const checkpoints: number[] = [];
    for (let d = 250; d < total - 50; d += 250) checkpoints.push(d);
    checkpoints.push(total);
    this.race = { def, idx: 0, route: go, cum, checkpoints, next: 0, stage: 'to-start', t: 0, wait: 0, rivals: [], player: 0 };
    this.raceMarker.place(def.from[0], this.ground(def.from[0], def.from[1]), def.from[1]);
    this.ctx.setWaypoint({ x: def.from[0], z: def.from[1] });
    this.ctx.say(`🏁 ${def.name}: dojeď na start (fialový kruh) a zastav.`, 5);
  }

  /** Point and heading at distance d along the race route. */
  private along(d: number): { x: number; y: number; z: number; yaw: number; curve: number } {
    const r = this.race!;
    const c = r.cum;
    let i = 1;
    while (i < c.length - 1 && c[i] < d) i++;
    const t = Math.min(1, Math.max(0, (d - c[i - 1]) / Math.max(0.01, c[i] - c[i - 1])));
    const ax = r.route[(i - 1) * 2], az = r.route[(i - 1) * 2 + 1], bx = r.route[i * 2], bz = r.route[i * 2 + 1];
    const yaw = Math.atan2(bx - ax, bz - az);
    const j = Math.min(c.length - 1, i + 3);
    const yaw2 = Math.atan2(r.route[j * 2] - bx, r.route[j * 2 + 1] - bz);
    let curve = Math.abs(yaw2 - yaw);
    if (curve > Math.PI) curve = 2 * Math.PI - curve;
    // On a bridge follow the deck, elsewhere the terrain.
    const x = ax + (bx - ax) * t, z = az + (bz - az) * t, terrain = this.heights.sample(x, z);
    const deck = this.ground(ax, az) * (1 - t) + this.ground(bx, bz) * t;
    const bridge = this.decks.has(deckKey(ax, az)) || this.decks.has(deckKey(bx, bz));
    return { x, y: bridge ? Math.max(terrain, deck) : terrain, z, yaw, curve };
  }

  private updateRace(dt: number) {
    const r = this.race;
    if (!r) return;
    const car = this.ctx.car();
    this.raceMarker.pulse(this.time);
    const total = r.cum[r.cum.length - 1];
    if (r.stage === 'to-start' || r.stage === 'wait') {
      const ok = car && this.ctx.mode() === 'car' && Math.hypot(car.position.x - r.def.from[0], car.position.z - r.def.from[1]) < 6;
      if (ok && Math.abs(car!.speed) < 2) {
        if (r.stage === 'to-start') {
          r.stage = 'wait';
          r.wait = 0;
          this.ctx.setWaypoint(null);
          // Rivals line up beside you.
          const types: CarType[] = ['rs', 'gt', 'rosso'];
          const s = this.along(4);
          r.rivals = types.map((t, k) => {
            const m = new CarModel([0x1f5fa8, 0xe0b520, 0x2f7a3c][k], t);
            m.wheelAnchors?.forEach((a, q) => m.wheels[q].position.copy(a));
            this.group.add(m.root);
            return { model: m, dist: k === 2 ? -7.5 : -0.01, speed: 0, top: rnd(30, 38) + k * 2.5, done: null };
          });
          void s;
        }
        r.wait += dt;
        if (r.wait > 1.5) {
          r.stage = 'count';
          r.t = 3.5;
        }
      } else if (r.stage === 'wait') r.stage = 'to-start';
    }
    if (r.stage === 'count') {
      const before = Math.ceil(r.t);
      r.t -= dt;
      if (Math.ceil(r.t) !== before && r.t > 0) {
        this.ctx.say(`🏁 ${Math.ceil(r.t)}`, 0.9);
        this.ctx.sound('beep');
      }
      if (r.t <= 0) {
        r.stage = 'run';
        r.t = 0;
        this.ctx.say('🏁 START!', 1.5);
        this.ctx.sound('go');
        this.raceMarker.hide();
      }
    }
    // Rivals drive along the route (slower in bends), lined up until the start.
    for (const [k, rv] of r.rivals.entries()) {
      if (r.stage === 'run' && rv.done === null) {
        const a = this.along(Math.max(0, rv.dist));
        const want = rv.top * (1 - Math.min(0.65, a.curve * 0.9));
        rv.speed += Math.sign(want - rv.speed) * Math.min(Math.abs(want - rv.speed), dt * 7);
        rv.dist += rv.speed * dt;
        if (rv.dist >= total) rv.done = r.t;
      }
      // Grid: two rivals beside you, one behind; before the start (dist < 0) they stand back.
      const a = this.along(Math.max(0, Math.min(total, rv.dist)));
      const side = [-3.4, 3.4, 0][k] ?? 0;
      const back = rv.dist < 0 ? [0, 0, 7.5][k] ?? 0 : 0;
      const x = a.x + Math.cos(a.yaw) * side - Math.sin(a.yaw) * back, z = a.z - Math.sin(a.yaw) * side - Math.cos(a.yaw) * back;
      rv.model.root.position.set(x, (a.y > this.heights.sample(a.x, a.z) + 0.6 ? a.y : this.heights.sample(x, z)) - CAR_GROUND, z);
      rv.model.root.rotation.set(0, a.yaw, 0);
      for (const w of rv.model.wheels) w.rotation.x += rv.speed * dt / 0.33;
    }
    if (r.stage !== 'run' || !car) return;
    r.t += dt;
    // Checkpoints: the next one glows; the rest of the route is the GPS line.
    const cp = r.checkpoints[r.next];
    const c = this.along(cp);
    this.raceMarker.place(c.x, c.y, c.z);
    this.raceMarker.pulse(this.time * 2);
    let i = 0;
    while (i < r.cum.length && r.cum[i] < cp) i++;
    const ahead = r.route.slice(Math.max(0, i - 1) * 2);
    // Your progress: the checkpoint's distance minus how far you still are from it.
    const prog = cp - Math.hypot(car.position.x - c.x, car.position.z - c.z);
    const place = 1 + r.rivals.filter((rv) => rv.done !== null || rv.dist > prog).length;
    this.ctx.setRoute([car.position.x, car.position.z, c.x, c.z, ...ahead.slice(2)], `🏁 ${r.next + 1}/${r.checkpoints.length} · ${fmtTime(r.t)} · ${place}. místo`);
    if (Math.hypot(car.position.x - c.x, car.position.z - c.z) < 14) {
      r.next++;
      this.ctx.sound('beep');
      if (r.next >= r.checkpoints.length) return this.endRace(place);
    }
  }

  private endRace(place: number | null) {
    const r = this.race!;
    for (const rv of r.rivals) rv.model.dispose();
    this.raceMarker.hide();
    this.race = null;
    this.ctx.setRoute(null, '');
    if (place === null) return;
    const prize = [3000, 1500, 500][place - 1] ?? 0;
    if (prize) this.ctx.addMoney(prize);
    const prev = this.best[r.def.name];
    const record = !prev || r.t < prev;
    if (record) {
      this.best[r.def.name] = r.t;
      write(RACE_KEY, JSON.stringify(this.best));
    }
    this.ctx.sound(prize ? 'cash' : 'beep');
    this.ctx.say(`🏁 Cíl! ${place}. místo, čas ${fmtTime(r.t)}${record ? ' – nový rekord!' : ''}${prize ? ` · výhra ${formatKc(prize)}` : ''}`, 6);
  }

  // ------------------------------------------------------------ fuel, ATMs

  private updateFuel(dt: number) {
    const car = this.ctx.car();
    if (!car || this.ctx.mode() !== 'car') {
      this.lastCarPos = null;
    } else {
      if (this.lastCarPos) {
        const d = car.position.distanceTo(this.lastCarPos);
        if (d < 20) this.fuel = Math.max(0, this.fuel - d / 30000); // a full tank lasts ~30 km
      }
      this.lastCarPos = (this.lastCarPos ?? new THREE.Vector3()).copy(car.position);
    }
    // Rings at petrol stations near you; stop in one to fill up.
    const p = this.ctx.playerPos();
    for (const s of this.stations) {
      const near = Math.hypot(s.x - p.x, s.z - p.z) < 250;
      let m = this.stationMarkers.get(s.id);
      if (near && !m) {
        m = new Marker(0xff6b3d, 3.2, 12);
        m.place(s.x, this.ground(s.x, s.z), s.z);
        this.group.add(m.group);
        this.stationMarkers.set(s.id, m);
      } else if (!near && m) {
        m.group.removeFromParent();
        m.dispose();
        this.stationMarkers.delete(s.id);
      }
      m?.pulse(this.time);
    }
    if (car && this.ctx.mode() === 'car') {
      const at = this.stations.find((s) => Math.hypot(s.x - car.position.x, s.z - car.position.z) < 4.5);
      if (at && Math.abs(car.speed) < 1.5) {
        if (!this.panelOpen && !this.fuelDismissed) this.openPanel('fuel');
      } else {
        this.fuelDismissed = false;
        if (this.panelOpen === 'fuel') this.closePanel();
      }
    }
    if (this.panelOpen === 'atm' && !this.nearAtm()) this.closePanel();
  }
  private fuelDismissed = false;

  private fuelPrice() {
    return Math.round((1 - this.fuel) * 50 * LITRE); // 50 l tank
  }

  openAtm() {
    if (this.nearAtm()) this.openPanel('atm');
  }

  private openPanel(kind: 'fuel' | 'atm') {
    this.panelOpen = kind;
    this.panel.hidden = false;
    document.exitPointerLock?.();
    this.renderPanel();
  }

  private closePanel() {
    this.panelOpen = null;
    this.panel.hidden = true;
  }

  private renderPanel(msg = '') {
    if (this.panelOpen === 'fuel') {
      const price = this.fuelPrice();
      this.panel.innerHTML = `<h2>⛽ Čerpací stanice</h2>
        <div class="gauge"><u style="width:${Math.round(this.fuel * 100)}%"></u></div><p>V nádrži: ${Math.round(this.fuel * 50)} l z 50 l</p>
        <button data-a="fill" ${price < 1 || this.ctx.money() < price ? 'disabled' : ''}>Natankovat plnou (${formatKc(price)})</button>
        ${price >= 1 && this.ctx.money() < price ? `<button data-a="some" ${this.ctx.money() < LITRE ? 'disabled' : ''}>Natankovat, na co mám (${Math.floor(this.ctx.money() / LITRE)} l)</button>` : ''}
        <button data-a="wash" ${this.ctx.money() < 150 ? 'disabled' : ''}>Myčka – umýt a opravit plechy (150 Kč)</button>
        <button data-a="close" class="x">Odjet</button>${msg ? `<p class="msg">${msg}</p>` : ''}`;
    } else if (this.panelOpen === 'atm') {
      const cash = this.ctx.money();
      this.panel.innerHTML = `<h2>💳 Bankomat</h2><p>Hotovost: <b>${formatKc(cash)}</b> · na účtu: <b>${formatKc(this.bank)}</b></p>
        <p class="hint">Peníze na účtu ti při smrti ani zatčení nikdo nevezme.</p>
        <button data-a="dep" ${cash < 1 ? 'disabled' : ''}>Vložit všechno (${formatKc(cash)})</button>
        <button data-a="w1" ${this.bank < 1000 ? 'disabled' : ''}>Vybrat 1 000 Kč</button>
        <button data-a="w5" ${this.bank < 5000 ? 'disabled' : ''}>Vybrat 5 000 Kč</button>
        <button data-a="wall" ${this.bank < 1 ? 'disabled' : ''}>Vybrat všechno</button>
        <button data-a="close" class="x">Zavřít</button>${msg ? `<p class="msg">${msg}</p>` : ''}`;
    }
  }

  /** Called by the game for the car wash (repairs dents). */
  onWash?: () => void;

  private onPanel(e: Event) {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-a]');
    if (!b) return;
    const move = (toBank: number) => {
      this.bank += toBank;
      this.ctx.addMoney(-toBank);
      write(BANK_KEY, String(this.bank));
      this.ctx.sound('cash');
    };
    switch (b.dataset.a) {
      case 'close':
        if (this.panelOpen === 'fuel') this.fuelDismissed = true;
        return this.closePanel();
      case 'fill': {
        const price = this.fuelPrice();
        this.ctx.addMoney(-price);
        this.fuel = 1;
        this.ctx.sound('cash');
        return this.renderPanel(`Natankováno za ${formatKc(price)}.`);
      }
      case 'some': {
        const litres = Math.min(Math.floor(this.ctx.money() / LITRE), (1 - this.fuel) * 50);
        this.ctx.addMoney(-Math.round(litres * LITRE));
        this.fuel = Math.min(1, this.fuel + litres / 50);
        this.ctx.sound('cash');
        return this.renderPanel(`Natankováno ${Math.round(litres)} l.`);
      }
      case 'wash':
        this.ctx.addMoney(-150);
        this.onWash?.();
        return this.renderPanel('Auto je čisté a jako nové.');
      case 'dep':
        move(this.ctx.money());
        return this.renderPanel('Vloženo na účet.');
      case 'w1': move(-1000); return this.renderPanel();
      case 'w5': move(-5000); return this.renderPanel();
      case 'wall': move(-this.bank); return this.renderPanel();
    }
  }

  // ------------------------------------------------------------ collectibles, stunts

  private updateCollect() {
    const p = this.ctx.playerPos();
    this.spots.forEach((s, i) => {
      if (this.found.has(i)) return;
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      let g = this.statues.get(i);
      if (d < 180 && !g) {
        g = new THREE.Group();
        const m = new THREE.Mesh(this.statueGeo, this.statueMat);
        m.rotation.x = Math.PI; // a stalactite: point down
        m.position.y = 1.1;
        g.add(m);
        g.position.set(s.x, this.ground(s.x, s.z), s.z);
        this.group.add(g);
        this.statues.set(i, g);
      } else if (d >= 200 && g) {
        g.removeFromParent();
        this.statues.delete(i);
      }
      if (g) {
        g.rotation.y = this.time * 1.5;
        g.children[0].position.y = 1.1 + Math.sin(this.time * 2 + i) * 0.15;
        if (d < 2.5) {
          this.found.add(i);
          write(COLLECT_KEY, JSON.stringify([...this.found]));
          g.removeFromParent();
          this.statues.delete(i);
          this.ctx.addMoney(500);
          this.ctx.sound('pickup');
          this.ctx.say(`🗿 Soška krasu ${this.found.size}/40! +500 Kč${this.found.size === 40 ? ' – máš všechny! Bonus 20 000 Kč' : ''}`, 4);
          if (this.found.size === 40) this.ctx.addMoney(20000);
        }
      }
    });
  }

  private updateRamps() {
    const p = this.ctx.playerPos();
    for (const r of this.ramps) {
      const d = Math.hypot(r.x - p.x, r.z - p.z);
      if (d < 300 && !r.built) {
        // Wedge: 4.4 m wide, 8 m long, 1.7 m high at the end.
        const w = 2.2, L = 8, H = 1.7;
        const v = [[-w, 0, 0], [w, 0, 0], [-w, 0, L], [w, 0, L], [-w, H, L], [w, H, L]];
        const idx = [0, 2, 4, 1, 5, 3, 0, 4, 5, 0, 5, 1, 2, 3, 5, 2, 5, 4, 0, 1, 3, 0, 3, 2];
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(v.flat(), 3));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, this.rampMat);
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(w * 2 + 0.02, 0.12, 0.3), this.rampStripe);
        stripe.position.set(0, H - 0.04, L - 0.2);
        mesh.add(stripe);
        const y = this.ground(r.x, r.z) - 0.05;
        mesh.position.set(r.x, y, r.z);
        mesh.rotation.y = r.yaw;
        mesh.castShadow = mesh.receiveShadow = true;
        this.group.add(mesh);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r.yaw);
        const body = this.world.createRigidBody(this.R.RigidBodyDesc.fixed().setTranslation(r.x, y, r.z).setRotation(q));
        const hull = this.R.ColliderDesc.convexHull(new Float32Array(v.flat()));
        if (hull) this.world.createCollider(hull.setFriction(0.9), body);
        r.built = { mesh, body };
      } else if (d > 360 && r.built) {
        r.built.mesh.removeFromParent();
        r.built.mesh.geometry.dispose();
        this.world.removeRigidBody(r.built.body);
        r.built = undefined;
      }
    }
  }

  private updateStunt(dt: number) {
    const car = this.ctx.car();
    if (!car || this.ctx.mode() !== 'car') {
      this.air = null;
      return;
    }
    if (!car.grounded) {
      if (!this.air) this.air = { t: 0, from: car.position.clone(), maxY: car.position.y };
      this.air.t += dt;
      this.air.maxY = Math.max(this.air.maxY, car.position.y);
      if (this.air.t > 0.7 && this.air.t - dt <= 0.7) this.ctx.slowMo(0.9);
    } else if (this.air) {
      const a = this.air;
      this.air = null;
      const dist = Math.hypot(car.position.x - a.from.x, car.position.z - a.from.z);
      if (a.t > 1.0 && dist > 18) {
        const pay = Math.round((100 + dist * 8 + (a.maxY - a.from.y) * 40) / 10) * 10;
        this.stuntsDone++;
        write(STUNT_KEY, String(this.stuntsDone));
        this.ctx.addMoney(pay);
        this.ctx.sound('cash');
        this.ctx.say(`🏍️ SKVĚLÝ SKOK! ${dist.toFixed(0)} m, ${a.t.toFixed(1)} s ve vzduchu · +${formatKc(pay)}`, 4);
      }
    }
  }

  // ------------------------------------------------------------ frame

  update(dt: number) {
    this.time += dt;
    if (this.ctx.inside()) return;
    this.updateJob(dt);
    this.updateRace(dt);
    this.updateFuel(dt);
    this.updateCollect();
    this.updateRamps();
    this.updateStunt(dt);
  }

  /** Called on death / arrest: jobs and races end. */
  fail() {
    if (this.job || this.race) this.stopAll('Práce přerušena.');
  }

  /** Whether the race / job HUD should own the GPS line. */
  get ownsRoute() {
    return this.race?.stage === 'run' || !!this.job?.limit;
  }
}

const deckKey = (x: number, z: number) => `${x.toFixed(1)},${z.toFixed(1)}`;

function fmtTime(s: number) {
  const m = Math.floor(s / 60), r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}
