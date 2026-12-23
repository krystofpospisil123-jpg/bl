// Procedural human: a rig of 11 body parts (hips, chest, head, hair, upper arms, forearms with
// hands, thighs, shins with shoes) with elbows and knees, a face (eyes, brows, nose, mouth, ears)
// and several hairstyles. One shared material colours each vertex by its "slot" (skin, top,
// legs, hair, shoes, sleeve, shin) from per-instance colours, so a whole crowd with different
// clothes is drawn with one instanced mesh per body part (a few draw calls for everyone).
import * as THREE from 'three';
import { realism } from '../render/realism.ts';
import { blendPose, gait, stepLength as gaitStep } from './gait.ts';
import { PeopleCrowd } from './People.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type HairStyle = 'short' | 'long' | 'bun' | 'cap' | 'bald' | 'ponytail';

export interface Outfit {
  skin: number;
  hair: number;
  top: number;
  legs: number;
  shoes: number;
  /** T-shirt (bare forearms) and shorts / skirt (bare shins). */
  shortSleeves?: boolean;
  shorts?: boolean;
  hairStyle?: HairStyle;
  /** Female body shape (bust, narrower waist, rounder hips). */
  female?: boolean;
  /** Lingerie / swimwear: only `top` (bra) and `legs` (briefs) are covered, the rest is skin. */
  bare?: boolean;
  /** 0 broad shoulders .. 1 slim with wider hips. */
  build?: number;
  /** Overall height scale (1 = 1.78 m). */
  height?: number;
}

export const DEFAULT_OUTFIT: Outfit = { skin: 0xe0b394, hair: 0x3a2a1e, top: 0x2f6d8f, legs: 0x2e3442, shoes: 0x1f1f1f, hairStyle: 'short' };

/** Colour slots baked into the vertices. */
const SKIN = 0, TOP = 1, LEGS = 2, HAIR = 3, SHOES = 4, SLEEVE = 5, SHIN = 6, FIXED = 7, BODY = 8, THIGH = 9;

const HAIR_STYLES: HairStyle[] = ['short', 'long', 'bun', 'cap', 'ponytail'];

/** Joint angles of one pose (radians); see `restPose`. */
export interface Pose {
  /** Hips: sideways and height offset, forward lean, sideways sway, turn. */
  x: number; y: number; lean: number; sway: number; twist: number;
  /** Chest relative to the hips. */
  chestTwist: number; chestX: number; chestZ: number;
  headX: number; headY: number; headZ: number;
  /** Shoulders: x forward/back (negative = forward), y twist, z out to the side; elbow bend (negative). */
  lSh: [number, number, number]; lEl: number;
  rSh: [number, number, number]; rEl: number;
  /** Hips: x forward/back (negative = forward), z out; knee bend (positive). */
  lHip: [number, number]; lKnee: number;
  rHip: [number, number]; rKnee: number;
  /** Ankles: toe down (positive) or up. Only the realistic bodies have them. */
  lFoot: number; rFoot: number;
}

export function restPose(): Pose {
  return {
    x: 0, y: 0, lean: 0, sway: 0, twist: 0, chestTwist: 0, chestX: 0, chestZ: 0, headX: 0, headY: 0, headZ: 0,
    lSh: [0, 0, 0.07], lEl: -0.12, rSh: [0, 0, -0.07], rEl: -0.12, lHip: [0, 0.02], lKnee: 0.03, rHip: [0, -0.02], rKnee: 0.03, lFoot: 0, rFoot: 0,
  };
}

// ---------------------------------------------------------------- geometry

function tag(g: THREE.BufferGeometry, slot: number, fixed = 0x000000): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute('uv');
  const n = ng.attributes.position.count;
  ng.setAttribute('slot', new THREE.BufferAttribute(new Float32Array(n).fill(slot), 1));
  const c = new THREE.Color(fixed);
  const f = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) f.set([c.r, c.g, c.b], i * 3);
  ng.setAttribute('fixedColor', new THREE.BufferAttribute(f, 3));
  return ng;
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, slot: number, fixed?: number) =>
  tag(new THREE.BoxGeometry(w, h, d).translate(x, y, z), slot, fixed);
