// Speed-ups for every material, made in three's shared shader code (import before materials are compiled).
import * as THREE from 'three';
import { settings } from '../config.ts';

const C = THREE.ShaderChunk as Record<string, string>;
// Street lamps, the headlight and muzzle flashes cost nothing where their light does not reach
// (by day everywhere): the lighting maths only runs for lights that arrive at the pixel.
C.lights_fragment_begin = C.lights_fragment_begin.replace(/RE_Direct\( directLight,/g, 'if ( directLight.visible ) RE_Direct( directLight,');

/** Colour grade for sRGB values, shared by the post-processing pass and the low preset. */
export const GRADE = /* glsl */ `
  vec3 grade(vec3 c) {
    c = pow(max(c, 0.0), vec3(1.22));
    c = mix(c, c * c * (3.0 - 2.0 * c), 0.5);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Lively colours: pale ones gain most, strong ones stay as they are.
    float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    c = max(mix(vec3(l), c, 1.30 + 0.34 * (1.0 - smoothstep(0.1, 0.7, s))), 0.0);
    return c * mix(vec3(1.0), vec3(1.025, 1.0, 0.965), smoothstep(0.15, 0.8, l));
  }`;

/** The low preset has no post-processing: its materials grade their own colour (they are the ones that tone-map). */
export function gradeInMaterials() {
  C.tonemapping_pars_fragment += `\n#if defined( TONE_MAPPING )\n${GRADE}\n#endif\n`;
  C.colorspace_fragment += '\n#if defined( TONE_MAPPING )\n gl_FragColor.rgb = grade( gl_FragColor.rgb );\n#endif\n';
}

/** What draws the game: the graphics card's name, and whether the browser only emulates one on the processor. */
export function graphicsInfo(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  const name = (raw.startsWith('ANGLE (') ? raw.slice(7).split(',')[1] : raw).replace(/\((r|tm|0x[0-9a-f]+)\)/gi, '').replace(/ (Direct3D|OpenGL).*/, '').replace(/\s+/g, ' ').trim();
  return {
    name,
    software: /swiftshader|llvmpipe|software|basic render/i.test(raw),
    /** Graphics built into the processor. */
    weak: /intel|uhd|iris|vega \d|radeon\(tm\) graphics|radeon graphics|mali|adreno/i.test(raw) && !/arc/i.test(raw),
  };
}

/** Low preset right now? (Read when the world is set up; the chunks follow later changes themselves.) */
export const isLow = () => settings.quality === 'low';
