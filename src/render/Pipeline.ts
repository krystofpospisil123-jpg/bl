// Rendering pipeline with quality presets:
//  low    – no shadows, no post-processing, smaller picture, shorter view
//  medium – shadows, bloom, SMAA
//  high   – larger shadow map, ambient occlusion (GTAO), bloom, SMAA
// The resolution follows the frame rate; when that is not enough, the preset steps down by itself.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { realism, DepthGTAOPass, GradeShader } from './realism.ts';
import type { Environment } from './Environment.ts';
import { settings, saveSettings, type Quality } from '../config.ts';

export const QUALITY_LABEL: Record<Quality, string> = { low: 'nízká', medium: 'střední', high: 'vysoká' };
const SCALES = [1, 0.85, 0.72, 0.6, 0.5];
const ORDER: Quality[] = ['low', 'medium', 'high'];

export class Pipeline {
  quality: Quality;
  private composer?: EffectComposer;
  private gtao?: GTAOPass;
  private bloom?: UnrealBloomPass;
  /** Share of the full resolution drawn now (one of SCALES). */
  scale = 1;
  private samples: number[] = [];
  private span = 0;
  private settle = 0;
  private good = 0;
  private patience = 0;
  private retry = 6;
  private ceiling = 0;
  private before = 0;
  private watching = false; // enabled by the game once the world has loaded
  onQualityChange?: (q: Quality, auto: boolean) => void;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, private env: Environment) {
    this.quality = settings.quality;
    this.apply();
  }

  cycle() {
    this.set(ORDER[(ORDER.indexOf(this.quality) + 1) % ORDER.length], false);
  }

  set(q: Quality, auto: boolean) {
    this.quality = q;
    settings.quality = q;
    // An automatic step-down lasts for this visit only: one slow start must not lower it for good.
    if (!auto) {
      settings.picked = true;
      saveSettings();
    }
    this.apply();
    this.onQualityChange?.(q, auto);
  }

  private apply() {
    const r = this.renderer;
    const q = this.quality;
    this.scale = 1;
    r.setPixelRatio(this.ratio());
    r.toneMapping = realism ? THREE.AgXToneMapping : THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = realism ? 1.08 : 0.85;
    const shadows = q !== 'low';
    const shadowsChanged = r.shadowMap.enabled !== shadows || this.env.sun.castShadow !== shadows;
    r.shadowMap.enabled = shadows;
    this.env.sun.castShadow = shadows;
    this.env.setShadowQuality(q === 'high' ? 4096 : 2048, q === 'high' ? 200 : 150);
    // Only switching shadows on/off changes shaders; avoid recompiling everything otherwise.
    if (shadowsChanged) {
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (m) (Array.isArray(m) ? m : [m]).forEach((mm) => (mm.needsUpdate = true));
      });
    }

    this.composer?.dispose();
    this.composer = undefined;
    this.gtao = undefined;
    if (q === 'low') return;

    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const target = realism ? new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType) }) : undefined;
    const composer = new EffectComposer(r, target);
    composer.addPass(new RenderPass(this.scene, this.camera));
    if (q === 'high') {
      this.gtao = realism ? new DepthGTAOPass(this.scene, this.camera, size.x, size.y, { depthTexture: target!.depthTexture! }) : new GTAOPass(this.scene, this.camera, size.x, size.y);
      this.gtao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.0, samples: 12 });
      this.gtao.blendIntensity = 0.85;
      composer.addPass(this.gtao);
    }
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.15, 0.45, 1.0);
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());
    if (realism) composer.addPass(new ShaderPass(GradeShader));
    composer.addPass(new SMAAPass());
    this.composer = composer;
    this.resize();
  }

  private ratio() {
    const c = this.renderer.domElement, dpr = window.devicePixelRatio || 1;
    // The low preset never draws more than about 1600 x 900 points.
    const full = this.quality === 'low' ? Math.min(1, Math.sqrt(1.45e6 / Math.max(1, c.clientWidth * c.clientHeight))) : Math.min(dpr, this.quality === 'high' ? 1.5 : 1.25);
    return full * this.scale;
  }

  /** Lights glow more at night. */
  setNight(n: number) {
    if (this.bloom) this.bloom.strength = 0.15 + 0.55 * n;
  }

  resize() {
    const r = this.renderer;
    r.setPixelRatio(this.ratio());
    const w = r.domElement.clientWidth, h = r.domElement.clientHeight;
    r.setSize(w, h, false);
    this.composer?.setPixelRatio(r.getPixelRatio());
    this.composer?.setSize(w, h);
  }

  /** `realDt`: the true frame time (the game's own time slows down in slow motion). */
  render(dt: number, realDt = dt) {
    // Count all passes of a frame in renderer.info (shown in the HUD).
    this.renderer.info.autoReset = false;
    this.renderer.info.reset();
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    this.watchFps(realDt);
  }

  /**
   * Keeps the game fluent: when frames take too long the picture is drawn in a lower resolution
   * (sharp again when there is time to spare), and if that is not enough, the quality steps down.
   */
  private watchFps(dt: number) {
    if (!this.watching || dt <= 0) return;
    this.samples.push(dt);
    this.span += dt;
    if (this.span < 1.2 || this.samples.length < 5) return;
    // The median: a single hitch while the town loads says nothing about the graphics card.
    const fps = 1 / this.samples.sort((a, b) => a - b)[this.samples.length >> 1];
    this.samples = [];
    this.span = 0;
    if (this.settle > 0) {
      this.settle--; // the first moments after a change are not typical
      return;
    }
    const at = SCALES.indexOf(this.scale), low = this.quality === 'low';
    if (this.before && fps < this.before * 1.05 && fps < 48) {
      // Fewer pixels did not help, so the processor is what is slow: keep the sharper picture for a while.
      this.before = 0;
      this.patience = 40;
      this.good = 0;
      if (!low) this.stepDown();
      else this.setScale(SCALES[Math.max(0, at - 1)]);
      return;
    }
    this.before = 0;
    if (this.patience > 0) this.patience--;
    if (fps < 48) {
      this.good = 0;
      const last = low ? SCALES.length - 1 : 2;
      if (at < last && this.patience <= 0) {
        // Very slow: go two steps at once.
        this.setScale(SCALES[Math.min(last, at + (fps < 18 ? 3 : fps < 32 ? 2 : 1))]);
        this.before = fps;
        this.ceiling = at + 1;
        this.retry = Math.min(60, this.retry * 2);
      } else if (at >= last && !low && fps < 40) this.stepDown();
    } else if (fps > 57 && at > 0 && ++this.good > (at > this.ceiling ? 4 : this.retry)) {
      this.good = 0;
      this.setScale(SCALES[at - 1]);
    }
  }

  private stepDown() {
    this.set(ORDER[ORDER.indexOf(this.quality) - 1], true);
    this.patience = this.ceiling = 0;
    this.settle = 2;
  }

  private setScale(scale: number) {
    this.scale = scale;
    this.settle = 1;
    this.renderer.setPixelRatio(this.ratio());
    this.resize();
  }

  /** Starts or stops watching the frame rate (it waits until the town has loaded). */
  resetAuto(enabled: boolean) {
    this.watching = enabled;
    this.samples = [];
    this.span = this.before = this.good = this.patience = 0;
    this.settle = 1;
  }
}