const ball = (r: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, slot: number, fixed?: number, seg = 10) =>
  tag(new THREE.SphereGeometry(r, seg, Math.max(6, seg - 2)).scale(sx, sy, sz).translate(x, y, z), slot, fixed);

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)!;
  g.computeBoundingSphere();
  return g;
}

export type PartName = 'hips' | 'chest' | 'hipsF' | 'chestF' | 'head' | 'armL' | 'armR' | 'foreL' | 'foreR' | 'thighL' | 'thighR' | 'shinL' | 'shinR';

let geos: (Record<PartName, THREE.BufferGeometry> & { hair: Record<string, THREE.BufferGeometry> }) | null = null;

/** Smooth limb or body part turned from a profile of [radius, y] points (y going down from the joint). */
function turned(profile: [number, number][], slot: number, segs = 14, zScale = 1): THREE.BufferGeometry {
  // LatheGeometry wants the profile from bottom to top.
  const pts = [...profile].sort((p, q) => p[1] - q[1]).map(([r, y]) => new THREE.Vector2(r, y));
  return tag(new THREE.LatheGeometry(pts, segs).scale(1, 1, zScale), slot);
}

function buildGeometries() {
  if (geos) return geos;
  // Neck, collar and the shirt hem shared by both chests.
  const neck = () => [
    tag(new THREE.CylinderGeometry(0.045, 0.052, 0.13, 14).translate(0, 0.545, 0.004), SKIN),
    tag(new THREE.TorusGeometry(0.06, 0.012, 6, 18).rotateX(Math.PI / 2).scale(1, 1, 0.9).translate(0, 0.492, 0.004), BODY),
  ];
  // Chest (pivot at the waist, y = 0.98 m): rounded ribcage, pecs, shoulder caps, hem.
  const chest = merge([
    turned([[0, -0.012], [0.142, -0.01], [0.146, 0.06], [0.155, 0.14], [0.172, 0.24], [0.185, 0.33], [0.19, 0.39], [0.178, 0.44], [0.14, 0.475], [0.08, 0.498], [0, 0.505]], BODY, 22, 0.62),
    ball(0.07, 0.068, 0.36, 0.062, 1.15, 0.72, 0.6, BODY, undefined, 14),
    ball(0.07, -0.068, 0.36, 0.062, 1.15, 0.72, 0.6, BODY, undefined, 14),
    ball(0.062, 0.168, 0.43, 0, 1, 0.85, 1.05, BODY, undefined, 14),
    ball(0.062, -0.168, 0.43, 0, 1, 0.85, 1.05, BODY, undefined, 14),
    tag(new THREE.TorusGeometry(0.144, 0.012, 6, 24).rotateX(Math.PI / 2).scale(1, 1, 0.63).translate(0, 0.004, 0), BODY),
    ...neck(),
  ]);
  // Female chest: narrower waist and shoulders, bust (the "top" slot = bra or blouse), straps.
  const chestF = merge([
    turned([[0, -0.012], [0.126, -0.01], [0.122, 0.07], [0.13, 0.16], [0.15, 0.26], [0.16, 0.35], [0.163, 0.41], [0.15, 0.452], [0.12, 0.478], [0.07, 0.498], [0, 0.505]], BODY, 22, 0.62),
    ball(0.055, 0.15, 0.43, 0, 1, 0.85, 1.05, BODY, undefined, 14),
    ball(0.055, -0.15, 0.43, 0, 1, 0.85, 1.05, BODY, undefined, 14),
    ball(0.074, 0.062, 0.315, 0.06, 1, 0.92, 0.92, TOP, undefined, 16),
    ball(0.074, -0.062, 0.315, 0.06, 1, 0.92, 0.92, TOP, undefined, 16),
    tag(new THREE.CylinderGeometry(0.147, 0.143, 0.04, 22, 1, true).scale(1, 1, 0.66).translate(0, 0.262, 0), TOP),
    tag(new THREE.BoxGeometry(0.013, 0.17, 0.013).rotateX(0.35).translate(0.072, 0.42, 0.043), TOP),
    tag(new THREE.BoxGeometry(0.013, 0.17, 0.013).rotateX(0.35).translate(-0.072, 0.42, 0.043), TOP),
    ...neck(),
  ]);
  // Hips (pivot at the waist): trousers or briefs in the "legs" slot.
  const hips = merge([
    turned([[0, 0.02], [0.148, 0.02], [0.16, -0.03], [0.162, -0.09], [0.14, -0.145], [0.08, -0.16], [0, -0.162]], LEGS, 20, 0.7),
    tag(new THREE.CylinderGeometry(0.152, 0.152, 0.036, 20, 1, true).scale(1, 1, 0.69).translate(0, 0.0, 0), FIXED, 0x2a2420),
    box(0.04, 0.03, 0.012, 0, 0, 0.106, FIXED, 0xb8a070),
    box(0.012, 0.1, 0.006, 0, -0.07, 0.111, LEGS),
  ]);
  const hipsF = merge([
    turned([[0, 0.02], [0.13, 0.02], [0.168, -0.04], [0.178, -0.09], [0.15, -0.145], [0.09, -0.162], [0, -0.164]], LEGS, 20, 0.74),
    ball(0.085, 0.066, -0.078, -0.05, 1, 1.05, 0.85, LEGS, undefined, 14),
    ball(0.085, -0.066, -0.078, -0.05, 1, 1.05, 0.85, LEGS, undefined, 14),
    tag(new THREE.CylinderGeometry(0.128, 0.13, 0.05, 18, 1, true).scale(1, 1, 0.7).translate(0, 0.0, 0), BODY),
  ]);
  // Head (pivot at the base of the neck): skull, jaw, chin, cheeks, ears, eyes with lids and
  // irises, brows, nose, lips.
  const LIP = 0xb0625a;
  const head = merge([
    ball(0.098, 0, 0.18, -0.006, 1, 1.12, 1.08, SKIN, undefined, 22),
    ball(0.078, 0, 0.122, 0.022, 1, 0.92, 1.05, SKIN, undefined, 18),
    ball(0.03, 0, 0.088, 0.068, 1.2, 0.9, 1, SKIN, undefined, 12),
    ball(0.026, 0.044, 0.142, 0.056, 1, 0.85, 0.75, SKIN, undefined, 12),
    ball(0.026, -0.044, 0.142, 0.056, 1, 0.85, 0.75, SKIN, undefined, 12),
    ball(0.021, 0.099, 0.166, -0.006, 0.42, 1.25, 0.9, SKIN, undefined, 12),
    ball(0.021, -0.099, 0.166, -0.006, 0.42, 1.25, 0.9, SKIN, undefined, 12),
    ...[1, -1].flatMap((sx) => [
      ball(0.016, sx * 0.037, 0.178, 0.084, 1.25, 0.78, 0.6, FIXED, 0xf4f2ee, 12),
      ball(0.0085, sx * 0.037, 0.178, 0.092, 1, 1, 0.5, FIXED, 0x5a3e26, 10),
      ball(0.004, sx * 0.037, 0.178, 0.0965, 1, 1, 0.4, FIXED, 0x0e0a08, 8),
      ball(0.017, sx * 0.037, 0.187, 0.085, 1.3, 0.45, 0.66, SKIN, undefined, 12),
      tag(new THREE.BoxGeometry(0.038, 0.008, 0.012).rotateZ(sx * -0.12).translate(sx * 0.04, 0.204, 0.094), HAIR),
    ]),
    tag(new THREE.BoxGeometry(0.017, 0.05, 0.022).rotateX(-0.28).translate(0, 0.16, 0.098), SKIN),
    ball(0.014, 0, 0.139, 0.11, 1.15, 0.9, 1, SKIN, undefined, 12),
    ball(0.009, 0.012, 0.137, 0.103, 1, 0.8, 1, SKIN, undefined, 8),
    ball(0.009, -0.012, 0.137, 0.103, 1, 0.8, 1, SKIN, undefined, 8),
    ball(0.019, 0, 0.117, 0.093, 1.4, 0.38, 0.6, FIXED, LIP, 12),
    ball(0.018, 0, 0.107, 0.091, 1.3, 0.45, 0.6, FIXED, 0xa45550, 12),
  ]);
  // Hair styles (same pivot as the head).
  const cap = (theta: number, r = 0.104) => tag(new THREE.SphereGeometry(r, 22, 10, 0, Math.PI * 2, 0, theta).scale(1, 1.12, 1.12).rotateX(-0.32).translate(0, 0.19, -0.01), HAIR);
  const sideburns = [box(0.012, 0.04, 0.022, 0.096, 0.158, 0.02, HAIR), box(0.012, 0.04, 0.022, -0.096, 0.158, 0.02, HAIR)];
  const hair: Record<string, THREE.BufferGeometry> = {
    short: merge([cap(Math.PI * 0.52), ...sideburns]),
    long: merge([cap(Math.PI * 0.56, 0.106), ball(0.1, 0, 0.1, -0.06, 1.02, 1.5, 0.55, HAIR, undefined, 16),
      tag(new THREE.BoxGeometry(0.035, 0.2, 0.07).translate(0.088, 0.1, -0.015), HAIR), tag(new THREE.BoxGeometry(0.035, 0.2, 0.07).translate(-0.088, 0.1, -0.015), HAIR)]),
    bun: merge([cap(Math.PI * 0.56), ball(0.05, 0, 0.25, -0.1, 1, 1, 1, HAIR, undefined, 14)]),
    ponytail: merge([cap(Math.PI * 0.56), ball(0.03, 0, 0.21, -0.115, 1, 1, 1, HAIR), tag(new THREE.CylinderGeometry(0.03, 0.01, 0.22, 10).rotateX(0.35).translate(0, 0.12, -0.15), HAIR)]),
    // Baseball cap in the colour of the top (police: dark blue).
    cap: merge([
      tag(new THREE.SphereGeometry(0.108, 22, 10, 0, Math.PI * 2, 0, Math.PI * 0.5).scale(1, 0.95, 1.1).translate(0, 0.2, 0), TOP),
      tag(new THREE.CylinderGeometry(0.09, 0.09, 0.012, 20, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.15).translate(0, 0.205, 0.075), TOP),
      ball(0.012, 0, 0.305, 0, 1, 0.6, 1, TOP),
      ...sideburns,
      box(0.18, 0.04, 0.02, 0, 0.17, -0.1, HAIR),
    ]),
  };
  // Arms: upper arm with a deltoid and the shirt sleeve over it, forearm with a hand
  // (palm, four fingers and a thumb on the inner side), built per side.
  const upper = () => merge([
    turned([[0, 0.032], [0.045, 0.026], [0.06, 0.0], [0.062, -0.05], [0.056, -0.12], [0.05, -0.2], [0.046, -0.26], [0.042, -0.285], [0.025, -0.3], [0, -0.304]], SLEEVE, 14),
    turned([[0, 0.037], [0.05, 0.03], [0.068, 0.0], [0.07, -0.06], [0.068, -0.125], [0.0, -0.126]], BODY, 14),
  ]);
  const fore = (side: number) => {
    const fingers: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 4; k++) {
      const x = (k - 1.5) * 0.0165, len = [0.034, 0.042, 0.04, 0.032][side > 0 ? 3 - k : k];
      fingers.push(tag(new THREE.CapsuleGeometry(0.0082, len, 3, 6).rotateX(0.28).translate(x, -0.345 - len / 2, 0.012), SKIN));
    }
    return merge([
      turned([[0, 0.022], [0.046, 0.012], [0.05, -0.04], [0.047, -0.1], [0.039, -0.19], [0.032, -0.24], [0.028, -0.255], [0, -0.26]], SLEEVE, 14),
      ball(1, 0, -0.3, 0.004, 0.037, 0.05, 0.018, SKIN, undefined, 12),
      ...fingers,
      tag(new THREE.CapsuleGeometry(0.0095, 0.03, 3, 6).rotateZ(side * 0.75).rotateX(0.4).translate(-side * 0.036, -0.3, 0.02), SKIN),
    ]);
  };
  const thigh = () => merge([turned([[0, 0.035], [0.07, 0.025], [0.09, -0.03], [0.089, -0.12], [0.08, -0.25], [0.069, -0.37], [0.062, -0.43], [0.045, -0.455], [0, -0.46]], THIGH, 16)]);
  const shin = () => merge([
    turned([[0, 0.025], [0.06, 0.018], [0.064, -0.03], [0.066, -0.11], [0.057, -0.23], [0.047, -0.34], [0.044, -0.4], [0.0, -0.41]], SHIN, 16),
    // Trouser hem, shoe (upper, toe cap, laces, sole).
    tag(new THREE.CylinderGeometry(0.052, 0.054, 0.035, 14, 1, true).translate(0, -0.392, 0), SHIN),
    ball(1, 0, -0.44, 0.025, 0.052, 0.042, 0.1, SHOES, undefined, 14),
    ball(1, 0, -0.452, 0.1, 0.047, 0.032, 0.06, SHOES, undefined, 12),
    box(0.03, 0.006, 0.07, 0, -0.402, 0.065, FIXED, 0xe8e6e0),
    box(0.1, 0.022, 0.255, 0, -0.474, 0.045, FIXED, 0xd8d6d0),
  ]);
  geos = { chest, hips, chestF, hipsF, head, armL: upper(), armR: upper(), foreL: fore(1), foreR: fore(-1), thighL: thigh(), thighR: thigh(), shinL: shin(), shinR: shin(), hair };
  return geos;
}

