// Realistic people: bodies with real anatomy and faces, clothes, shoes and
// hair, built by scripts/people from the MakeHuman base mesh (CC0). A whole crowd is drawn with
// one instanced skinned mesh per body variant and hairstyle; bones, colours and clothing flags
// of every person sit in one small texture.
import * as THREE from 'three';
import { DEFAULT_OUTFIT, type Outfit, type Pose } from './HumanRig.ts';

const VARIANTS = ['m1', 'm2', 'f1', 'f2'] as const;
const HAIR = ['short', 'crop', 'ponytail', 'bun', 'long', 'cap'] as const;
const BONES = 13, ROW = BONES * 3 + 7;
/** Beyond this distance (m) people use the simplified meshes. */
const NEAR = 14;

type V3 = [number, number, number];
interface Range { v: [number, number]; n: [number, number]; uv: [number, number]; info: [number, number]; bi: [number, number]; bw: [number, number]; i: [number, number] }
interface Meta { people: Record<string, { joints: Record<string, V3>; body: Range; bodyLo: Range; hair: Record<string, Range>; hairLo: Record<string, Range> }> }

/** Rest skeleton of one variant: joint places and the turn that brings the limb to hang straight down. */
interface Rig {
  pelvis: THREE.Vector3; waist: THREE.Vector3; neck: THREE.Vector3; drop: number;
  sh: THREE.Vector3[]; el: THREE.Vector3[]; hip: THREE.Vector3[]; knee: THREE.Vector3[];
  armFix: THREE.Matrix4[]; foreFix: THREE.Matrix4[]; thighFix: THREE.Matrix4[]; shinFix: THREE.Matrix4[];
  arm: number; thigh: number; shin: number; ankle: THREE.Vector3[];
}

let data: { geo: Record<string, THREE.BufferGeometry>; rigs: Rig[]; skin: THREE.Texture; maps: THREE.Texture } | null = null;

function texture(img: ImageBitmap): THREE.Texture {
  const t = new THREE.Texture(img);
  t.flipY = false; // v is flipped in the shader
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Unpacks people.bin and the two textures. */
export function setPeople(buf: ArrayBuffer, skin: ImageBitmap, maps: ImageBitmap) {
  const len = new DataView(buf).getUint32(0, true), base = 4 + len;
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))) as Meta;
  const geometry = (r: Range) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, base + r.v[0], r.v[1]), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buf, base + r.n[0], r.n[1]), 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array(buf, base + r.uv[0], r.uv[1]), 2, true));
    g.setAttribute('info', new THREE.BufferAttribute(new Uint8Array(buf, base + r.info[0], r.info[1]), 4));
    g.setAttribute('boneI', new THREE.BufferAttribute(new Uint8Array(buf, base + r.bi[0], r.bi[1]), 4));
    g.setAttribute('boneW', new THREE.BufferAttribute(new Uint8Array(buf, base + r.bw[0], r.bw[1]), 4, true));
    // Shoes turn at the ankle: bones 11 and 12, which the file does not have.
    const { info, boneI, boneW } = g.attributes, pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) if (info.getX(i) === 4 || info.getX(i) === 10) {
      boneI.setXYZW(i, pos.getX(i) > 0 ? 11 : 12, 0, 0, 0);
      (boneW.array as Uint8Array).set([255, 0, 0, 0], i * 4);
    }
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, base + r.i[0], r.i[1]), 1));
    return g;
  };
  const geo: Record<string, THREE.BufferGeometry> = {};
  const rigs: Rig[] = [];
  for (const v of VARIANTS) {
    const m = meta.people[v];
    geo[`${v}:body:0`] = geometry(m.body);
    geo[`${v}:body:1`] = geometry(m.bodyLo);
    for (const h of HAIR) {
      geo[`${v}:${h}:0`] = geometry(m.hair[h]);
      geo[`${v}:${h}:1`] = geometry(m.hairLo[h]);
    }
    const j = (k: string) => new THREE.Vector3(...m.joints[k]);
    const down = new THREE.Vector3(0, -1, 0);
    const fix = (a: THREE.Vector3, b: THREE.Vector3) => new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(b.clone().sub(a).normalize(), down));
    const pair = (k: string) => [j(`l-${k}`), j(`r-${k}`)];
    const sh = pair('shoulder'), el = pair('elbow'), hand = pair('hand'), hip = pair('upper-leg'), knee = pair('knee'), ankle = pair('ankle');
    const thigh = hip[0].distanceTo(knee[0]), shin = knee[0].distanceTo(ankle[0]);
    const pelvis = new THREE.Vector3(0, hip[0].y + 0.05, hip[0].z);
    rigs.push({
      pelvis, waist: new THREE.Vector3(0, hip[0].y + 0.12, hip[0].z), neck: j('neck'),
      // Straightened legs are a little longer than the slightly spread ones of the rest shape.
      drop: thigh + shin - (hip[0].y - ankle[0].y),
      sh, el, hip, knee, arm: sh[0].distanceTo(el[0]), thigh, shin, ankle,
      armFix: [0, 1].map((s) => fix(sh[s], el[s])), foreFix: [0, 1].map((s) => fix(el[s], hand[s])),
      thighFix: [0, 1].map((s) => fix(hip[s], knee[s])), shinFix: [0, 1].map((s) => fix(knee[s], ankle[s])),
    });
  }
  data = { geo, rigs, skin: texture(skin), maps: texture(maps) };
}

