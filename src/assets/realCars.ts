// Realistic cars, built by scripts/cars/build_cars.py. The shader reads a
// mask sheet per car type (windows, trim, lamps, panel gaps) and draws the lacquer, lamps, number
// plates and the view through the windows: seats, dashboard and the street behind the car.
import * as THREE from 'three';
import { isLow } from '../render/cheapLights.ts';
import type { CarAsset } from './models.ts';

type R2 = [number, number];
interface Packed { v: R2; n: R2; uv: R2; c: R2; m: R2; i: R2 }
interface CarMeta { hi: Packed; lo: Packed; body: Packed; tail: Packed; wheel: Packed; wheels: number[][]; halfLength: number; halfWidth: number; cabin: number[]; z: number[] }

const GROUND = -0.71;
const uniforms: Record<string, THREE.IUniform> = { uMask: { value: null }, uCabin: { value: [] }, uPlace: { value: [] }, uSpan: { value: [] } };
export const realCars: { cars?: Record<string, CarAsset> } = {};

/** Baked cars of the older kind (used if the new ones fail to load): plain vertex colours in the new shader. */
export function plainInfo(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.attributes.position.count, info = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) info[i * 3] = 4;
  g.setAttribute('info', new THREE.BufferAttribute(info, 3));
  return g;
}

/** The same car with police markings. */
export function withLivery(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone(), a = out.attributes.info;
  for (let i = 0; i < a.count; i++) a.setY(i, a.getY(i) + 16);
  return out;
}

export function setRealCars(buf: ArrayBuffer, sheet: ImageBitmap) {
  const len = new DataView(buf).getUint32(0, true), base = 4 + len;
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))) as { layers: string[]; cars: Record<string, CarMeta> };
  const unpack = (p: Packed, y = 0) => {
    const g = new THREE.BufferGeometry(), n = p.v[1] / 3;
    const pos = new Float32Array(buf.slice(base + p.v[0], base + p.v[0] + p.v[1] * 4));
    for (let i = 0; i < n; i++) pos[i * 3 + 1] += y;
    const n8 = new Int8Array(buf, base + p.n[0], p.n[1]), c8 = new Uint8Array(buf, base + p.c[0], p.c[1]), m8 = new Uint8Array(buf, base + p.m[0], p.m[1]);
    const nor = new Float32Array(n * 3), col = new Float32Array(n * 3), paint = new Float32Array(n), rough = new Float32Array(n), info = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        nor[i * 3 + k] = n8[i * 4 + k] / 127;
        col[i * 3 + k] = Math.pow(c8[i * 4 + k] / 255, 2.2);
      }
      paint[i] = c8[i * 4 + 3] / 255;
      rough[i] = m8[i * 4] / 255;
      info.set([m8[i * 4 + 1], m8[i * 4 + 2], m8[i * 4 + 3] / 255], i * 3);
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array(buf, base + p.uv[0], p.uv[1]), 2, true));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('paintMask', new THREE.BufferAttribute(paint, 1));
    g.setAttribute('rough', new THREE.BufferAttribute(rough, 1));
    g.setAttribute('info', new THREE.BufferAttribute(info, 3));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, base + p.i[0], p.i[1]), 1));
    g.computeBoundingSphere();
    return g;
  };
  const cars: Record<string, CarAsset> = {};
  for (const [t, m] of Object.entries(meta.cars))
    cars[t] = {
      hi: unpack(m.hi, GROUND), lo: unpack(m.lo, GROUND),
      // Dents work on loose triangles.
      body: unpack(m.body, GROUND).toNonIndexed(), tail: unpack(m.tail, GROUND).toNonIndexed(),
      wheel: unpack(m.wheel), wheelPos: m.wheels.map((w) => new THREE.Vector3(w[0], w[1] + GROUND, w[2])),
      halfLength: m.halfLength, halfWidth: m.halfWidth,
    };
  // Mask sheets, one layer per type.
  // Half size on phones and in the low preset, to save memory.
  const N = meta.layers.length, k = matchMedia('(pointer: coarse)').matches || isLow() ? 2 : 1, W = sheet.width / k, H = sheet.height / N / k;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!, px = new Uint8Array(W * H * 4 * N);
  for (let i = 0; i < N; i++) {
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(sheet, 0, i * H * k, W * k, H * k, 0, 0, W, H);
    px.set(ctx.getImageData(0, 0, W, H).data, i * W * H * 4);
  }
  sheet.close();
  const tex = new THREE.DataArrayTexture(px, W, H, N);
  tex.format = THREE.RGBAFormat;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  uniforms.uMask.value = tex;
  const order = meta.layers.map((l) => meta.cars[l]);
  uniforms.uCabin.value = order.map((m) => new THREE.Vector4(...m.cabin.slice(0, 4)));
  uniforms.uPlace.value = order.map((m) => new THREE.Vector4(...m.cabin.slice(4, 8)));
  uniforms.uSpan.value = order.map((m) => new THREE.Vector4(...m.z));
  realCars.cars = cars;
}

