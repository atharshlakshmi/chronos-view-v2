import {
  BackSide,
  Box2,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix3,
  Mesh,
  PerspectiveCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Transition } from '../transitions/Transition';
import { wrapDeg } from '../core/geo';
import type { PanoLink, PanoMetadata, ViewState } from '../core/types';
import { NavArrows } from './navArrows';
import { panoFragmentShader, panoVertexShader } from './panoShader';
import {
  DEFAULT_PROXY,
  FOV_MAX,
  FOV_MIN,
  PITCH_LIMIT,
  clamp,
  correctedPanoRotation,
  horizontalFov,
  type Vec3,
} from './viewMath';

const DEG = Math.PI / 180;
/** Cap texture width: 8K equirects are plenty on screen and keep GPU memory sane. */
const MAX_TEXTURE_WIDTH = 8192;
/** Wider images are uploaded progressively (a 8192×4096 upload blocks ~230 ms in one go). */
const DIRECT_UPLOAD_MAX_WIDTH = 2048;
/** Bytes uploaded per frame in progressive mode (~4 MB keeps frames under budget). */
const UPLOAD_BYTES_PER_FRAME = 4 * 1024 * 1024;

type Slot = 'A' | 'B';
/** Orientation of a pano; yawOffsetDeg is the Stage 2 year-alignment correction. */
export type PanoPose = Pick<PanoMetadata, 'heading' | 'pose'> & { yawOffsetDeg?: number };

export interface TransitionOptions {
  transition: Transition;
  /** Position of the new pano relative to the current one (metres, viewer world frame). */
  offset: Vec3;
  /** Called every frame with the camera's travel fraction (0..1), e.g. to move the map marker. */
  onProgress?: (travel: number) => void;
}

/** A large texture being filled strip by strip while the current image stays on screen. */
interface UploadJob {
  panoId: string;
  bitmap: ImageBitmap;
  src: Texture;
  dst: DataTexture;
  nextRow: number;
  rowsPerFrame: number;
}