// ---------------------------------------------------------------- material

let material: THREE.MeshStandardMaterial | null = null;

export function humanMaterial(): THREE.MeshStandardMaterial {
  if (material) return material;
  material = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0 });
  material.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float slot; attribute vec3 fixedColor;
        attribute vec3 iSkin; attribute vec3 iTop; attribute vec3 iLegs; attribute vec3 iHair; attribute vec3 iShoes; attribute vec3 iFlags;
        varying vec3 vTint;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 sleeve = mix(iTop, iSkin, iFlags.x), shin = mix(iLegs, iSkin, iFlags.y);
        vec3 bodyC = mix(iTop, iSkin, iFlags.z), thighC = mix(iLegs, iSkin, iFlags.z);
        vTint = slot < 0.5 ? iSkin : slot < 1.5 ? iTop : slot < 2.5 ? iLegs : slot < 3.5 ? iHair : slot < 4.5 ? iShoes : slot < 5.5 ? sleeve : slot < 6.5 ? shin : slot < 7.5 ? fixedColor : slot < 8.5 ? bodyC : thighC;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vTint, opacity );');
  };
  material.customProgramCacheKey = () => 'human-rig-v2';
  return material;
}

// ---------------------------------------------------------------- crowd

const PARTS: PartName[] = ['hips', 'chest', 'hipsF', 'chestF', 'head', 'armL', 'armR', 'foreL', 'foreR', 'thighL', 'thighR', 'shinL', 'shinR'];
const COLOR_ATTRS = ['iSkin', 'iTop', 'iLegs', 'iHair', 'iShoes'] as const;

