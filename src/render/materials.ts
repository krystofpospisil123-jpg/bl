import { wetU } from './night.ts';
// Shared materials and procedurally generated textures (no external assets).
import * as THREE from 'three';
import { useCarAttributes } from '../assets/models.ts';
import { makeFacadeAtlas, applyFacadeAtlas, makeFacadeDetail } from './facades.ts';
import { makeNoiseCanvas } from './noise.ts';
import { realism, makeGrassTile, makeAsphaltTile, makeLeafAtlas, lacquer, evenShade } from './realism.ts';
import { flatRoof, pitchedRoof, realFacade } from './realBuildings.ts';
export { makeNoiseCanvas } from './noise.ts';

/** Roof tile texture (u along the ridge, v down the slope; 1 unit = 4 m). */
function makeRoofTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    g.fillStyle = 'rgba(0,0,0,0.22)';
    g.fillRect(0, y, 128, 2);
    for (let x = (y / 8) % 2 ? 0 : 6; x < 128; x += 12) {
      g.fillStyle = 'rgba(0,0,0,0.1)';
      g.fillRect(x, y, 1, 8);
      g.fillStyle = `rgba(255,255,255,${(Math.random() * 0.08).toFixed(3)})`;
      g.fillRect(x + 1, y + 2, 10, 5);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Normal map for small water ripples, derived from a noise height field. */
function makeWaterNormals(): THREE.Texture {
  const size = 256;
  const h = (makeNoiseCanvas(size, 11, 32).getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, size, size).data;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  const H = (x: number, y: number) => h[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * 2.5, dy = (H(x, y + 1) - H(x, y - 1)) * 2.5;
      const l = Math.hypot(dx, dy, 1);
      const k = (y * size + x) * 4;
      img.data[k] = ((-dx / l) * 0.5 + 0.5) * 255;
      img.data[k + 1] = ((-dy / l) * 0.5 + 0.5) * 255;
      img.data[k + 2] = (1 / l) * 255;
      img.data[k + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Shared time uniform for animated materials (wind, water). */
export const timeUniform = { value: 0 };

let detailTexture: THREE.Texture | null = null;
let grassTile: THREE.Texture | null = null, asphaltTile: THREE.Texture | null = null;

/**
 * Adds world-space detail noise to a ground material so the terrain does not look blurry
 * up close (two scales, ~3 m and ~17 m).
 */
export function applyGroundDetail(mat: THREE.MeshStandardMaterial) {
  if (!detailTexture) {
    detailTexture = new THREE.CanvasTexture(makeNoiseCanvas(256, 23, 8) as HTMLCanvasElement);
    detailTexture.wrapS = detailTexture.wrapT = THREE.RepeatWrapping;
    detailTexture.anisotropy = 8;
  }
  const tex = detailTexture;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.detailMap = { value: tex };
    shader.uniforms.uWet = wetU;
    if (realism) {
      shader.uniforms.grassTile = { value: (grassTile ??= makeGrassTile()) };
      shader.uniforms.asphaltTile = { value: (asphaltTile ??= makeAsphaltTile()) };
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWorldXZ;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D detailMap;\nuniform float uWet;\nvarying vec2 vWorldXZ;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // TONE_MAPPING is only set in the low preset (no post-processing): fewer texture reads there.
        float dNear = texture2D(detailMap, vWorldXZ / 3.0).r;
        #ifdef TONE_MAPPING
          float dFar = 0.5;
        #else
          float dFar = texture2D(detailMap, vWorldXZ / 17.0).g;
        #endif
        diffuseColor.rgb *= 0.78 + 0.22 * dNear + 0.18 * (dFar - 0.5);
        // Paving blocks on light grey surfaces (sidewalks, squares, parking): offset-bond
        // pattern with grout lines, faded out where it would alias.
        vec3 base = diffuseColor.rgb;
        float lum = dot(base, vec3(0.299, 0.587, 0.114));
        float sat = max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b));
        float paved = smoothstep(0.12, 0.2, lum) * (1.0 - smoothstep(0.05, 0.1, sat));
        vec2 pv = vWorldXZ / vec2(0.3, 0.15);
        pv.x += 0.5 * mod(floor(pv.y), 2.0);
        vec2 pf = fract(pv);
        vec2 pw = fwidth(pv);
        float fade = clamp(1.0 - max(pw.x, pw.y) * 1.5, 0.0, 1.0);
        float joint = 1.0 - smoothstep(0.0, 0.08 + pw.x, min(pf.x, 1.0 - pf.x)) * smoothstep(0.0, 0.12 + pw.y, min(pf.y, 1.0 - pf.y));
        float tint = fract(sin(dot(floor(pv), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
        diffuseColor.rgb *= 1.0 - paved * fade * (0.3 * joint - 0.08 * tint);
        // Worn asphalt: darker repair patches and thin cracks on dark grey surfaces.
        float asphalt = (1.0 - smoothstep(0.05, 0.1, lum)) * (1.0 - smoothstep(0.015, 0.03, sat))
          * step(base.g, base.b + 0.006); // asphalt is neutral to slightly blue; grass is greener
        #ifdef TONE_MAPPING
          float patches = 0.0;
        #else
        float patchN = texture2D(detailMap, vWorldXZ / 41.0 + 0.37).b;
        float patches = smoothstep(0.62, 0.66, patchN);
        float crackN = texture2D(detailMap, vWorldXZ / 9.0 + 0.11).r;
        float cracks = (1.0 - smoothstep(0.0, 0.012 + fwidth(crackN), abs(crackN - 0.5))) * fade;
        diffuseColor.rgb *= 1.0 - asphalt * (0.18 * patches + 0.35 * cracks);
        #endif
        // Rain: everything darker, asphalt a lot (puddles in the repair patches).
        diffuseColor.rgb *= 1.0 - uWet * (0.12 + 0.3 * asphalt + 0.15 * asphalt * patches);`,
      )
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.12 + 0.2 * (1.0 - patches), uWet * asphalt);`);
    if (realism) closeUpGround(shader);
  };
  mat.customProgramCacheKey = () => (realism ? 'ground-detail-nova4' : 'ground-detail-v6');
}

/** Close-up lawn and asphalt with relief, blended into the painted ground near the camera. */
function closeUpGround(shader: { fragmentShader: string }) {
  shader.fragmentShader = shader.fragmentShader
    .replace('uniform sampler2D detailMap;', 'uniform sampler2D detailMap;\nuniform sampler2D grassTile;\nuniform sampler2D asphaltTile;')
    .replace('#include <roughnessmap_fragment>', `
      float green = smoothstep(0.004, 0.03, base.g - max(base.r, base.b * 1.25));
      vec2 gUv = vWorldXZ / 2.0, gUv2 = mat2(0.8, -0.6, 0.6, 0.8) * vWorldXZ / 3.1;
      #ifdef TONE_MAPPING
        // Only what the ground here is made of is read, and nothing where it would be too small to see.
        vec3 gTex = vec3(0.092, 0.112, 0.034); float aTex = 0.34, seen = 1.0 - smoothstep(25.0, 60.0, length(vViewPosition));
        vec2 gdx = dFdx(vWorldXZ), gdy = dFdy(vWorldXZ);
        if (seen > 0.0 && green > 0.0) gTex = mix(gTex, textureGrad(grassTile, gUv, gdx * 0.5, gdy * 0.5).rgb, seen);
        if (seen > 0.0 && asphalt > 0.0) aTex = mix(aTex, textureGrad(asphaltTile, vWorldXZ / 1.5, gdx / 1.5, gdy / 1.5).r, seen);
      #else
        vec3 gTex = mix(texture2D(grassTile, gUv).rgb, texture2D(grassTile, gUv2).rgb, smoothstep(0.35, 0.65, dFar));
        float aTex = mix(texture2D(asphaltTile, vWorldXZ / 1.5).r, texture2D(asphaltTile, gUv2 * 1.9).r, 0.35);
      #endif
      vec3 gAvg = vec3(0.092, 0.112, 0.034);
      // Painted colour keeps the large shapes, the tile brings the blades; greens are toned down.
      vec3 lawn = mix(vec3(dot(base, vec3(0.3, 0.59, 0.11))), base, 1.0) * vec3(1.06, 1.08, 0.72);
      diffuseColor.rgb = mix(diffuseColor.rgb, lawn * mix(vec3(1.0), gTex / gAvg, 0.8) * (1.0 - 0.12 * uWet), green);
      diffuseColor.rgb *= mix(1.0, 0.45 + 1.15 * aTex, asphalt);
      float relief = green * dot(gTex, vec3(0.3, 0.6, 0.1)) * 0.22 + asphalt * aTex * 0.006;
      #include <roughnessmap_fragment>`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      #ifndef TONE_MAPPING
      {
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
        vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
        float det = dot(sx, r1);
        vec3 grad = sign(det) * (dFdx(relief) * r1 + dFdy(relief) * r2);
        float near = 1.0 - smoothstep(12.0, 45.0, length(vViewPosition));
        normal = normalize(mix(normal, normalize(abs(det) * normal - grad), near));
      }
      #endif`);
  evenShade(shader);
}

/** Radius (m) around the camera where detailed chunks cover the ground: the coarse distant terrain is not drawn there. */
export const overviewHole = { value: 1150 };

/**
 * Distant terrain (40 m grid). Inside the loaded-chunk radius it is cut away, because in narrow
 * valleys its coarse surface lies above the real valley floor and would cover roads and people.
 */
function overviewMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uHole = overviewHole;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOvWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvOvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOvWorld;\nuniform float uHole;')
      .replace('void main() {', 'void main() {\n  if (length(vOvWorld.xz - cameraPosition.xz) < uHole) discard;');
  };
  m.customProgramCacheKey = () => 'overview-hole-v1';
  return m;
}

export class Materials {
  readonly walls: THREE.MeshStandardMaterial;
  readonly roofs: THREE.MeshStandardMaterial;
  readonly flatRoofs = realism ? flatRoof() : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  /** 3D building details near the viewer (cornices, balconies, chimneys, awnings…). */
  readonly buildingDetails = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.04 });
  readonly trees = realism
    ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, envMapIntensity: 0.8, map: makeLeafAtlas(), alphaTest: 0.42, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  readonly water: THREE.MeshStandardMaterial;
  readonly bridge = new THREE.MeshStandardMaterial({ color: 0x9a958e, roughness: 0.85 });
  readonly bridgeDeck = new THREE.MeshStandardMaterial({ color: 0x4a4a4c, roughness: 0.75 });
  readonly bridgeRail = new THREE.MeshStandardMaterial({ color: 0x3f78c4, roughness: 0.45, metalness: 0.5, side: THREE.DoubleSide });
  readonly overview = overviewMaterial();
  readonly props = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15 });
  /** Parked cars: Blender models with baked colour, paint mask and roughness (see assets/models.ts). */
  readonly parkedCars = useCarAttributes(lacquer());
  /** Floor-fountain jets: translucent water columns that pulse up and down. */
  readonly jets = new THREE.MeshStandardMaterial({ color: 0xe6f2ff, transparent: true, opacity: 0.55, roughness: 0.05, depthWrite: false });

  constructor() {
    if (realism) {
      this.buildingDetails.onBeforeCompile = (shader) => evenShade(shader, 0.6);
      this.buildingDetails.customProgramCacheKey = () => 'building-details-even';
    }
    const atlas = makeFacadeAtlas();
    const detail = makeFacadeDetail();
    this.walls = new THREE.MeshStandardMaterial({ vertexColors: true, map: atlas.map, roughnessMap: atlas.roughness, roughness: 1, metalness: 0.05, bumpMap: detail, bumpScale: 0.22 });
    applyFacadeAtlas(this.walls);
    if (realism) realFacade(this.walls);
    this.roofs = realism ? pitchedRoof() : new THREE.MeshStandardMaterial({ vertexColors: true, map: makeRoofTexture(), roughness: 0.8 });

    const normals = makeWaterNormals();
    normals.repeat.set(1 / 12, 1 / 12);
    this.water = new THREE.MeshStandardMaterial({
      color: 0x2f5560, roughness: 0.06, metalness: 0.1, normalMap: normals, normalScale: new THREE.Vector2(0.35, 0.35),
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    // Water uses world-space UVs and scrolls the ripples over time.
    this.water.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvNormalMapUv = (modelMatrix * vec4(position, 1.0)).xz / 9.0 + vec2(uTime * 0.02, uTime * 0.013);');
    };
    this.water.customProgramCacheKey = () => 'water';

    // Wind: sway tree crowns, more at the top, phase from the instance position.
    this.trees.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            vec3 iPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            float sway = smoothstep(0.35, 1.0, position.y);
            float ph = uTime * 1.3 + iPos.x * 0.05 + iPos.z * 0.07;
            transformed.x += sin(ph) * 0.025 * sway + sin(ph * 2.7) * 0.01 * sway;
            transformed.z += cos(ph * 0.8) * 0.02 * sway;
          #endif`,
        );
      if (realism) {
        // Leaves: crown-shaped normals on both sides, and light shining through from behind.
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;')
          .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
            #if NUM_DIR_LIGHTS > 0
              float through = max(0.0, -dot(normal, directionalLights[0].direction));
              reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.9, 1.0, 0.35) * directionalLights[0].color * through * 0.07;
            #endif`);
      }
    };
    this.trees.customProgramCacheKey = () => (realism ? 'trees-nova1' : 'trees-wind');

    this.jets.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            float ph = instanceMatrix[3][0] * 2.1 + instanceMatrix[3][2] * 1.3;
            transformed.y *= 0.35 + 0.65 * abs(sin(uTime * 0.9 + ph));
          #endif`,
        );
    };
    this.jets.customProgramCacheKey = () => 'jets';
  }

  /** Per-chunk ground material (it owns the chunk's painted ground texture). */
  makeGround(map: THREE.Texture): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ map, roughness: 0.95, metalness: 0 });
    applyGroundDetail(m);
    return m;
  }
}
