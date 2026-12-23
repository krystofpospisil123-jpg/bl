// Time of day and weather.
//
// The clock runs 1 game hour per real minute (a day lasts 24 minutes). The sun rises in the
// east around 6:00 and sets in the west around 20:00; at night the moon lights the scene
// faintly, stars come out, windows light up, street lamps and car headlights glow (see
// nightU in night.ts). The weather changes every few game hours: clear, cloudy, rain or fog.
// Rain falls as streaks around the camera and wets the roads (wetU), which dry out slowly.
import * as THREE from 'three';
import type { Environment } from './Environment.ts';
import { nightU, wetU } from './night.ts';
import { realism } from './realism.ts';

export type Weather = 'clear' | 'cloudy' | 'rain' | 'storm' | 'fog';
export const WEATHER_LABEL: Record<Weather, string> = { clear: 'Jasno', cloudy: 'Oblačno', rain: 'Déšť', storm: 'Bouřka', fog: 'Mlha' };
const TARGET: Record<Weather, { cloud: number; rain: number; fog: number; light: number }> = {
  clear: { cloud: 0.3, rain: 0, fog: 1, light: 1 },
  cloudy: { cloud: 0.75, rain: 0, fog: 0.85, light: 0.7 },
  rain: { cloud: 0.95, rain: 0.7, fog: 0.55, light: 0.5 },
  storm: { cloud: 1, rain: 1, fog: 0.45, light: 0.35 },
  fog: { cloud: 0.6, rain: 0, fog: 0.18, light: 0.6 },
};