/** A set of people drawn with one instanced mesh per body part. */
export class HumanCrowd {
  readonly group = new THREE.Group();
  private meshes = new Map<string, THREE.InstancedMesh>();
  private outfits: Outfit[] = [];
  private styles: (HairStyle | undefined)[] = [];
  /** World (or group-local) matrices of the last pose, per person: forearm ends for guns. */
  readonly foreR: THREE.Matrix4[] = [];
  readonly headM: THREE.Matrix4[] = [];

  /** Realistic people draw themselves. */
  private real?: PeopleCrowd;

  constructor(readonly max: number, castShadow = true) {
    for (let i = 0; i < max; i++) {
      this.foreR.push(new THREE.Matrix4());
      this.headM.push(new THREE.Matrix4());
    }
    if (realism) {
      this.real = new PeopleCrowd(this.group, max, castShadow);
      return;
    }
    const g = buildGeometries();
    const mat = humanMaterial();
    const add = (key: string, geo: THREE.BufferGeometry) => {
      // Own geometry object per mesh (shared vertex buffers) so it can carry its own instance colours.
      const own = new THREE.BufferGeometry();
      for (const [k, v] of Object.entries(geo.attributes)) own.setAttribute(k, v);
      own.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
      for (const a of COLOR_ATTRS) own.setAttribute(a, new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3));
      own.setAttribute('iFlags', new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3));
      const mesh = new THREE.InstancedMesh(own, mat, max);
      mesh.castShadow = castShadow;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.meshes.set(key, mesh);
      this.group.add(mesh);
    };
    for (const p of PARTS) add(p, g[p]);
    for (const s of HAIR_STYLES) add(`hair:${s}`, g.hair[s]);
  }

  set count(n: number) {
    if (this.real) this.real.count = n;
    for (const mesh of this.meshes.values()) mesh.count = n;
  }

  /** Sets the clothes of person `i`. */
  setOutfit(i: number, o: Outfit) {
    if (this.real) return this.real.setOutfit(i, o);
    this.outfits[i] = o;
    this.styles[i] = o.hairStyle ?? 'short';
    const cols = [o.skin, o.top, o.legs, o.hair, o.shoes].map((h) => new THREE.Color(h));
    for (const mesh of this.meshes.values()) {
      const geo = mesh.geometry;
      COLOR_ATTRS.forEach((a, k) => {
        const attr = geo.attributes[a] as THREE.InstancedBufferAttribute;
        attr.setXYZ(i, cols[k].r, cols[k].g, cols[k].b);
        attr.needsUpdate = true;
      });
      const f = geo.attributes.iFlags as THREE.InstancedBufferAttribute;
      f.setXYZ(i, o.shortSleeves || o.bare ? 1 : 0, o.shorts || o.bare ? 1 : 0, o.bare ? 1 : 0);
      f.needsUpdate = true;
    }
  }

  /** Places person `i` with the root matrix (feet, facing +Z) in the given pose. */
  setPose(i: number, root: THREE.Matrix4, p: Pose) {
    if (this.real) return this.real.setPose(i, root, p, this.foreR[i], this.headM[i]);
    const o = this.outfits[i] ?? DEFAULT_OUTFIT;
    const build = o.build ?? 0;
    const e = new THREE.Euler();
    const rot = (x: number, y: number, z: number, order: THREE.EulerOrder = 'XYZ') => {
      e.set(x, y, z, order);
      return new THREE.Matrix4().makeRotationFromEuler(e);
    };
    const at = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
    const put = (key: string, mat: THREE.Matrix4) => this.meshes.get(key)!.setMatrixAt(i, mat);
    const h = o.height ?? 1;
    const base = root.clone().multiply(new THREE.Matrix4().makeScale(h, h, h));
    const pelvis = base.clone().multiply(at(0, 0.98 + p.y, 0)).multiply(rot(p.lean, p.twist, p.sway, 'YXZ'));
    // Slim build: narrower shoulders, wider hips.
    const hide0 = new THREE.Matrix4().makeScale(0, 0, 0);
    const fem = !!o.female;
    put(fem ? 'hipsF' : 'hips', pelvis.clone().multiply(new THREE.Matrix4().makeScale(1 + (fem ? 0 : build * 0.1), 1, 1)));
    put(fem ? 'hips' : 'hipsF', hide0);
    const chest = pelvis.clone().multiply(rot(p.chestX, p.chestTwist, p.chestZ, 'YXZ'));
    const shoulderW = 1 - build * 0.12;
    put(fem ? 'chestF' : 'chest', fem ? chest : chest.clone().multiply(new THREE.Matrix4().makeScale(shoulderW, 1, 1 - build * 0.05)));
    put(fem ? 'chest' : 'chestF', hide0);
    const head = chest.clone().multiply(at(0, 0.5, 0)).multiply(rot(p.headX, p.headY, p.headZ, 'YXZ'));
    put('head', head);
    this.headM[i].copy(head);
    const hide = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const st of HAIR_STYLES) put(`hair:${st}`, this.styles[i] === st ? head : hide);
    for (const [side, sh, el, arm, fore] of [[1, p.lSh, p.lEl, 'armL', 'foreL'], [-1, p.rSh, p.rEl, 'armR', 'foreR']] as const) {
      const upper = chest.clone().multiply(at(side * 0.195 * shoulderW, 0.435, 0)).multiply(rot(sh[0], sh[1], sh[2]));
      put(arm, upper);
      const lower = upper.clone().multiply(at(0, -0.28, 0)).multiply(rot(el, 0, 0));
      put(fore, lower);
      if (side < 0) this.foreR[i].copy(lower);
    }
    for (const [side, hip, knee, thigh, shin] of [[1, p.lHip, p.lKnee, 'thighL', 'shinL'], [-1, p.rHip, p.rKnee, 'thighR', 'shinR']] as const) {
      const t = pelvis.clone().multiply(at(side * (0.092 + build * 0.01), -0.06, 0)).multiply(rot(hip[0], 0, hip[1]));
      put(thigh, t);
      put(shin, t.clone().multiply(at(0, -0.44, 0)).multiply(rot(knee, 0, 0)));
    }
  }

  /** Call after setting poses for this frame. */
  commit() {
    this.real?.commit();
    for (const mesh of this.meshes.values()) mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.real?.dispose();
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }
}