/**
 * Car material reading the baked attributes. `lamps` draws only the rear lamps (the player's
 * car carries them as a separate mesh): 'off' or 'brake'.
 */
export function realCarMaterial(mat: THREE.MeshStandardMaterial, lamps?: 'off' | 'brake'): THREE.MeshStandardMaterial {
  mat.vertexColors = true;
  mat.roughness = 1;
  mat.metalness = 1;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float paintMask; attribute float rough; attribute vec3 info;
        varying float vRough; varying vec3 vPlace, vRay, vRestN; varying vec2 vSheet; varying vec3 vInfo; varying float vPaint;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb = color * mix(vec3(1.0), instanceColor.rgb, paintMask);
        #endif`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vRough = rough; vInfo = info; vSheet = uv; vPaint = paintMask; vRestN = normal; vPlace = position + vec3(0.0, ${-GROUND}, 0.0);
        mat4 toWorld = modelMatrix;
        #ifdef USE_INSTANCING
          toWorld = toWorld * instanceMatrix;
        #endif
        vRay = transpose(mat3(toWorld)) * ((toWorld * vec4(position, 1.0)).xyz - cameraPosition);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        precision highp sampler2DArray;
        uniform sampler2DArray uMask; uniform vec4 uCabin[9], uPlace[9], uSpan[9];
        varying float vRough; varying vec3 vPlace, vRay, vRestN; varying vec2 vSheet; varying vec3 vInfo; varying float vPaint;
        float cRough, cMetal, cCoat, cHeight; vec3 cGlow;
        float boxHit(vec3 o, vec3 d, vec3 c, vec3 h, out vec3 n) {
          vec3 m = 1.0 / d, k = abs(m) * h, a = -m * (o - c) - k, b = -m * (o - c) + k;
          float tn = max(max(a.x, a.y), a.z), tf = min(min(b.x, b.y), b.z);
          if (tn > tf || tf < 0.0) return 1e3;
          n = -sign(d) * step(a.yzx, a.xyz) * step(a.zxy, a.xyz); return tn;
        }
        // What is seen through a window: seats, dashboard, steering wheel, or the street on the other side.
        vec3 cabin(vec3 o, vec3 d, vec4 c, vec4 span, vec3 street) {
          float seat = c.z, best = 1e3; vec3 n = vec3(0.0, 1.0, 0.0), q; vec3 col = vec3(0.012);
          float t;
          for (int k = 0; k < 2; k++) {
            float x = k == 0 ? 0.36 : -0.36;
            t = boxHit(o, d, vec3(x, c.x - 0.16, seat - 0.05), vec3(0.235, 0.30, 0.06), q); if (t > 0.0 && t < best) { best = t; n = q; col = vec3(0.075, 0.075, 0.08); }
            t = boxHit(o, d, vec3(x, c.x + 0.235, seat - 0.10), vec3(0.12, 0.075, 0.045), q); if (t > 0.0 && t < best) { best = t; n = q; col = vec3(0.065, 0.065, 0.07); }
            t = boxHit(o, d, vec3(x, c.x + 0.09, seat - 0.98), vec3(0.11, 0.06, 0.04), q); if (t > 0.0 && t < best) { best = t; n = q; col = vec3(0.06, 0.06, 0.065); }
          }
          t = boxHit(o, d, vec3(0.0, c.x - 0.26, seat - 0.96), vec3(0.62, 0.30, 0.08), q); if (t > 0.0 && t < best) { best = t; n = q; col = vec3(0.07, 0.07, 0.075); }
          t = boxHit(o, d, vec3(0.0, c.x - 0.20, seat + 0.98), vec3(0.68, 0.17, 0.22), q); if (t > 0.0 && t < best) { best = t; n = q; col = vec3(0.03, 0.03, 0.032); }
          t = (seat + 0.56 - o.z) / d.z; vec3 w = o + d * t;
          if (t > 0.0 && t < best && abs(length((w.xy - vec2(0.36, c.x - 0.02)) * vec2(1.0, 1.06)) - 0.175) < 0.014) { best = t; col = vec3(0.02); n = vec3(0.0, 0.5, 0.5); }
          // Way out of the cabin.
          vec3 lo = vec3(-c.w, 0.35, span.y - 0.1), hi = vec3(c.w, c.y, span.x);
          vec3 e = mix((lo - o) / d, (hi - o) / d, step(0.0, d)); float te = min(min(e.x, e.y), e.z);
          if (te > 0.0 && te < best) {
            vec3 p = o + d * te; bool side = e.x <= min(e.y, e.z), roof = e.y <= min(e.x, e.z);
            float open = roof ? 0.0 : smoothstep(c.x + 0.02, c.x + 0.05, p.y) * smoothstep(c.y - 0.03, c.y - 0.07, p.y);
            if (side) open *= 1.0 - smoothstep(0.06, 0.05, abs(p.z - seat)) ;
            return mix(vec3(0.014) * street * 2.0, street * (d.y > 0.02 ? vec3(0.62, 0.68, 0.74) : vec3(0.34, 0.34, 0.33)), open);
          }
          return col * street * (0.55 + 0.75 * max(n.y, 0.0) + 0.25 * abs(n.x));
        }
        float digit(int g, vec2 p) { // 3 x 5 dots
          if (p.x < 0.0 || p.y < 0.0 || p.x >= 3.0 || p.y >= 5.0) return 0.0;
          int m = g == 0 ? 31599 : g == 1 ? 11415 : g == 2 ? 29671 : g == 3 ? 29647 : g == 4 ? 23497 : g == 5 ? 31183 : g == 6 ? 31215 : g == 7 ? 29257 : g == 8 ? 31727 : g == 9 ? 31695 : 27566;
          int i = (4 - int(p.y)) * 3 + int(p.x); return float((m >> (14 - i)) & 1);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        int part = int(vInfo.x + 0.5), layer = int(vInfo.y + 0.5); bool police = layer > 15; if (police) layer -= 16;
        cRough = vRough; cMetal = vInfo.z; cCoat = max(vPaint, step(vRough, 0.16)); cHeight = 0.0; cGlow = vec3(0.0);
        #ifdef LAMPS_ONLY
          if (part > 3) discard;
        #endif
        if (part < 4 || part == 6) {
          vec4 pl = uPlace[layer], span = uSpan[layer], cab = uCabin[layer];
          float toWheel = min(length(vec2(vPlace.z - span.z, vPlace.y - pl.w)), length(vec2(vPlace.z - span.w, vPlace.y - pl.w)));
          if (toWheel < pl.x && abs(vPlace.x) > 0.5) discard;
        }
        if (part < 4) {
          vec4 pl = uPlace[layer], span = uSpan[layer], cab = uCabin[layer];
          vec4 m = texture(uMask, vec3(vSheet, float(layer)));
          float gap = 1.0 - m.a, near = 1.0 - smoothstep(10.0, 30.0, length(vViewPosition));
          bool front = vPlace.z > 0.0;
          vec3 paint = diffuseColor.rgb;
          if (police) {
            float s = part == 0 ? step(0.60, vPlace.y) * step(vPlace.y, 0.80) : 0.0;
            vec3 stripe = vPlace.y > 0.70 ? vec3(0.01, 0.05, 0.28) : vec3(0.72, 0.62, 0.02);
            paint = mix(paint, stripe, s);
          }
          // Road dirt near the ground.
          float dirt = smoothstep(0.62, 0.18, vPlace.y) * 0.3;
          vec3 col = mix(paint, vec3(0.16, 0.145, 0.125), dirt); cRough = mix(0.34, 0.75, dirt); cMetal = mix(0.35, 0.0, dirt); cCoat = 1.0 - dirt * 1.6;
          col *= 1.0 - 0.94 * gap; cHeight = -0.004 * gap * near;
          float trim = m.g; col = mix(col, vec3(0.017) * (1.0 - 0.6 * gap), trim); cRough = mix(cRough, 0.42, trim); cMetal *= 1.0 - trim; cCoat *= 1.0 - 0.75 * trim;
          // Number plate.
          if (part == 1 || part == 2) {
            vec2 q = vec2(part == 1 ? vPlace.x : -vPlace.x, vPlace.y - (part == 1 ? pl.y : pl.z));
            if (abs(q.x) < 0.262 && abs(q.y) < 0.058) {
              col = vec3(0.012); cRough = 0.4; cMetal = 0.0; cCoat = 0.2; cHeight = 0.0;
              if (abs(q.x) < 0.256 && abs(q.y) < 0.052) {
                col = vec3(0.68);
                float x = (q.x + 0.205) / 0.0138, k = floor(x / 4.0); vec2 c = vec2(mod(x, 4.0), (q.y + 0.034) / 0.0136);
                if (k > 2.0) { x -= 1.6; k = floor(x / 4.0); c.x = mod(x, 4.0); }
                float h = fract(sin(dot(floor(diffuseColor.rgb * 200.0 + 0.5), vec3(0.129, 0.782, 0.377)) + float(layer) * 7.1 + k * 3.7) * 4375.5);
                int g = k == 1.0 ? 10 : k == 0.0 ? 5 : int(h * 9.99);
                if (k >= 0.0 && k < 7.0 && !(k == 2.0 && x < 8.0)) col = mix(col, vec3(0.012), digit(g, c));
                if (q.x < -0.218) col = vec3(0.01, 0.06, 0.32);
              }
              m.b = 0.0; m.r = 0.0;
            }
          }
          // Lamps: a dark glossy housing with bright elements.
          float lamp = smoothstep(0.2, 0.4, m.b), bright = smoothstep(0.62, 0.9, m.b);
          vec3 housing = front ? vec3(0.09, 0.095, 0.10) : vec3(0.23, 0.006, 0.006), light = front ? vec3(0.95, 0.96, 1.0) : vec3(0.85, 0.02, 0.012);
          float ribs = 0.75 + 0.25 * step(0.5, fract((part == 0 ? vPlace.z : vPlace.x) * 55.0));
          col = mix(col, mix(housing * ribs, light, bright), lamp);
          cRough = mix(cRough, 0.12, lamp); cMetal *= 1.0 - lamp; cCoat = mix(cCoat, 1.0, lamp);
          cGlow += lamp * bright * (front ? vec3(0.42, 0.43, 0.45) : vec3(0.22, 0.004, 0.002));
          #ifdef LAMPS_ONLY
            if (lamp < 0.5 || front) discard;
            #ifdef BRAKE
              cGlow += mix(vec3(0.75, 0.008, 0.004), vec3(3.2, 0.10, 0.05), bright);
            #endif
          #endif
          // Windows.
          float glass = smoothstep(0.4, 0.6, m.r);
          if (glass > 0.0) {
            float day = dot(fogColor, vec3(0.33));
            vec3 street = mix(vec3(day), fogColor, 0.35), seen = (dot(vViewPosition, vViewPosition) < 1600.0 ? cabin(vPlace, normalize(vRay), cab, span, street) : street * 0.12) * vec3(0.60, 0.66, 0.64);
            float rear = smoothstep(cab.z - 0.05, cab.z - 0.12, vPlace.z); seen *= 1.0 - 0.45 * rear;
            if (part == 2) seen *= 1.0 - 0.25 * step(0.8, fract(vPlace.y * 26.0)); // heating wires
            col = mix(col, vec3(0.004), glass); cGlow = mix(cGlow, seen, glass); cRough = mix(cRough, 0.05, glass); cMetal *= 1.0 - glass; cCoat = mix(cCoat, 1.0, glass); cHeight *= 1.0 - glass;
          }
          diffuseColor.rgb = col;
        }
        // Less daylight reaches the parts close to the road.
        diffuseColor.rgb *= mix(1.0, 0.55 + 0.45 * smoothstep(0.12, 0.5, vPlace.y), part < 4 ? 1.0 : 0.0);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = cRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = cMetal;')
      .replace('#include <normal_fragment_maps>', `
        #ifdef USE_CLEARCOAT
          vec3 smoothN = normal;
        #endif
        { vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx); float dt = dot(sx, r1);
          normal = normalize(max(abs(dt), 1e-10) * normal - sign(dt) * (clamp(dFdx(cHeight), -0.003, 0.003) * r1 + clamp(dFdy(cHeight), -0.003, 0.003) * r2)); }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += cGlow;')
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= saturate(cCoat);
        #endif`);
  };
  mat.defines = { ...mat.defines, ...(lamps ? { LAMPS_ONLY: '' } : {}), ...(lamps === 'brake' ? { BRAKE: '' } : {}) };
  mat.customProgramCacheKey = () => `real-cars-v3${lamps ?? ''}`;
  mat.needsUpdate = true;
  return mat;
}