interface Animation {
  start: number;
  duration: number;
  opts: TransitionOptions;
  resolve: () => void;
}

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
  private stepHandler: ((backwards: boolean, repeat: boolean) => void) | null = null;
  private stepRelease: (() => void) | null = null;
  private readonly slotIds: Record<Slot, string | null> = { A: null, B: null };
  private readonly slotPoses: Record<Slot, PanoPose | null> = { A: null, B: null };
  private comparing = false;
  private compareMix = 0.5;
  private readonly blank: DataTexture;
  private anim: Animation | null = null;
  private upload: UploadJob | null = null;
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
    this.blank = blank;
    this.material = new ShaderMaterial({
      vertexShader: panoVertexShader,
      fragmentShader: panoFragmentShader,
      uniforms: {
        uPanoA: { value: blank },
        uPanoB: { value: blank },
        uRotA: { value: new Matrix3() },
        uRotB: { value: new Matrix3() },
        uMix: { value: 0 },
        uWarp: { value: 0 },
        uCam: { value: new Vector3() },
        uPosA: { value: new Vector3() },
        uPosB: { value: new Vector3() },
        uSplit: { value: -1 },
        uResolution: { value: new Vector2(1, 1) },
        uProxy: {
          value: new Vector3(
            DEFAULT_PROXY.cameraHeight,
            DEFAULT_PROXY.radius,
            DEFAULT_PROXY.capHeight,
          ),
        },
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

  get isTransitioning(): boolean {
    return this.anim !== null;
  }

  /** Show a pano immediately (first load). The viewer takes ownership of the bitmap. */
  showPano(panoId: string, bitmap: ImageBitmap, meta: PanoPose): void {
    this.clearCompare();
    this.finishTransition();
    this.setSlot('A', panoId, bitmap, meta);
    this.clearSlot('B');
    this.resetMotion();
    this.requestRender();
  }

  /**
   * Animate from the current pano to a new one. A transition already running is completed
   * instantly first. Resolves when the new pano is fully shown.
   */
  transitionTo(
    panoId: string,
    bitmap: ImageBitmap,
    meta: PanoPose,
    opts: TransitionOptions,
  ): Promise<void> {
    this.clearCompare();
    this.finishTransition();
    if (!this.slotIds.A) {
      this.showPano(panoId, bitmap, meta);
      return Promise.resolve();
    }
    this.setSlot('B', panoId, bitmap, meta);
    const u = this.material.uniforms;
    (u.uPosA!.value as Vector3).set(0, 0, 0);
    (u.uPosB!.value as Vector3).set(...opts.offset);
    (u.uCam!.value as Vector3).set(0, 0, 0);
    const dist = Math.hypot(...opts.offset);
    // The facade cylinder must contain both pano centres.
    (u.uProxy!.value as Vector3).setY(Math.max(DEFAULT_PROXY.radius, dist + 4));
    return new Promise((resolve) => {
      this.anim = {
        start: performance.now(),
        duration: opts.transition.durationMs(dist),
        opts,
        resolve,
      };
      this.requestRender();
    });
  }

  /**
   * Swap in a sharper image for a pano already on screen (or in transit); else discard it.
   * Large images are uploaded over several frames, then swapped in at once.
   */
  updateTexture(panoId: string, bitmap: ImageBitmap): void {
    if (!this.slotOf(panoId)) {
      bitmap.close();
      return;
    }
    this.cancelUpload();
    if (bitmap.width <= DIRECT_UPLOAD_MAX_WIDTH) {
      this.replaceSlotTexture(panoId, this.makeTexture(bitmap));
      return;
    }
    const dst = new DataTexture(null, bitmap.width, bitmap.height, RGBAFormat, UnsignedByteType);
    this.configureTexture(dst);
    dst.mipmapsAutoUpdate = false; // generate mipmaps once, after the last strip
    // Allocate GPU storage without uploading pixels (three skips textures at version 0).
    dst.source.dataReady = false;
    dst.needsUpdate = true;
    this.renderer.initTexture(dst);
    this.upload = {
      panoId,
      bitmap,
      src: new Texture(bitmap), // never uploaded itself: copyTextureToTexture reads its image
      dst,
      nextRow: 0,
      rowsPerFrame: Math.max(32, Math.floor(UPLOAD_BYTES_PER_FRAME / (bitmap.width * 4))),
    };
    this.requestRender();
  }

  private slotOf(panoId: string): Slot | null {
    return this.slotIds.B === panoId ? 'B' : this.slotIds.A === panoId ? 'A' : null;
  }

  private replaceSlotTexture(panoId: string, tex: Texture): void {
    const slot = this.slotOf(panoId);
    if (!slot) {
      this.disposeTexture(tex);
      return;
    }
    const u = this.material.uniforms[`uPano${slot}`]!;
    this.disposeTexture(u.value as Texture);
    u.value = tex;
    this.requestRender();
  }

  private cancelUpload(): void {
    const job = this.upload;
    if (!job) return;
    this.upload = null;
    job.dst.dispose();
    job.bitmap.close();
  }

  /** Upload the next strip; returns true while more frames are needed. */
  private stepUpload(): boolean {
    const job = this.upload;
    if (!job) return false;
    if (!this.slotOf(job.panoId)) {
      this.cancelUpload();
      return false;
    }
    if (this.anim) return true; // keep walking smooth; resume when it ends
    const { width, height } = job.bitmap;
    const y0 = job.nextRow;
    const y1 = Math.min(height, y0 + job.rowsPerFrame);
    if (y1 === height) job.dst.mipmapsAutoUpdate = true;
    this.renderer.copyTextureToTexture(
      job.src,
      job.dst,
      new Box2(new Vector2(0, y0), new Vector2(width, y1)),
      new Vector2(0, y0),
    );
    job.nextRow = y1;
    if (y1 < height) return true;
    this.upload = null;
    job.bitmap.close();
    this.replaceSlotTexture(job.panoId, job.dst);
    return false;
  }

  private makeTexture(bitmap: ImageBitmap): Texture {
    const tex = new Texture(bitmap);
    this.configureTexture(tex);
    tex.needsUpdate = true;
    return tex;
  }

  private configureTexture(tex: Texture): void {
    tex.flipY = false; // row 0 = top; matches v = 0.5 − lat/180 in the shader
    tex.colorSpace = SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
  }

  private disposeTexture(tex: Texture): void {
    if (tex === this.blank) return;
    tex.dispose();
    (tex.image as ImageBitmap | undefined)?.close?.();
  }

  private setSlot(slot: Slot, panoId: string, bitmap: ImageBitmap, meta: PanoPose): void {
    const u = this.material.uniforms;
    this.disposeTexture(u[`uPano${slot}`]!.value as Texture);
    u[`uPano${slot}`]!.value = this.makeTexture(bitmap);
    this.slotIds[slot] = panoId;
    this.slotPoses[slot] = { ...meta };
    this.applyRotation(slot);
  }

  private applyRotation(slot: Slot): void {
    const pose = this.slotPoses[slot];
    if (!pose) return;
    const m = correctedPanoRotation(pose.heading, pose.pose?.rotation, pose.yawOffsetDeg);
    (this.material.uniforms[`uRot${slot}`]!.value as Matrix3).set(...m);
    this.requestRender();
  }

  /** Change the yaw correction of a pano on screen (e.g. a manual nudge while comparing). */
  setYawOffset(panoId: string, deg: number): void {
    const slot = this.slotOf(panoId);
    const pose = slot ? this.slotPoses[slot] : null;
    if (!slot || !pose) return;
    pose.yawOffsetDeg = deg;
    this.applyRotation(slot);
  }

  // ---------- compare (Stage 2: two years at one spot) ----------

  get isComparing(): boolean {
    return this.comparing;
  }

  /** Show a second pano in slot B, blended (setCompareMix) or wiped (setWipe) against A. */
  setCompare(panoId: string, bitmap: ImageBitmap, meta: PanoPose): void {
    this.finishTransition();
    this.setSlot('B', panoId, bitmap, meta);
    this.resetMotion();
    this.comparing = true;
    this.material.uniforms.uMix!.value = this.compareMix;
    this.requestRender();
  }

  setCompareMix(mix: number): void {
    this.compareMix = clamp(mix, 0, 1);
    if (this.comparing) this.material.uniforms.uMix!.value = this.compareMix;
    this.requestRender();
  }

  /** Wipe split as a fraction of the viewer width (A left, B right), or null to blend. */
  setWipe(split: number | null): void {
    this.material.uniforms.uSplit!.value = split === null ? -1 : clamp(split, 0, 1);
    this.requestRender();
  }

  clearCompare(): void {
    if (!this.comparing) return;
    this.comparing = false;
    this.clearSlot('B');
    this.material.uniforms.uMix!.value = 0;
    this.material.uniforms.uSplit!.value = -1;
    this.requestRender();
  }

  private clearSlot(slot: Slot): void {
    const u = this.material.uniforms[`uPano${slot}`]!;
    this.disposeTexture(u.value as Texture);
    u.value = this.blank;
    this.slotIds[slot] = null;
    this.slotPoses[slot] = null;
  }

  private resetMotion(): void {
    const u = this.material.uniforms;
    u.uMix!.value = 0;
    u.uWarp!.value = 0;
    (u.uCam!.value as Vector3).set(0, 0, 0);
    (u.uPosA!.value as Vector3).set(0, 0, 0);
    (u.uPosB!.value as Vector3).set(0, 0, 0);
  }

  /** End the running transition: B becomes the current pano, with the camera at its centre. */
  private finishTransition(): void {
    const anim = this.anim;
    if (!anim) return;
    this.anim = null;
    anim.opts.onProgress?.(anim.opts.transition.frame(1).travel);
    const u = this.material.uniforms;
    this.disposeTexture(u.uPanoA!.value as Texture);
    u.uPanoA!.value = u.uPanoB!.value;
    (u.uRotA!.value as Matrix3).copy(u.uRotB!.value as Matrix3);
    u.uPanoB!.value = this.blank;
    this.slotIds.A = this.slotIds.B;
    this.slotIds.B = null;
    this.slotPoses.A = this.slotPoses.B;
    this.slotPoses.B = null;
    this.resetMotion();
    this.requestRender();
    anim.resolve();
  }

  /** Advance the running transition; returns true while it needs more frames. */
  private stepAnimation(now: number): boolean {
    const anim = this.anim;
    if (!anim) return false;
    const t = Math.min(1, (now - anim.start) / anim.duration);
    if (t >= 1) {
      this.finishTransition();
      return false;
    }
    const f = anim.opts.transition.frame(t);
    const u = this.material.uniforms;
    u.uMix!.value = f.mix;
    u.uWarp!.value = f.warp ? 1 : 0;
    const [x, y, z] = anim.opts.offset;
    (u.uCam!.value as Vector3).set(x * f.travel, y * f.travel, z * f.travel);
    anim.opts.onProgress?.(f.travel);
    return true;
  }

  setLinks(links: PanoLink[], onWalk: (link: PanoLink) => void): void {
    this.arrows.set(links, onWalk);
    this.requestRender();
  }

  /** The link most nearly ahead of (or behind) the current view, if any. */
  pickLink(backwards: boolean): PanoLink | null {
    return this.arrows.pick(this.view.yaw, backwards);
  }

  /** Walk keys (↑/W, ↓/S). `repeat` is true for auto-repeat while the key is held. */
  onStep(handler: (backwards: boolean, repeat: boolean) => void, release: () => void): void {
    this.stepHandler = handler;
    this.stepRelease = release;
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
    const animating = this.stepAnimation(performance.now());
    const uploading = this.stepUpload();
    if (animating || uploading) this.requestRender();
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
    this.renderer.getDrawingBufferSize(this.material.uniforms.uResolution!.value as Vector2);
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
    on('keyup', (e) => {
      if (PanoViewer.STEP_KEYS.has(e.key)) this.stepRelease?.();
    });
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
        case 's':
          this.stepHandler?.(e.key === 'ArrowDown' || e.key === 's', e.repeat);
          break;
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

  private static readonly STEP_KEYS = new Set(['ArrowUp', 'w', 'ArrowDown', 's']);

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.cancelUpload();
    for (const fn of this.cleanup) fn();
    this.renderer.dispose();
    this.material.dispose();
  }
}