// ---------------------------------------------------------------- poses

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Length of one step (m) at a speed; the walk phase advances by π per step. */
export function stepLength(speed: number): number {
  return realism ? gaitStep(speed) : speed > 4 ? 1.55 : 1.1;
}

const standing = restPose();

/**
 * Walk / run cycle. `phase` advances with distance (see stepLength); `speed` in m/s; `t` seconds
 * (idle motion); `manner` 0..1 is the person's own way of walking.
 */
export function walkPose(out: Pose, phase: number, speed: number, t: number, manner = 0.5): Pose {
  if (realism) {
    // The first and last step grow out of the standing pose.
    const k = clamp01((speed - 0.1) / 0.6);
    if (k <= 0) return idlePose(out, t);
    Object.assign(out, restPose());
    gait(out, phase, speed, manner);
    if (k < 1) blendPose(out, idlePose(standing, t), 1 - k * k * (3 - 2 * k));
    return out;
  }
  const r = restPose();
  Object.assign(out, r);
  const run = clamp01((speed - 3.2) / 2.5);
  const A = Math.min(1, speed / 1.6) * (0.42 + run * 0.32);
  const s = Math.sin(phase), c = Math.cos(phase);
  if (speed < 0.15) return idlePose(out, t);
  out.lHip = [-s * A, 0.02];
  out.rHip = [s * A, -0.02];
  // Knee bends while the leg swings forward, more when running.
  out.lKnee = 0.08 + Math.max(0, c) * A * (1.3 + run * 1.2) + Math.max(0, s) * 0.12 * A;
  out.rKnee = 0.08 + Math.max(0, -c) * A * (1.3 + run * 1.2) + Math.max(0, -s) * 0.12 * A;
  // Arms swing against the legs; elbows bend more when running.
  const armA = A * (0.75 + run * 0.4);
  out.lSh = [s * armA, 0, 0.08 + run * 0.08];
  out.rSh = [-s * armA, 0, -0.08 - run * 0.08];
  out.lEl = -(0.2 + run * 1.1 + Math.max(0, -s) * 0.35 * A);
  out.rEl = -(0.2 + run * 1.1 + Math.max(0, s) * 0.35 * A);
  // Body: bob (highest when the legs pass), hip turn, counter-turned chest, lean when running.
  out.y = (Math.cos(2 * phase) * 0.5 - 0.5) * (0.025 + run * 0.04) * Math.min(1, speed);
  out.twist = s * 0.1 * A;
  out.chestTwist = -s * 0.18 * A;
  out.sway = s * 0.025;
  out.lean = 0.03 + run * 0.17;
  out.headX = -out.lean * 0.6;
  out.headY = -out.twist - out.chestTwist * 0.6;
  return out;
}