const DAY_HAZE = new THREE.Color(0xa7b7c4), DUSK_HAZE = new THREE.Color(0xd8a27a), NIGHT_HAZE = new THREE.Color(0x0d1320), RAIN_HAZE = new THREE.Color(0x8a939b);
const SUN_DAY = new THREE.Color(0xfff0dc), SUN_LOW = new THREE.Color(0xff9c5c), MOON = new THREE.Color(0x9fb6ff);

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export class DayNight {
  /** Game time in hours (0..24). */
  hours = 10;
  /** Game hours per real second (1 game hour = 1 real minute). */
  speed = 1 / 60;
  weather: Weather = 'clear';
  private next = 4; // game hours until the weather may change
  private cur = { ...TARGET.clear };
  private lastSkyElev = 999;
  private lastCloud = -1;
  readonly stars: THREE.Points;
  readonly rain: THREE.LineSegments;
  private rainMat: THREE.ShaderMaterial;
  private lightning = 0;
  onThunder?: () => void;

  constructor(private env: Environment, scene: THREE.Scene) {
    // Stars: a sphere of points that follows the camera, fading in at night.
    const n = 1800, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      const y = Math.abs(u) * 0.95 + 0.05;
      pos.set([Math.cos(a) * r * 4000, y * 4000, Math.sin(a) * r * 4000], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -1;
    scene.add(this.stars);

    // Rain: streaks in a 70 x 40 x 70 m box that wraps around the camera (done in the shader).
    const drops = 6000, rp = new Float32Array(drops * 6), tip = new Float32Array(drops * 2);
    for (let i = 0; i < drops; i++) {
      const x = Math.random() * 70, y = Math.random() * 40, z = Math.random() * 70;
      rp.set([x, y, z, x, y, z], i * 6);
      tip[i * 2 + 1] = 0.6;
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    rg.setAttribute('tip', new THREE.BufferAttribute(tip, 1));
    this.rainMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uAmount: { value: 0 }, uWind: { value: new THREE.Vector2(1.5, 0.6) } },
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uCam; uniform vec2 uWind;
        attribute float tip; varying float vA;
        void main() {
          vec3 p = position;
          float fall = uTime * 14.0;
          p.y = mod(p.y - fall, 40.0);
          p.x += uWind.x * (40.0 - p.y) * 0.05; p.z += uWind.y * (40.0 - p.y) * 0.05;
          vec3 base = uCam - vec3(35.0, 18.0, 35.0);
          vec3 w = base + mod(p - base, vec3(70.0, 40.0, 70.0));
          // The upper end is added after wrapping, or drops crossing the box edge stretch across it.
          w += vec3(-uWind.x * 0.05, 1.0, -uWind.y * 0.05) * tip;
          vA = 1.0 - smoothstep(20.0, 35.0, length(w.xz - uCam.xz));
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uAmount; varying float vA;
        void main() { gl_FragColor = vec4(0.75, 0.8, 0.88, 0.35 * uAmount * vA); }`,
      transparent: true,
      depthWrite: false,
    });
    this.rain = new THREE.LineSegments(rg, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);
  }

  /** "14:05" */
  get clock(): string {
    const h = Math.floor(this.hours), m = Math.floor((this.hours - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  get night(): number {
    return nightU.value;
  }

  setWeather(w: Weather) {
    this.weather = w;
    this.next = 3 + Math.random() * 6;
  }

  update(dt: number, camera: THREE.Camera, time: number) {
    this.hours = (this.hours + dt * this.speed) % 24;
    // Weather: change now and then (clear most of the time).
    this.next -= dt * this.speed;
    if (this.next <= 0) {
      const r = Math.random();
      this.setWeather(r < 0.42 ? 'clear' : r < 0.67 ? 'cloudy' : r < 0.84 ? 'rain' : r < 0.92 ? 'storm' : 'fog');
    }
    const tgt = TARGET[this.weather];
    const k = Math.min(1, dt * 0.08);
    for (const key of ['cloud', 'rain', 'fog', 'light'] as const) this.cur[key] += (tgt[key] - this.cur[key]) * k;
    // Roads get wet quickly in rain and dry slowly.
    wetU.value = THREE.MathUtils.clamp(wetU.value + (this.cur.rain > 0.15 ? dt * 0.05 : -dt * 0.006), 0, 1);

    // Sun path: up at 5:00, highest (~58°) at 13:00, down at 21:00.
    const h = this.hours;
    const dayT = (h - 5) / 16; // 0 at sunrise (5:00), 1 at sunset (21:00)
    const elev = dayT >= 0 && dayT <= 1 ? Math.sin(dayT * Math.PI) * 58 : -Math.sin(((h - 21 + 24) % 24) / 8 * Math.PI) * 30;
    const azim = 90 + THREE.MathUtils.clamp(dayT, -0.2, 1.2) * 180;
    const day = smooth(-6, 8, elev);
    const night = 1 - smooth(-10, 2, elev);
    nightU.value = night;
    const low = 1 - smooth(4, 22, elev);
    const light = this.cur.light;

    let dir: THREE.Vector3, intensity: number;
    const color = new THREE.Color();
    if (elev > -3) {
      const e = THREE.MathUtils.degToRad(Math.max(elev, 2)), a = THREE.MathUtils.degToRad(azim);
      dir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).normalize();
      intensity = (realism ? 4.4 : 3.4) * day * light;
      color.copy(SUN_DAY).lerp(SUN_LOW, low);
    } else {
      // Moonlight from the south-west, high in the sky.
      dir = new THREE.Vector3(-0.35, 0.8, 0.45).normalize();
      intensity = 0.32 * light;
      color.copy(MOON);
    }
    this.lightning = Math.max(0, this.lightning - dt * 3);
    if (this.weather === 'storm' && Math.random() < dt * 0.08) {
      this.lightning = 1;
      setTimeout(() => this.onThunder?.(), 600 + Math.random() * 1800);
    }
    const haze = new THREE.Color().copy(DAY_HAZE).lerp(DUSK_HAZE, low * day * 0.8).lerp(NIGHT_HAZE, night);
    haze.lerp(RAIN_HAZE.clone().multiplyScalar(0.35 + 0.65 * day), (1 - light) * 0.8);
    if (this.lightning > 0) haze.lerp(new THREE.Color(0xd8e4ff), this.lightning * 0.6);
    const ambient = 0.3 * (0.25 + 0.75 * day) * (0.6 + 0.4 * light) + this.lightning * 1.5;
    const envI = (realism ? 0.75 : 0.45) * (0.12 + 0.88 * day) * (0.5 + 0.5 * light);
    // Rebuilding the sky's environment map is costly: only when the sun moved a little.
    const u = this.env.sky.material.uniforms;
    u.cloudCoverage.value = this.cur.cloud;
    u.cloudDensity.value = 0.45 + this.cur.cloud * 0.4;
    const rebuild = Math.abs(elev - this.lastSkyElev) > 1.5 || Math.abs(this.cur.cloud - this.lastCloud) > 0.1;
    if (rebuild) {
      this.lastSkyElev = elev;
      this.lastCloud = this.cur.cloud;
    }
    this.env.setLighting(elev, azim, { dir, intensity: intensity + this.lightning * 2, color }, ambient, envI, haze, rebuild);
    this.env.fogScale = this.cur.fog;
    this.env.sky.visible = night < 0.97;

    // Stars and rain follow the camera.
    this.stars.position.copy(camera.position);
    (this.stars.material as THREE.PointsMaterial).opacity = night * (1 - this.cur.cloud * 0.8);
    this.stars.visible = night > 0.05;
    this.rain.visible = this.cur.rain > 0.02;
    this.rainMat.uniforms.uTime.value = time;
    this.rainMat.uniforms.uCam.value.copy(camera.position);
    this.rainMat.uniforms.uAmount.value = this.cur.rain;
  }

  /** Rain strength 0..1 (for sounds and wipers). */
  get raining(): number {
    return this.cur.rain;
  }
}