// ---------------------------------------------------------------- material

const SKINNING = /* glsl */ `
  attribute vec4 info; attribute vec4 boneI; attribute vec4 boneW; attribute float person;
  uniform sampler2D uPeople;
  vec4 cell(int c) { return texelFetch(uPeople, ivec2(c, int(person + 0.5)), 0); }
  mat4 boneAt(float b) { int c = int(b + 0.5) * 3; return transpose(mat4(cell(c), cell(c + 1), cell(c + 2), vec4(0.0, 0.0, 0.0, 1.0))); }
  mat4 skinMat() { return boneAt(boneI.x) * boneW.x + boneAt(boneI.y) * boneW.y + boneAt(boneI.z) * boneW.z + boneAt(boneI.w) * boneW.w; } // weights are rounded: see wsum
  float wsum() { return 1.0 / dot(boneW, vec4(1.0)); }
  // Parts this person does not wear shrink to nothing: sleeves or bare forearms, trousers or bare shins.
  bool worn(vec4 flags) {
    int s = int(info.x + 0.5);
    bool shortSleeves = flags.x > 0.5, shorts = flags.y > 0.5;
    return !((s == 5 && shortSleeves) || (s == 7 && !shortSleeves) || (s == 6 && shorts) || (s == 8 && !shorts));
  }`;

function skinVertex(src: string) {
  return src.replace('#include <common>', `#include <common>\n${SKINNING}`)
    .replace('#include <begin_vertex>', `vec4 pFlags = cell(${BONES * 3 + 5});
      vec3 transformed = worn(pFlags) ? (skinMat() * vec4(position, 1.0)).xyz * wsum() : vec3(0.0);`);
}

