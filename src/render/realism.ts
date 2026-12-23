// Realistic graphics: terrain, trees, colours, and (in their own files) cars, people and
// buildings. Open the game with ?stara in the address for the old look.
//  • trees made of textured leaf cards instead of low-poly balls
//  • dense thin-bladed grass around the camera
//  • close-up grass and asphalt textures with relief on the ground, sharper road paint
//  • clear-coated car paint, brighter sky light, neutral (AgX) tone mapping and a light grade
import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';

const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
export const realism = !query.has('stara');

// The sun mirrored in lacquer is brighter than the picture buffer can hold; such a pixel turned
// into "infinity" and the glow filter spread it over the screen as a black rectangle.
THREE.ShaderChunk.opaque_fragment = THREE.ShaderChunk.opaque_fragment.replace('vec4( outgoingLight,', 'vec4( min( outgoingLight, vec3( 60.0 ) ),');

/** Seeded random numbers, so textures and shapes are the same on every visit. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas2d(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d', { willReadFrequently: true })! };
}

/** Tileable close-up lawn (one tile = 2 m): thousands of blades from dark soil to sunlit tips. */
export function makeGrassTile(size = 1024): THREE.Texture {
  const { c, g } = canvas2d(size, size);
  const rnd = seeded(11);
  g.fillStyle = '#2c3416';
  g.fillRect(0, 0, size, size);
  g.lineCap = 'round';
  const layers = 9000;
  for (let i = 0; i < layers; i++) {
    const t = i / layers;
    const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI * 2, l = (14 + rnd() * 34) * (size / 1024);
    const dry = rnd() < 0.1;
    const light = 14 + t * 24 + rnd() * 9;
    g.strokeStyle = dry ? `hsl(${46 + rnd() * 10} 36% ${light + 12}%)` : `hsl(${76 + rnd() * 24} ${30 + rnd() * 16}% ${light}%)`;
    g.lineWidth = (1.2 + rnd() * 2) * (size / 1024);
    const bend = (rnd() - 0.5) * l * 0.6, ex = Math.cos(a) * l, ey = Math.sin(a) * l;
    for (const ox of x < 60 ? [0, size] : x > size - 60 ? [0, -size] : [0])
      for (const oy of y < 60 ? [0, size] : y > size - 60 ? [0, -size] : [0]) {
        g.beginPath();
        g.moveTo(x + ox, y + oy);
        g.quadraticCurveTo(x + ox + ex / 2 - Math.sin(a) * bend, y + oy + ey / 2 + Math.cos(a) * bend, x + ox + ex, y + oy + ey);
        g.stroke();
      }
  }
  return tile(c, true);
}

/** Tileable asphalt (one tile = 1.5 m): stones of different greys pressed into dark binder. */
export function makeAsphaltTile(size = 1024): THREE.Texture {
  const { c, g } = canvas2d(size, size);
  const rnd = seeded(5);
  g.fillStyle = '#5c5c5c';
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 26000; i++) {
    const x = rnd() * size, y = rnd() * size, r = (0.8 + rnd() * rnd() * 5) * (size / 1024), v = Math.round(70 + rnd() * 120);
    g.fillStyle = `rgb(${v},${v},${v})`;
    for (const ox of x < 8 ? [0, size] : x > size - 8 ? [0, -size] : [0])
      for (const oy of y < 8 ? [0, size] : y > size - 8 ? [0, -size] : [0]) {
        g.beginPath();
        g.ellipse(x + ox, y + oy, r, r * (0.6 + rnd() * 0.4), rnd() * 3, 0, 7);
        g.fill();
      }
  }
  return tile(c, false);
}

function tile(c: HTMLCanvasElement, srgb: boolean) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Leaf atlas (4 cells): [0,0] broadleaf twig, [1,0] spruce branch, [0,1] whole broadleaf crown,
 * [1,1] left half: whole spruce, right half: bark. v runs up, as in three.js.
 */