/** Standing: breathing, small weight shifts and a look around now and then. */
export function idlePose(out: Pose, t: number): Pose {
  Object.assign(out, restPose());
  const br = Math.sin(t * 1.7);
  out.chestX = -br * 0.012;
  out.lSh = [br * 0.015, 0, 0.07 + br * 0.01];
  out.rSh = [-br * 0.015, 0, -0.07 - br * 0.01];
  const shift = Math.sin(t * 0.45);
  out.sway = shift * 0.025;
  out.lHip = [0, 0.02 - shift * 0.025];
  out.rHip = [0, -0.02 - shift * 0.025];
  out.lKnee = 0.05 + Math.max(0, shift) * 0.08;
  out.rKnee = 0.05 + Math.max(0, -shift) * 0.08;
  const look = Math.sin(t * 0.31) * Math.sin(t * 0.17);
  out.headY = look * 0.55;
  out.headX = Math.sin(t * 0.23) * 0.06;
  return out;
}

/** In the air: knees up, arms out. */
export function airPose(out: Pose): Pose {
  Object.assign(out, restPose());
  out.lHip = [-0.6, 0.05]; out.rHip = [0.15, -0.05];
  out.lKnee = 1.0; out.rKnee = 0.5;
  out.lSh = [-0.5, 0, 0.45]; out.rSh = [-0.5, 0, -0.45];
  out.lEl = -0.5; out.rEl = -0.5;
  out.lean = 0.08;
  return out;
}

