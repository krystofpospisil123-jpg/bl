// Realistic buildings: roof tiles with relief, moss and faded colours,
// bitumen or gravel flat roofs, calmer plaster with rain streaks, and windows that mirror the
// sky. Everything is computed in the shaders, so the buildings cost no extra geometry.
import * as THREE from 'three';
import { evenShade, seeded } from './realism.ts';

/** Roof overhang over a wall (m) for a house of the given width. */
export const overhang = (width: number) => (width > 5 ? 0.42 : 0.2);

const NOISE = /* glsl */ `
  float bh(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  uniform sampler2D uNoise; // one random value per texel: smooth noise for a single texture read
  float bn(vec2 x) { vec2 i = floor(x), f = x - i; return textureLod(uNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 256.0, 0.0).r; }
  vec3 tilt(vec3 n, vec3 view, float h, float most) { // normal from a height in metres
    vec3 sx = dFdx(-view), sy = dFdy(-view), r1 = cross(sy, n), r2 = cross(n, sx); float dt = dot(sx, r1);
    return normalize(max(abs(dt), 1e-10) * n - sign(dt) * (clamp(dFdx(h), -most, most) * r1 + clamp(dFdy(h), -most, most) * r2));
  }`;

let noiseTex: THREE.DataTexture | undefined;
function noise() {
  if (noiseTex) return noiseTex;
  const rnd = seeded(5), px = new Uint8Array(256 * 256).map(() => rnd() * 256);
  noiseTex = new THREE.DataTexture(px, 256, 256, THREE.RedFormat);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.magFilter = noiseTex.minFilter = THREE.LinearFilter;
  noiseTex.needsUpdate = true;
  return noiseTex;
}