export function makeLeafAtlas(S = 512): THREE.Texture {
  const { g } = canvas2d(S * 2, S * 2);
  const rnd = seeded(23);
  const leaf = (x: number, y: number, a: number, l: number, h: number, s: number, li: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.fillStyle = `hsl(${h} ${s}% ${li}%)`;
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(l * 0.45, -l * 0.42, l, 0);
    g.quadraticCurveTo(l * 0.45, l * 0.42, 0, 0);
    g.fill();
    g.fillStyle = `hsl(${h} ${s}% ${li * 0.8}%)`; // the half in shade
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(l * 0.45, l * 0.42, l, 0);
    g.fill();
    g.restore();
  };
  const cell = (cx: number, cy: number, w: number, draw: () => void) => {
    g.save();
    g.beginPath();
    g.rect(cx, cy, w, S);
    g.clip();
    g.translate(cx, cy);
    draw();
    g.restore();
  };
  // Broadleaf twig cluster.
  cell(0, 0, S, () => {
    g.strokeStyle = '#4a3b28';
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + rnd() * 0.5, l = S * (0.3 + rnd() * 0.12);
      g.lineWidth = S / 130;
      g.beginPath();
      g.moveTo(S / 2, S / 2);
      g.lineTo(S / 2 + Math.cos(a) * l, S / 2 + Math.sin(a) * l);
      g.stroke();
    }
    for (let i = 0; i < 330; i++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * S * 0.41 * (0.8 + 0.2 * Math.sin(a * 5));
      leaf(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r, a + (rnd() - 0.5) * 2, S * (0.05 + rnd() * 0.035), 78 + rnd() * 22, 34 + rnd() * 16, 19 + (i / 330) * 14 + rnd() * 7);
    }
  });
  // Spruce branch, growing upwards from the bottom edge of the cell.
  cell(S, 0, S, () => {
    const branch = (x: number, y: number, a: number, l: number, depth: number) => {
      const n = Math.round(l / (S / 170));
      for (let i = 0; i < n; i++) {
        const t = i / n, bx = x + Math.cos(a) * l * t, by = y + Math.sin(a) * l * t + t * t * l * 0.08;
        for (const sd of [-1, 1]) {
          const na = a + sd * (0.7 + rnd() * 0.45), nl = S * 0.034 * (1 - t * 0.4);
          g.strokeStyle = `hsl(${98 + rnd() * 26} ${24 + rnd() * 14}% ${13 + rnd() * 13 + t * 5}%)`;
          g.lineWidth = S / 230;
          g.beginPath();
          g.moveTo(bx, by);
          g.lineTo(bx + Math.cos(na) * nl, by + Math.sin(na) * nl);
          g.stroke();
        }
      }
      if (depth) for (let k = 1; k <= 8; k++) for (const sd of [-1, 1]) {
        const t = k / 9.2;
        branch(x + Math.cos(a) * l * t, y + Math.sin(a) * l * t, a + sd * 0.85, l * 0.46 * (1.05 - t * 0.75), depth - 1);
      }
    };
    branch(S / 2, S * 0.98, -Math.PI / 2, S * 0.92, 1);
  });
  // Whole broadleaf crown for distant trees: lit from above.
  cell(0, S, S, () => {
    const lobes = Array.from({ length: 13 }, (_, i) => {
      const a = (i / 13) * Math.PI * 2;
      return i ? { x: S / 2 + Math.cos(a) * S * 0.25, y: S * 0.49 + Math.sin(a) * S * 0.27, r: S * (0.15 + rnd() * 0.05) } : { x: S / 2, y: S / 2, r: S * 0.27 };
    });
    for (let i = 0; i < 3000; i++) {
      const o = lobes[Math.floor(rnd() * lobes.length)], a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * o.r;
      const x = o.x + Math.cos(a) * r, y = o.y + Math.sin(a) * r;
      const lit = (1 - y / S) * 9 - Math.sin(a) * (r / o.r) * 6;
      leaf(x, y, rnd() * 7, S * (0.018 + rnd() * 0.02), 78 + rnd() * 22, 32 + rnd() * 14, Math.max(9, 19 + lit + rnd() * 6));
    }
  });
  // Whole spruce for distant trees (left half of the last cell).
  cell(S, S, S / 2, () => {
    const w = S / 2;
    for (let i = 0; i < 5200; i++) {
      const t = Math.pow(rnd(), 0.62), tier = 0.72 + 0.28 * ((t * 11) % 1);
      const half = w * 0.45 * t * tier, u = rnd() * 2 - 1;
      const x = w / 2 + u * half, y = S * 0.02 + t * S * 0.94;
      g.strokeStyle = `hsl(${100 + rnd() * 24} ${22 + rnd() * 12}% ${10 + rnd() * 11 + ((t * 11) % 1) * 6}%)`;
      g.lineWidth = S / 210;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + u * S * 0.03, y + S * (0.014 + rnd() * 0.016));
      g.stroke();
    }
  });
  // Bark (right half): opaque.
  cell(S * 1.5, S, S / 2, () => {
    g.fillStyle = '#4b4033';
    g.fillRect(0, 0, S / 2, S);
    for (let i = 0; i < 900; i++) {
      g.strokeStyle = `hsl(${28 + rnd() * 10} ${12 + rnd() * 12}% ${12 + rnd() * 26}%)`;
      g.lineWidth = 1 + rnd() * 4;
      const x = rnd() * S / 2, y = rnd() * S;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (rnd() - 0.5) * 8, y + 12 + rnd() * 50);
      g.stroke();
    }
  });
  // Bleed the leaf colour into the transparent pixels (no dark rims in the mipmaps).
  const img = g.getImageData(0, 0, S * 2, S * 2), d = img.data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 8) {
    const right = (i / 4) % (S * 2) >= S;
    d[i] = right ? 34 : 62; d[i + 1] = right ? 48 : 78; d[i + 2] = right ? 28 : 34;
    d[i + 3] = 1; // not zero: canvas would drop the colour
  }
  const t = new THREE.DataTexture(new Uint8Array(d.buffer.slice(0)), S * 2, S * 2);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Car paint: with the new graphics a clear coat over the base colour, like real lacquer. */