/** Aiming a pistol with both hands along the view. */
export function aimArms(out: Pose) {
  out.rSh = [-Math.PI / 2 + 0.06, 0, 0.05];
  out.rEl = -0.02;
  out.lSh = [-Math.PI / 2 + 0.25, 0, -0.55];
  out.lEl = -0.45;
  out.chestTwist = 0.18;
  out.headY = -0.15;
}

/** Lying knocked down: limbs loose. */
export function limpPose(out: Pose): Pose {
  Object.assign(out, restPose());
  out.lSh = [-0.3, 0, 0.9]; out.rSh = [0.2, 0, -1.0];
  out.lEl = -0.6; out.rEl = -0.3;
  out.lHip = [-0.1, 0.18]; out.rHip = [-0.35, -0.12];
  out.lKnee = 0.2; out.rKnee = 0.7;
  out.headY = 0.5;
  return out;
}

/** Dancing (club): hip sways and arm moves; `style` picks one of several routines. */
export function dancePose(out: Pose, t: number, style: number): Pose {
  Object.assign(out, restPose());
  const b = t * Math.PI * 2 * 0.95; // ~114 bpm feel
  const s = Math.sin(b), c = Math.cos(b), s2 = Math.sin(b * 0.5);
  out.sway = s * 0.12;
  out.chestZ = -s * 0.1;
  out.y = -Math.abs(c) * 0.035;
  out.lHip = [-0.05, 0.05 + Math.max(0, s) * 0.08];
  out.rHip = [-0.05, -0.05 - Math.max(0, -s) * 0.08];
  out.lKnee = 0.12 + Math.max(0, -s) * 0.25;
  out.rKnee = 0.12 + Math.max(0, s) * 0.25;
  out.headZ = s * 0.12;
  out.headY = s2 * 0.3;
  switch (style % 4) {
    case 0: // arms up, waving
      out.lSh = [-0.2, 0, 2.4 + s * 0.25]; out.rSh = [-0.2, 0, -2.4 + s * 0.25];
      out.lEl = -0.5 - c * 0.3; out.rEl = -0.5 + c * 0.3;
      break;
    case 1: // hands on hips, body rolls
      out.lSh = [0.2, 0, 0.55]; out.rSh = [0.2, 0, -0.55];
      out.lEl = -1.9; out.rEl = -1.9;
      out.chestX = s * 0.12; out.twist = s2 * 0.35;
      break;
    case 2: // one arm up, one swinging
      out.lSh = [-0.3, 0, 2.6]; out.lEl = -0.3;
      out.rSh = [-0.6 - s * 0.6, 0, -0.35]; out.rEl = -0.9;
      out.twist = s * 0.25;
      break;
    default: // around the pole: one hand up holding it, leaning out
      out.rSh = [-0.4, 0, -2.5]; out.rEl = -0.2;
      out.lSh = [0.3 + s * 0.3, 0, 0.8]; out.lEl = -0.4;
      out.sway = 0.18 + s * 0.06; out.chestZ = -0.15;
      out.lKnee = 0.5 + Math.max(0, s) * 0.6; out.lHip = [-0.5 - Math.max(0, s) * 0.4, 0.1];
      break;
  }
  return out;
}

/** Sitting on a chair (seat 0.45 m): thighs forward, shins down. */
export function sitPose(out: Pose, t: number): Pose {
  idlePose(out, t);
  out.y = -0.5;
  out.lHip = [-1.5, 0.08]; out.rHip = [-1.5, -0.08];
  out.lKnee = 1.5; out.rKnee = 1.5;
  out.lSh = [-0.3, 0, 0.12]; out.rSh = [-0.4, 0, -0.12];
  out.lEl = -0.9; out.rEl = -1.0;
  out.sway = 0;
  return out;
}