function world(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.uNoise = { value: noise() };
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRoofP; varying vec2 vRoofUv;')
    .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRoofP = (modelMatrix * vec4(transformed, 1.0)).xyz; vRoofUv = uv;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vRoofP; varying vec2 vRoofUv;\nfloat rH, rRough;\n${NOISE}`)
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rRough;')
    .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = tilt(normal, vViewPosition, rH, 0.03);');
}

/** Pitched roofs. uv = metres / 4 along the eave and up the slope. */
export function pitchedRoof(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    world(sh);
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `
      vec3 base = vColor.rgb; float lum = dot(base, vec3(0.3, 0.59, 0.11));
      float clay = smoothstep(0.02, 0.08, base.r - base.b), metal = (1.0 - clay) * step(0.19, lum) * step(lum, 0.5);
      vec2 p = vRoofUv * 4.0;
      // Clay: interlocking tiles 0.24 x 0.36 m; dark roofs: flat shingles; light grey: standing-seam sheet.
      vec2 size = mix(vec2(0.30, 0.20), vec2(0.24, 0.36), step(0.5, clay));
      float row = floor(p.y / size.y);
      vec2 q = vec2(p.x / size.x + (clay > 0.5 ? 0.0 : 0.5 * mod(row, 2.0)), p.y / size.y), f = fract(q), id = floor(q);
      float aa = max(fwidth(q.x), fwidth(q.y)), near = 1.0 - smoothstep(0.25, 0.7, aa), one = bh(id + 7.0), patches = bn(vRoofP.xz * 0.35 + 9.0), fine = bn(p * 9.0);
      vec3 col = mix(vec3(lum), base, mix(1.0, 0.92, clay)) * mix(vec3(1.0), vec3(0.80, 0.84, 0.62), clay);
      float shade = 1.0;
      if (metal > 0.5) {
        float s = abs(fract(p.x / 0.55) - 0.5) * 0.55, w = fwidth(p.x);
        float seam = 1.0 - smoothstep(0.012, 0.02 + w, 0.275 - s);
        rH = seam * 0.02 * near; shade = (1.0 - 0.25 * seam) * (0.9 + 0.16 * patches); rRough = 0.45;
      } else {
        float wave = clay > 0.5 ? 0.022 * pow(0.5 + 0.5 * cos((f.x - 0.32) * 6.2832), 0.7) : 0.0;
        rH = (wave + (1.0 - f.y) * (clay > 0.5 ? 0.026 : 0.010) + one * 0.004) * near;
        float lap = smoothstep(0.16, 0.0, f.y) * 0.0 + smoothstep(0.86, 1.0, f.y); // shade under the tile above
        float joint = clay > 0.5 ? smoothstep(0.10, 0.0, abs(f.x - 0.86)) : smoothstep(0.06 + aa, 0.0, min(f.x, 1.0 - f.x));
        shade = mix(0.87, (1.0 - 0.45 * lap) * (1.0 - 0.32 * joint) * (0.80 + 0.36 * one), near);
        col = mix(col, col * vec3(1.18, 0.92, 0.78), step(0.82, one) * 0.5 * near * clay);
        rRough = 0.88;
      }
      col *= shade * (0.86 + 0.24 * patches) * (0.93 + 0.14 * fine);
      // Soot running down from the ridge, moss near the eaves and in damp spots.
      float run = bn(vec2(p.x * 2.6, p.y * 0.25)); col *= 1.0 - 0.22 * smoothstep(0.55, 0.9, run);
      float moss = smoothstep(0.60, 0.85, bn(vRoofP.xz * 0.9) * 0.6 + bn(p * 3.1) * 0.4) * (0.35 + 0.65 * smoothstep(2.6, 0.0, p.y)) * (1.0 - metal);
      col = mix(col, vec3(0.075, 0.082, 0.04), moss * 0.5);
      diffuseColor.rgb = gl_FrontFacing ? col : vec3(0.16, 0.10, 0.06);`);
    evenShade(sh, 0.6);
  };
  m.customProgramCacheKey = () => 'real-pitched-v4';
  return m;
}

/** Flat roofs: strips of bitumen felt or gravel, puddle stains and patched places. */
export function flatRoof(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  m.onBeforeCompile = (sh) => {
    world(sh);
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `
      vec3 base = vColor.rgb; float lum = dot(base, vec3(0.3, 0.59, 0.11)); vec2 p = vRoofP.xz;
      float d = length(vViewPosition), near = 1.0 - smoothstep(12.0, 45.0, d), mid = 1.0 - smoothstep(60.0, 220.0, d);
      vec3 col = mix(vec3(lum), base, 0.7) * mix(0.95, 0.62, smoothstep(0.25, 0.7, lum));
      float strip = floor(p.x), s = fract(p.x), w = fwidth(p.x);
      float cut = fract(p.y / 7.5 + bh(vec2(strip, 3.0))); float seam = max(1.0 - smoothstep(0.012, 0.03 + w, min(s, 1.0 - s)), 1.0 - smoothstep(0.002, 0.005 + fwidth(p.y) / 7.5, min(cut, 1.0 - cut)));
      col *= mix(1.0, (0.92 + 0.16 * bh(vec2(strip, floor(p.y / 7.5 + bh(vec2(strip, 3.0)))))) * (1.0 - 0.35 * seam), mid);
      float a = bn(p * 0.22), b = bn(p * 1.3), g = bh(floor(p * 60.0));
      col *= 0.74 + 0.36 * a + 0.16 * b; col *= mix(1.0, 0.78 + 0.44 * g, near);
      float puddle = smoothstep(0.55, 0.78, bn(p * 0.17 + 31.0) * 0.8 + 0.2 * b); col = mix(col, col * vec3(0.74, 0.72, 0.68), puddle * 0.8);
      rH = (0.004 * g + 0.004 * seam) * near; rRough = 0.92 - 0.2 * puddle;
      diffuseColor.rgb = col;`);
    evenShade(sh, 0.6);
  };
  m.customProgramCacheKey = () => 'real-flat-v3';
  return m;
}

/** Adds the calmer plaster, dirt and mirrored sky to the facade shader. */
export function realFacade(mat: THREE.MeshStandardMaterial) {
  const old = mat.onBeforeCompile;
  mat.bumpScale = 0.05;
  mat.onBeforeCompile = (sh, renderer) => {
    old.call(mat, sh, renderer);
    sh.uniforms.uNoise = { value: noise() };
    sh.fragmentShader = sh.fragmentShader
      // The glass mask of the photo tiles is speckled: read it a little blurred.
      .replace(/1\.0 - smoothstep\(0\.08, 0\.2, textureGrad\(roughnessMap, (atlasUv|a2), [^;]*?\)\.g\)/g, '1.0 - smoothstep(0.16, 0.42, textureLod(roughnessMap, $1, glassLod).g)')
      .replace('vec2 atlasUv = facadeAtlasUv(vFacadeUv);', 'float glassLod = max(1.8, log2(max(length(dFdx(vFacadeUv)), length(dFdy(vFacadeUv))) * 256.0));\nvec2 atlasUv = facadeAtlasUv(vFacadeUv);')
      .replace('* uNight * 1.4;', '* uNight * (0.35 + 1.1 * fract(wh * 7.3));')
      .replace('varying vec2 vFacadeUv;', `varying vec2 vFacadeUv;\n${NOISE}`)
      .replace(/diffuseColor\.rgb \*= mix\(vec3\(1\.0\), mix\(vColor\.rgb/, `
        vec3 wallC = vColor.rgb; { float l = dot(wallC, vec3(0.3, 0.59, 0.11)); wallC = max(mix(vec3(l), wallC, 1.45), 0.0) * vec3(0.95, 0.925, 0.885); }
        accent = mix(vec3(dot(accent, vec3(0.3, 0.59, 0.11))), accent, 1.0) * 0.92;
        diffuseColor.rgb *= mix(vec3(1.0), mix(wallC`)
      .replace('vec4 aux =', `
        #ifndef TONE_MAPPING // (not in the low preset)
        {
          vec2 wp = vec2(vWPos.x * abs(vWNormal.z) + vWPos.z * abs(vWNormal.x), vWPos.y); float up = vFacadeUv.y * vBInfo.z;
          float big = bn(wp * vec2(0.23, 0.31) + vBInfo.x * 40.0), blot = bn(wp * vec2(0.9, 1.3)), grain = bn(wp * 45.0);
          float run = smoothstep(0.52, 0.95, bn(vec2(wp.x * 2.1 + 0.5 * blot, wp.y * 0.16 + vBInfo.x * 9.0))) * (0.4 + 0.6 * blot);
          // Water runs down below the window sills.
          float under = smoothstep(0.34, 0.0, abs(fract(vFacadeUv.x) - 0.5) - 0.0) * smoothstep(0.30, 0.12, fract(vFacadeUv.y)) * step(1.0, vFacadeUv.y);
          float splash = smoothstep(0.9 + 0.6 * blot, 0.0, up);
          float near = 1.0 - smoothstep(8.0, 30.0, length(vViewPosition));
          float dirt = (0.90 + 0.16 * big) * (0.96 + 0.07 * blot) * (1.0 - 0.14 * run) * (1.0 - 0.13 * under * bn(vec2(wp.x * 7.0, wp.y * 0.4))) * (1.0 - 0.26 * splash) * mix(1.0, 0.93 + 0.14 * grain, near);
          diffuseColor.rgb *= mix(mix(vec3(0.93, 0.89, 0.80), vec3(1.0), clamp(dirt * 1.6 - 0.6, 0.0, 1.0)) * dirt, vec3(1.0), glassMask);
        }
        #endif
        vec4 aux =`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (glassMask > 0.5) { // panes mirror the sky, the roofs opposite and the street
          vec3 V = normalize(vWPos - cameraPosition), N = normalize(vWNormal); vec2 pane = floor(vFacadeUv * vec2(2.0, 2.0));
          #ifndef TONE_MAPPING
          N = normalize(N + (vec3(facadeHash(pane), facadeHash(pane + 5.0), facadeHash(pane + 9.0)) - 0.5) * 0.05 + 0.012 * vec3(bn(vWPos.xy * 2.1), bn(vWPos.zy * 1.7), bn(vWPos.xz * 2.0)));
          #endif
          vec3 R = reflect(V, N); float az = atan(R.z, R.x), sky = max(max(fogColor.r, fogColor.g), fogColor.b);
          #ifdef TONE_MAPPING
            float edge = 0.16; vec3 up3 = mix(fogColor * 1.05, vec3(0.20, 0.36, 0.62) * sky, smoothstep(0.05, 0.7, R.y)), low = vec3(0.13) * sky;
          #else
          float edge = 0.10 + 0.13 * bn(vec2(az * 7.0, 2.0)) + 0.05 * step(0.5, bn(vec2(az * 23.0, 7.0)));
          vec3 up3 = mix(fogColor * 1.05, vec3(0.20, 0.36, 0.62) * sky, smoothstep(0.05, 0.7, R.y)); up3 = mix(up3, vec3(sky) * 1.05, 0.5 * smoothstep(0.5, 0.75, bn(R.xz / max(R.y, 0.15) * 1.6)));
          vec3 low = mix(vec3(0.10, 0.11, 0.09), vec3(0.17, 0.15, 0.13), bn(vec2(az * 11.0, 1.0))) * sky;
          #endif
          float fr = 0.22 + 0.78 * pow(1.0 - abs(dot(V, N)), 5.0);
          totalEmissiveRadiance += mix(low, up3, smoothstep(edge - 0.01, edge + 0.01, R.y)) * fr * (1.0 - 0.6 * uNight);
        }`);
    evenShade(sh, 0.6);
  };
  mat.customProgramCacheKey = () => 'real-facade-v6';
}
