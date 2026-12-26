// Lights after dark: glowing street lamp heads (all lamps in the loaded chunks), a few real
// point lights at the lamps nearest to the camera so the street gets lit, and car lights –
// a headlight beam for your car, glowing headlights and tail lights for every car.
// Everything fades with nightU (0 by day); the light objects always exist (no shader recompiles).
import * as THREE from 'three';
import { nightU } from './night.ts';

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function glowPoints(max: number, size: number, color: number, tex: THREE.Texture) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
  g.setDrawRange(0, 0);
  const m = new THREE.PointsMaterial({ size, map: tex, color, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, toneMapped: false });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  return p;
}

export interface CarLight { pos: THREE.Vector3; yaw: number; halfLength: number; braking?: boolean }

export class NightLights {
  readonly group = new THREE.Group();
  private lampGlow: THREE.Points;
  private carGlow: THREE.Points;
  private pool: THREE.PointLight[] = [];
  private lamps: { x: number; y: number; z: number }[] = [];
  readonly headlight = new THREE.SpotLight(0xfff2d8, 0, 60, 0.55, 0.5, 1.4);

  constructor() {
    const tex = glowTexture();
    this.lampGlow = glowPoints(6000, 2.6, 0xffd9a0, tex);
    this.carGlow = glowPoints(800, 1.1, 0xffffff, tex);
    this.group.add(this.lampGlow, this.carGlow);
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffc98a, 0, 26, 1.6);
      this.pool.push(l);
      this.group.add(l);
    }
    this.headlight.castShadow = false;
    this.group.add(this.headlight, this.headlight.target);
  }

  /** Low preset: two real lamps instead of four (the glowing heads stay). */
  setLow(low: boolean) {
    this.pool.forEach((p, i) => (p.visible = !low || i < 2));
  }

  /** Lamp head positions of the loaded chunks (call when chunks change). */
  setLamps(lamps: { x: number; y: number; z: number }[]) {
    this.lamps = lamps;
    const pos = this.lampGlow.geometry.getAttribute('position') as THREE.BufferAttribute;
    const col = this.lampGlow.geometry.getAttribute('color') as THREE.BufferAttribute;
    const n = Math.min(lamps.length, pos.count);
    for (let i = 0; i < n; i++) {
      pos.setXYZ(i, lamps[i].x, lamps[i].y - 0.15, lamps[i].z);
      col.setXYZ(i, 1, 1, 1);
    }
    pos.needsUpdate = col.needsUpdate = true;
    this.lampGlow.geometry.setDrawRange(0, n);
  }

  update(camera: THREE.Camera, player: CarLight | null, cars: CarLight[]) {
    const night = nightU.value;
    (this.lampGlow.material as THREE.PointsMaterial).opacity = night * 0.9;
    (this.carGlow.material as THREE.PointsMaterial).opacity = night;
    this.lampGlow.visible = this.carGlow.visible = night > 0.02;
    // The nearest lamps light the street for real.
    const c = camera.position;
    const near = night > 0.05 ? this.lamps.map((l) => ({ l, d: (l.x - c.x) ** 2 + (l.z - c.z) ** 2 })).sort((a, b) => a.d - b.d).slice(0, this.pool.length) : [];
    this.pool.forEach((p, i) => {
      const n = near[i];
      p.intensity = n ? 60 * night : 0;
      if (n) p.position.set(n.l.x, n.l.y - 0.4, n.l.z);
    });
    // Car lights: two headlights and two tail lights per car.
    const pos = this.carGlow.geometry.getAttribute('position') as THREE.BufferAttribute;
    const col = this.carGlow.geometry.getAttribute('color') as THREE.BufferAttribute;
    let k = 0;
    const all = player ? [player, ...cars] : cars;
    if (night > 0.02) {
      for (const car of all) {
        if (k + 4 > pos.count) break;
        const s = Math.sin(car.yaw), co = Math.cos(car.yaw), L = car.halfLength;
        for (const side of [-0.62, 0.62]) {
          const rx = co * side, rz = -s * side;
          pos.setXYZ(k, car.pos.x + s * (L - 0.1) + rx, car.pos.y - 0.05, car.pos.z + co * (L - 0.1) + rz);
          col.setXYZ(k++, 1, 0.95, 0.82);
          pos.setXYZ(k, car.pos.x - s * (L - 0.05) + rx, car.pos.y + 0.02, car.pos.z - co * (L - 0.05) + rz);
          const b = car.braking ? 1 : 0.45;
          col.setXYZ(k++, b, 0.04, 0.03);
        }
      }
    }
    pos.needsUpdate = col.needsUpdate = true;
    this.carGlow.geometry.setDrawRange(0, k);
    // Your car's headlight beam.
    if (player && night > 0.05) {
      const s = Math.sin(player.yaw), co = Math.cos(player.yaw);
      this.headlight.intensity = 400 * night;
      this.headlight.position.set(player.pos.x + s * player.halfLength, player.pos.y + 0.1, player.pos.z + co * player.halfLength);
      this.headlight.target.position.set(player.pos.x + s * (player.halfLength + 20), player.pos.y - 1.2, player.pos.z + co * (player.halfLength + 20));
    } else this.headlight.intensity = 0;
  }
}
