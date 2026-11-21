import {
  BackSide,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix3,
  Mesh,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  WebGLRenderer,
} from 'three';
import { wrapDeg } from '../core/geo';
import type { PanoLink, PanoMetadata, ViewState } from '../core/types';
import { NavArrows } from './navArrows';
import { panoFragmentShader, panoVertexShader } from './panoShader';
import { FOV_MAX, FOV_MIN, PITCH_LIMIT, clamp, horizontalFov, panoRotation } from './viewMath';

const DEG = Math.PI / 180;
/** Cap texture width: 8K equirects are plenty on screen and keep GPU memory sane. */
const MAX_TEXTURE_WIDTH = 8192;

type Slot = 'A' | 'B';

/** three.js 360° viewer: equirect on an inverted sphere, drag to look, scroll to zoom. */
export class PanoViewer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(75, 1, 0.1, 1000);
  private readonly material: ShaderMaterial;
  private readonly arrows: NavArrows;
  private readonly listeners = new Set<(v: ViewState) => void>();
  private view = { yaw: 0, pitch: 0, fov: 75 };
  private frame = 0;
  private walk: ((link: PanoLink) => void) | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(private readonly container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'pano-canvas';
    container.appendChild(this.canvas);
    container.tabIndex = 0;

    const blank = new DataTexture(new Uint8Array([24, 26, 31, 255]), 1, 1);
    blank.needsUpdate = true;
    this.material = new ShaderMaterial({
      vertexShader: panoVertexShader,
      fragmentShader: panoFragmentShader,
      uniforms: {
        uPanoA: { value: blank },
        uPanoB: { value: blank },
        uRotA: { value: new Matrix3() },
        uRotB: { value: new Matrix3() },
        uMix: { value: 0 },
      },
      side: BackSide,
      depthWrite: false,
    });
    this.scene.add(new Mesh(new SphereGeometry(50, 96, 48), this.material));
    this.camera.rotation.order = 'YXZ';
    this.arrows = new NavArrows(container);

    this.bindControls();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.cleanup.push(() => ro.disconnect());
    this.resize();
  }

  get maxTextureWidth(): number {
    return Math.min(this.renderer.capabilities.maxTextureSize, MAX_TEXTURE_WIDTH);
  }

  /**
   * Show an equirect, oriented by the pano's SfM rotation (levelled) or, failing that, its
   * heading. The viewer takes ownership of the bitmap (closes it when replaced).
   */
  setPano(
    bitmap: ImageBitmap,
    meta: Pick<PanoMetadata, 'heading' | 'pose'>,
    slot: Slot = 'A',
  ): void {
    const tex = new Texture(bitmap);
    tex.flipY = false; // row 0 = top; matches v = 0.5 − pitch/180 in the shader
    tex.colorSpace = SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;
    const u = this.material.uniforms;
    const old = u[`uPano${slot}`]!.value as Texture;
    u[`uPano${slot}`]!.value = tex;
    (u[`uRot${slot}`]!.value as Matrix3).set(...panoRotation(meta.heading, meta.pose?.rotation));
    if (old instanceof Texture && !(old instanceof DataTexture)) {
      old.dispose();
      (old.image as ImageBitmap | undefined)?.close?.();
    }
    this.requestRender();
  }

  setMix(mix: number): void {
    this.material.uniforms.uMix!.value = clamp(mix, 0, 1);
    this.requestRender();
  }

  setLinks(links: PanoLink[], onWalk: (link: PanoLink) => void): void {
    this.walk = onWalk;
    this.arrows.set(links, onWalk);
    this.requestRender();
  }

  getView(): ViewState {
    return { ...this.view, hfov: horizontalFov(this.view.fov, this.camera.aspect) };
  }

  setView(v: Partial<Pick<ViewState, 'yaw' | 'pitch' | 'fov'>>): void {
    this.view = {
      yaw: wrapDeg(v.yaw ?? this.view.yaw),
      pitch: clamp(v.pitch ?? this.view.pitch, -PITCH_LIMIT, PITCH_LIMIT),
      fov: clamp(v.fov ?? this.view.fov, FOV_MIN, FOV_MAX),
    };
    const view = this.getView();
    for (const l of this.listeners) l(view);
    this.requestRender();
  }

  onViewChange(cb: (v: ViewState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  requestRender(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    this.camera.fov = this.view.fov;
    this.camera.rotation.set(this.view.pitch * DEG, -this.view.yaw * DEG, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.renderer.render(this.scene, this.camera);
    const { clientWidth: w, clientHeight: h } = this.container;
    this.arrows.update(this.camera, w, h, this.view.pitch);
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.setView({});
  }

  private bindControls(): void {
    const c = this.container;
    let drag: { x: number; y: number; id: number } | null = null;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ): void => {
      c.addEventListener(type, fn, opts);
      this.cleanup.push(() => c.removeEventListener(type, fn, opts));
    };

    on('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      c.setPointerCapture(e.pointerId);
      c.classList.add('dragging');
      c.focus({ preventScroll: true });
    });
    on('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      // Grab-and-drag: the scene follows the cursor.
      const degPerPx = this.view.fov / Math.max(1, c.clientHeight);
      this.setView({
        yaw: this.view.yaw - (e.clientX - drag.x) * degPerPx,
        pitch: this.view.pitch + (e.clientY - drag.y) * degPerPx,
      });
      drag.x = e.clientX;
      drag.y = e.clientY;
    });
    const end = (e: PointerEvent): void => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      c.classList.remove('dragging');
    };
    on('pointerup', end);
    on('pointercancel', end);
    on(
      'wheel',
      (e) => {
        e.preventDefault();
        this.setView({ fov: this.view.fov * Math.exp(e.deltaY * 0.0015) });
      },
      { passive: false },
    );
    on('keydown', (e) => {
      const step = e.shiftKey ? 15 : 5;
      switch (e.key) {
        case 'ArrowLeft':
        case 'a':
          this.setView({ yaw: this.view.yaw - step });
          break;
        case 'ArrowRight':
        case 'd':
          this.setView({ yaw: this.view.yaw + step });
          break;
        case 'ArrowUp':
        case 'w':
        case 'ArrowDown':
        case 's': {
          const link = this.arrows.pick(this.view.yaw, e.key === 'ArrowDown' || e.key === 's');
          if (link) this.walk?.(link);
          break;
        }
        case '+':
        case '=':
          this.setView({ fov: this.view.fov / 1.15 });
          break;
        case '-':
          this.setView({ fov: this.view.fov * 1.15 });
          break;
        default:
          return;
      }
      e.preventDefault();
    });
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    for (const fn of this.cleanup) fn();
    this.renderer.dispose();
    this.material.dispose();
  }
}