export function lacquer(): THREE.MeshStandardMaterial {
  return realism ? new THREE.MeshPhysicalMaterial({ metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.04 }) : new THREE.MeshStandardMaterial({ metalness: 0.3 });
}

/**
 * Ambient occlusion from the depth of the picture itself: transparent leaves cast no square
 * shadows, and the scene is drawn once less per frame.
 */
export class DepthGTAOPass extends GTAOPass {
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, dt: number, mask: boolean) {
    const depth = readBuffer.depthTexture;
    this.gtaoMaterial.uniforms.tDepth.value = depth;
    this.pdMaterial.uniforms.tDepth.value = depth;
    super.render(renderer, writeBuffer, readBuffer, dt, mask);
  }
}

/** Final touch: soft contrast, a hint of warmth in the light and coolness in the shade, vignette. */
export const GradeShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = pow(max(c, 0.0), vec3(1.22));
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.5);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // Lively colours: pale ones gain most, strong ones stay as they are.
      float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
      c = max(mix(vec3(l), c, 1.30 + 0.34 * (1.0 - smoothstep(0.1, 0.7, s))), 0.0);
      c *= mix(vec3(1.0, 1.0, 1.0), vec3(1.025, 1.0, 0.965), smoothstep(0.15, 0.8, l));
      vec2 q = vUv - 0.5;
      c *= 1.0 - dot(q, q) * 0.3;
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/** The sky fills the shade with strong blue; the eye sees it nearly neutral. `k` 0..1 = how much is evened out. */
export function evenShade(shader: { fragmentShader: string }, k = 0.75) {
  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
    {
    vec3 blueShade = reflectedLight.indirectDiffuse;
    vec3 even = diffuseColor.rgb * dot(blueShade, vec3(0.3, 0.55, 0.15)) / max(dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)), 1e-3);
    outgoingLight += (even * vec3(1.0, 1.0, 1.04) - blueShade) * ${k.toFixed(2)};
    }
    #include <opaque_fragment>`);
}