function material(tex: THREE.Texture) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uPeople = { value: tex };
    sh.uniforms.uSkin = { value: data!.skin };
    sh.uniforms.uMaps = { value: data!.maps };
    sh.vertexShader = skinVertex(sh.vertexShader)
      .replace('#include <common>', `#include <common>
        varying vec3 vRest, vSkinC, vTopC, vLegC, vHairC, vShoeC; varying vec4 vInfo, vFlags; varying vec2 vMap; varying float vSeed; varying vec3 vN;`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = mat3(skinMat()) * normal;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vN = normal; vRest = position; vInfo = info; vFlags = pFlags; vMap = vec2(uv.x, 1.0 - uv.y);
        vSkinC = cell(${BONES * 3}).rgb; vTopC = cell(${BONES * 3 + 1}).rgb; vLegC = cell(${BONES * 3 + 2}).rgb; vHairC = cell(${BONES * 3 + 3}).rgb; vShoeC = cell(${BONES * 3 + 4}).rgb;
        vSeed = cell(${BONES * 3 + 6}).x;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uSkin, uMaps;
        varying vec3 vRest, vSkinC, vTopC, vLegC, vHairC, vShoeC; varying vec4 vInfo, vFlags; varying vec2 vMap; varying float vSeed; varying vec3 vN;
        float pRough, pHeight, pSkin;
        float ph(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float pn(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(ph(i), ph(i + vec3(1,0,0)), f.x), mix(ph(i + vec3(0,1,0)), ph(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(ph(i + vec3(0,0,1)), ph(i + vec3(1,0,1)), f.x), mix(ph(i + vec3(0,1,1)), ph(i + vec3(1,1,1)), f.x), f.y), f.z); }
        float line(float d, float w) { return 1.0 - smoothstep(w, w + max(fwidth(d), 0.0007), abs(d)); }`)
      .replace('#include <color_fragment>', `
        int slot = int(vInfo.x + 0.5);
        vec3 maps = texture2D(uMaps, vMap).rgb, col = vec3(1.0);
        pRough = 0.85; pHeight = 0.0; pSkin = 0.0;
        float near = 1.0 - smoothstep(4.0, 12.0, length(vViewPosition));
        bool fem = vFlags.z > 0.5; float style = vFlags.w;
        if (slot == 0 || slot == 7 || slot == 8) {
          vec3 s = texture2D(uSkin, vMap).rgb; s = s * s * 1.6;
          col = vSkinC * mix(vec3(1.0), s, fem ? 1.12 : 1.0);
          if (slot == 0) {
            col = mix(col, col * vec3(0.62, 0.6, 0.6) , (fem ? 0.0 : fract(vSeed * 7.3) * 0.75) * maps.b);
            col = mix(col, vHairC * 0.45 + col * 0.06, maps.g * 0.88);
          }
          pRough = 0.54 + 0.1 * pn(vRest * 300.0) * near; pSkin = 1.0;
        } else if (slot == 9) {
          float e = vInfo.z / 255.0, iris = smoothstep(0.50, 0.44, e);
          float k = fract(vSeed * 13.7);
          vec3 ic = k < 0.4 ? vec3(0.12, 0.2, 0.3) : k < 0.65 ? vec3(0.13, 0.2, 0.12) : vec3(0.13, 0.065, 0.03);
          col = mix(vec3(0.62, 0.58, 0.55), ic * (0.55 + 1.1 * smoothstep(0.2, 0.42, e)), iris);
          col *= 1.0 - 0.6 * smoothstep(0.05, 0.0, abs(e - 0.46)) ;
          col = mix(col, vec3(0.006), smoothstep(0.23, 0.18, e));
          pRough = 0.08;
        } else if (slot == 3) {
          float a = atan(vRest.x, vRest.z - 0.0), y = vRest.y;
          float st = pn(vec3(a * 46.0, y * 9.0, vRest.z * 60.0)) * 0.6 + pn(vec3(a * 120.0, y * 14.0, vRest.x * 160.0)) * 0.4;
          col = vHairC * (0.5 + 0.95 * st);
          float edge = vInfo.z / 255.0;
          if (edge < 0.9 && edge < 0.12 + 0.62 * pn(vec3(vRest.x * 1100.0, vRest.y * 90.0, vRest.z * 900.0))) discard;
          col *= 0.75 + 0.25 * edge;
          pHeight = st * 0.0016; pRough = 0.5 + 0.2 * st;
        } else if (slot == 4 || slot == 10) {
          col = slot == 10 ? mix(vec3(0.6, 0.59, 0.56), vShoeC * 0.35, step(0.5, fract(vSeed * 5.1))) : vShoeC;
          float al = vInfo.z / 255.0, up = smoothstep(0.55, 0.8, normalize(vN).y);
          float lace = slot == 4 && al > 0.40 && al < 0.66 ? step(0.5, fract(al * 22.0)) * up : 0.0;
          col = mix(col, vec3(0.55), lace * 0.75);
          if (slot == 4) col *= 1.0 - 0.35 * (line(al - 0.78, 0.004) + line(al - 0.22, 0.004));
          pHeight = lace * 0.0012; pRough = 0.6;
        } else {
          bool leg = slot == 2 || slot == 6;
          col = leg ? vLegC : vTopC;
          pHeight = (maps.r - 0.5) * (leg ? 0.017 : 0.02);
          float weave = pn(vRest * vec3(900.0, 900.0, 900.0));
          col *= mix(1.0, 0.84 + 0.32 * weave, near) * (0.93 + 0.14 * pn(vRest * 26.0));
          float rib = vInfo.z / 255.0; col *= 1.0 - 0.22 * smoothstep(0.1, 0.6, rib);
          float ax = abs(vRest.x), front = step(0.0, vRest.z);
          if (leg) {
            // Jeans: worn thighs, side seam, fly and pockets.
            col *= 1.0 + 0.3 * smoothstep(0.07, 0.0, abs(ax - 0.11)) * smoothstep(0.5, 0.75, vRest.y) * front;
            float seam = line(vRest.z - 0.0, 0.0016) * step(0.13, ax) + front * line(vRest.x, 0.0012) * step(0.85, vRest.y)
              + line((vRest.y - 0.965) - (ax - 0.12) * -1.1, 0.0014) * step(0.075, ax) * step(ax, 0.15) * front;
            col *= 1.0 - 0.45 * min(seam, 1.0); pHeight -= 0.0012 * min(seam, 1.0);
          } else if (slot == 1 || slot == 5) {
            float open = 0.0;
            if (style > 0.5 && style < 1.5) { // jacket: zip, pocket flaps, a dark hem band
              float z = front * line(vRest.x, 0.0035) * step(vRest.y, 1.6);
              float poc = front * line((vRest.y - 1.12) + (ax - 0.1) * 0.9, 0.0018) * step(0.065, ax) * step(ax, 0.135);
              float hem = slot == 1 ? smoothstep(0.985, 0.975, vRest.y) : 0.0;
              col = mix(col, vec3(0.09), max(z, poc)); col *= 1.0 - hem * 0.35; pHeight += z * 0.002 - poc * 0.0015;
              pRough = 0.68;
            } else if (style > 1.5 && style < 2.5) { // shirt: button placket and checks
              float pl = front * (1.0 - smoothstep(0.013, 0.015, ax));
              float but = front * (1.0 - smoothstep(0.0035, 0.0048, length(vec2(vRest.x, (fract(vRest.y / 0.085) - 0.5) * 0.085))));
              vec2 ck = step(0.5, fract(vec2(vRest.x + vRest.z * 0.6, vRest.y) * 22.0));
              col *= 0.62 + 0.38 * (ck.x + ck.y) * 0.75; col = mix(col, vec3(0.65), but); pHeight += pl * 0.0012 + but * 0.0012;
            } else if (style > 2.5) { // striped jumper
              col = mix(col, mix(col * 0.35, vec3(0.6), step(0.5, fract(vSeed * 9.1))), step(0.62, fract(vRest.y * 13.0)) * step(1.08, vRest.y) * step(vRest.y, 1.46) * (slot == 5 ? 0.0 : 1.0));
            }
          }
        }
        float ao = vInfo.y / 255.0;
        diffuseColor.rgb = col * mix(vec3(1.0), pSkin > 0.5 ? vec3(ao, ao * ao * 0.5 + ao * 0.5 - 0.0, ao * ao * 0.5 + ao * 0.5) : vec3(ao), 0.85);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = pRough;')
      .replace('#include <normal_fragment_maps>', `
        if (pHeight != 0.0) {
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition); // relief from the height, in metres
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx); float dt = dot(sx, r1);
          vec3 gr = sign(dt) * (clamp(dFdx(pHeight), -0.004, 0.004) * r1 + clamp(dFdy(pHeight), -0.004, 0.004) * r2);
          normal = normalize(max(abs(dt), 1e-10) * normal - gr);
        }`)
      // Light seeps through skin: the edge of the shade turns warm instead of black.
      .replace('#include <opaque_fragment>', `
        vec3 shade = reflectedLight.indirectDiffuse; // the sky light is very blue: tame it on people
        outgoingLight += (dot(shade, vec3(0.3, 0.55, 0.15)) * mix(vec3(1.0), diffuseColor.rgb / max(dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)), 1e-3), 0.85) * vec3(1.02, 1.0, 0.98) - shade) * 0.8;
        if (pSkin > 0.5) outgoingLight += diffuseColor.rgb * vec3(0.10, 0.028, 0.016) * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.0) * dot(reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3(0.6));
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'people-v2';
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (sh) => {
    sh.uniforms.uPeople = { value: tex };
    sh.vertexShader = skinVertex(sh.vertexShader);
  };
  depth.customProgramCacheKey = () => 'people-depth-v2';
  return { mat, depth };
}

// ---------------------------------------------------------------- crowd

const eye = new THREE.Vector3();
/** Camera place of this frame: decides who gets the detailed mesh. */
export function setPeopleEye(p: THREE.Vector3) {
  eye.copy(p);
}

const hash = (n: number) => {
  const s = Math.sin(n * 0.000127 + 1.7) * 43758.5453;
  return s - Math.floor(s);
};
const m1 = new THREE.Matrix4(), m2 = new THREE.Matrix4(), eu = new THREE.Euler();

export class PeopleCrowd {
  private table: THREE.DataTexture;
  private mats?: ReturnType<typeof material>;
  private meshes = new Map<string, THREE.Mesh>();
  private outfits: Outfit[] = [];
  private look: { variant: number; hair: string | null }[] = [];
  private lod: number[] = [];
  private dirty = true;
  private n = 0;

  constructor(private group: THREE.Group, private max: number, private castShadow: boolean) {
    this.table = new THREE.DataTexture(new Float32Array(ROW * max * 4), ROW, max, THREE.RGBAFormat, THREE.FloatType);
    this.table.needsUpdate = true;
  }

  set count(n: number) {
    if (n !== this.n) this.dirty = true;
    this.n = n;
  }

  setOutfit(i: number, o: Outfit) {
    const seed = hash(o.skin + o.hair * 3 + (o.height ?? 1) * 1e6), cloth = hash(o.top * 7 + o.legs + o.hair);
    this.outfits[i] = o;
    const older = seed > 0.62 ? 1 : 0, style = o.hairStyle ?? 'short';
    this.look[i] = {
      variant: (o.female ? 2 : 0) + older,
      hair: style === 'bald' ? null : style === 'short' && !o.female && fract(seed * 5) < 0.4 ? 'crop' : style,
    };
    const d = this.table.image.data as Float32Array, at = (i * ROW + BONES * 3) * 4, c = new THREE.Color();
    [o.skin, o.top, o.legs, o.hair, o.shoes].forEach((h, k) => {
      c.setHex(h);
      // Skin a little deeper and warmer, fabrics and leather a touch darker than the flat colours.
      if (k === 0) c.setRGB(c.r * 0.88, c.g * 0.78, c.b * 0.71);
      else if (k !== 3) {
        const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
        c.setRGB((c.r + (l - c.r) * 0.06) * 0.86, (c.g + (l - c.g) * 0.06) * 0.86, (c.b + (l - c.b) * 0.06) * 0.86);
      }
      d.set([c.r, c.g, c.b, 1], at + k * 4);
    });
    // Realistic bodies are always dressed: `bare` outfits get a T-shirt and shorts.
    const bare = o.shortSleeves || o.bare;
    const cut = bare ? (cloth > 0.7 ? 3 : 0) : Math.floor(cloth * 4);
    d.set([bare ? 1 : 0, o.shorts || o.bare ? 1 : 0, o.female ? 1 : 0, cut], at + 5 * 4);
    d.set([seed, 0, 0, 0], at + 6 * 4);
    this.dirty = true;
  }

  setPose(i: number, root: THREE.Matrix4, p: Pose, foreR: THREE.Matrix4, headM: THREE.Matrix4) {
    if (!data) return;
    const o = this.outfits[i] ?? DEFAULT_OUTFIT;
    if (!this.look[i]) this.setOutfit(i, o);
    const rig = data.rigs[this.look[i].variant], build = o.female ? 0 : 0.04 - (o.build ?? 0) * 0.3;
    const d = this.table.image.data as Float32Array, row = i * ROW * 4;
    /** Joint frame × fix × (rest vertex − rest joint). */
    const write = (bone: number, frame: THREE.Matrix4, rest: THREE.Vector3, fix?: THREE.Matrix4) => {
      m1.copy(frame);
      if (fix) m1.multiply(fix);
      m1.multiply(m2.makeTranslation(-rest.x, -rest.y, -rest.z));
      const e = m1.elements, a = row + bone * 12;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) d[a + r * 4 + c] = e[c * 4 + r];
    };
    const rot = (m: THREE.Matrix4, x: number, y: number, z: number, order: THREE.EulerOrder = 'XYZ') => m.multiply(m2.makeRotationFromEuler(eu.set(x, y, z, order)));
    const move = (m: THREE.Matrix4, x: number, y: number, z: number) => m.multiply(m2.makeTranslation(x, y, z));
    const h = (o.height ?? 1) * 1.015, w = h * (1 + build * 0.5);
    const base = root.clone().multiply(m2.makeScale(w, h, w));
    const pv = rig.pelvis;
    const pelvis = rot(move(base.clone(), pv.x + p.x, pv.y + rig.drop + p.y, pv.z), p.lean, p.twist, p.sway, 'YXZ');
    write(0, pelvis, pv);
    const chest = rot(move(pelvis.clone(), 0, rig.waist.y - pv.y, 0), p.chestX, p.chestTwist, p.chestZ, 'YXZ');
    write(1, chest, rig.waist);
    const head = rot(move(chest.clone(), rig.neck.x, rig.neck.y - rig.waist.y, rig.neck.z - rig.waist.z), p.headX, p.headY, p.headZ, 'YXZ');
    write(2, head, rig.neck);
    headM.copy(move(head.clone(), 0, 1.48 - rig.neck.y, -rig.neck.z));
    for (const s of [0, 1]) {
      const sh = s ? p.rSh : p.lSh, S = rig.sh[s];
      const upper = rot(move(chest.clone(), S.x, S.y - rig.waist.y, S.z - rig.waist.z), sh[0], sh[1], sh[2]);
      write(3 + s, upper, S, rig.armFix[s]);
      const lower = rot(move(upper.clone(), 0, -rig.arm, 0), s ? p.rEl : p.lEl, 0, 0);
      write(5 + s, lower, rig.el[s], rig.foreFix[s]);
      if (s) foreR.copy(lower);
      const hip = s ? p.rHip : p.lHip, H = rig.hip[s];
      const thigh = rot(move(pelvis.clone(), H.x, H.y - pv.y, H.z - pv.z), hip[0], 0, hip[1]);
      write(7 + s, thigh, H, rig.thighFix[s]);
      const shin = rot(move(thigh.clone(), 0, -rig.thigh, 0), s ? p.rKnee : p.lKnee, 0, 0);
      write(9 + s, shin, rig.knee[s], rig.shinFix[s]);
      write(11 + s, rot(move(shin.clone(), 0, -rig.shin, 0), s ? p.rFoot : p.lFoot, 0, 0), rig.ankle[s]);
    }
    const g = this.group.matrixWorld.elements, e = pelvis.elements;
    const x = g[0] * e[12] + g[4] * e[13] + g[8] * e[14] + g[12], y = g[1] * e[12] + g[5] * e[13] + g[9] * e[14] + g[13], z = g[2] * e[12] + g[6] * e[13] + g[10] * e[14] + g[14];
    const dist = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
    const lod = dist < (this.lod[i] === 0 ? NEAR + 2 : NEAR) ? 0 : 1;
    if (lod !== this.lod[i]) {
      this.lod[i] = lod;
      this.dirty = true;
    }
  }

  commit() {
    this.table.needsUpdate = true;
    if (!data || !this.dirty) return;
    this.dirty = false;
    this.mats ??= material(this.table);
    const lists = new Map<string, number[]>();
    for (let i = 0; i < this.n; i++) {
      const l = this.look[i];
      if (!l) continue;
      for (const part of l.hair ? ['body', l.hair] : ['body']) {
        const key = `${VARIANTS[l.variant]}:${part}:${this.lod[i] ?? 1}`;
        lists.get(key)?.push(i) ?? lists.set(key, [i]);
      }
    }
    for (const [key, mesh] of this.meshes) mesh.visible = lists.has(key);
    for (const [key, list] of lists) {
      let mesh = this.meshes.get(key);
      if (!mesh) {
        const src = data.geo[key], g = new THREE.InstancedBufferGeometry();
        for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a);
        g.setIndex(src.index);
        g.setAttribute('person', new THREE.InstancedBufferAttribute(new Float32Array(this.max), 1));
        mesh = new THREE.Mesh(g, this.mats.mat);
        mesh.customDepthMaterial = this.mats.depth;
        mesh.frustumCulled = false;
        mesh.castShadow = this.castShadow;
        mesh.receiveShadow = true;
        this.meshes.set(key, mesh);
        this.group.add(mesh);
      }
      const g = mesh.geometry as THREE.InstancedBufferGeometry, a = g.attributes.person as THREE.InstancedBufferAttribute;
      a.array.set(list);
      a.needsUpdate = true;
      g.instanceCount = list.length;
    }
  }

  dispose() {
    for (const m of this.meshes.values()) {
      m.geometry.dispose();
      m.removeFromParent();
    }
    this.meshes.clear();
    this.mats?.mat.dispose();
    this.mats?.depth.dispose();
    this.mats = undefined;
    this.table.dispose();
  }
}

const fract = (v: number) => v - Math.floor(v);
