import {
  BackSide,
  Box2,
  ClampToEdgeWrapping,
  DataTexture,
  DoubleSide,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix3,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RedFormat,
  RepeatWrapping,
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
  WebGLRenderTarget,
} from 'three';
import type { DepthMap } from '../core/depthMap';
import type { Transition, WarpMode } from '../transitions/Transition';
import { wrapDeg } from '../core/geo';
import type { PanoLink, PanoMetadata, ViewState } from '../core/types';
import { NavArrows } from './navArrows';
import {
  compositeFragmentShader,
  compositeVertexShader,
  DEPTH_EDGE,
  depthMeshFragmentShader,
  depthMeshVertexShader,
} from './depthShader';
import { panoFragmentShader, panoVertexShader } from './panoShader';
import { SunMarker } from './sunMarker';
import {
  IDENTITY,
  applyGrade,
  imageStats,
  matchGrade,
  relaxWeight,
  weighted,
  type ColourStats,
  type Grade,
} from './colourMatch';
import { advanceWalk, type WalkState } from '../transitions/walkMotion';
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
/** Depth mesh resolution (vertices ≈ 0.7° apart; the depth maps are 0.35°/texel). */
const DEPTH_MESH_SEGMENTS: [number, number] = [512, 256];
/** Far plane for the depth pass: sky sits at 650 m. */
const DEPTH_FAR = 2000;

type Slot = 'A' | 'B';
/** Orientation of a pano; yawOffsetDeg is the Stage 2 year-alignment correction. */
export type PanoPose = Pick<PanoMetadata, 'heading' | 'pose'> & { yawOffsetDeg?: number };

export interface TransitionOptions {
  transition: Transition;
  /** Position of the new pano relative to the current one (metres, viewer world frame). */
  offset: Vec3;
  /** Called every frame with the camera's travel fraction (0..1), e.g. to move the map marker. */
  onProgress?: (travel: number) => void;
  /** Depth of the new pano if already known (needed up front for a depth-warped step). */
  depth?: DepthMap;
  /** Grade the new pano to match the light on screen, then ease to its own (walk steps). */
  matchColour?: boolean;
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
  /** Re-projection actually used (the transition's wish, downgraded if depth is missing). */
  mode: WarpMode;
  resolve: () => void;
  /** Walks move at a walking speed (walkMotion.ts) instead of on the timed curve. */
  walk: (WalkState & { dist: number; last: number }) | null;
}

/** A walk that arrived at speed hands it to the next step if that starts this soon. */
const CARRY_SPEED_MS = 300;

/** GPU resources for depth-warped steps, created on first use. */
interface DepthPass {
  scene: Scene;
  meshes: Record<Slot, Mesh<SphereGeometry, ShaderMaterial>>;
  targets: Record<Slot, WebGLRenderTarget>;
  composite: Mesh<PlaneGeometry, ShaderMaterial>;
  compositeScene: Scene;
  compositeCamera: OrthographicCamera;
}

/** three.js 360° viewer: equirect on an inverted sphere, drag to look, scroll to zoom. */
export class PanoViewer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(75, 1, 0.1, 1000);
  private readonly material: ShaderMaterial;
  private readonly arrows: NavArrows;
  private readonly sun: SunMarker;
  private readonly listeners = new Set<(v: ViewState) => void>();
  private view = { yaw: 0, pitch: 0, fov: 75 };
  private frame = 0;
  private stepHandler: ((backwards: boolean, repeat: boolean) => void) | null = null;
  private stepRelease: (() => void) | null = null;
  private readonly slotIds: Record<Slot, string | null> = { A: null, B: null };
  private readonly slotPoses: Record<Slot, PanoPose | null> = { A: null, B: null };
  private comparing = false;
  /** Position of the compare pano relative to the current one (metres), if known. */
  private compareOffset: Vec3 | null = null;
  private compareMix = 0.5;
  private readonly blank: DataTexture;
  private anim: Animation | null = null;
  private upload: UploadJob | null = null;
  private readonly slotDepth: Record<Slot, DataTexture | null> = { A: null, B: null };
  private depthPass: DepthPass | null = null;
  private debugDepth = false;
  private depthWarm = false;
  /** Depth textures uploaded ahead of use, keyed by pano (small LRU; see preloadDepth). */
  private readonly depthPreload = new Map<string, DataTexture>();
  /** Warp mode of the most recent step (for status display and debugging). */
  lastWarp: WarpMode = 'none';
  /** Walk key held right now (true = backwards), or null. */
  private heldWalk: boolean | null = null;
  /** Colour statistics of each slot's image (computed when first needed). */
  private readonly slotStats: Record<Slot, ColourStats | null> = { A: null, B: null };
  /** A slot's colour match and when it was made; it relaxes to the identity (colourMatch.ts). */
  private readonly slotGrade: Record<Slot, { grade: Grade; at: number } | null> = {
    A: null,
    B: null,
  };
  /** Off: steps show every capture in its own colours straight away. */
  matchColours = true;
  /** Speed at the end of the last walk step, for a seamless next step. */
  private carry: { v: number; at: number } | null = null;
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
        uDepthA: { value: blank },
        uHasDepthA: { value: 0 },
        uDepthB: { value: blank },
        uHasDepthB: { value: 0 },
        uReproject: { value: 0 },
        uDepthScale: { value: 1 },
        uDebugDepth: { value: 0 },
        uGainA: { value: new Vector3(1, 1, 1) },
        uOffA: { value: new Vector3() },
        uGainB: { value: new Vector3(1, 1, 1) },
        uOffB: { value: new Vector3() },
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
    this.sun = new SunMarker(container);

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
  showPano(panoId: string, bitmap: ImageBitmap, meta: PanoPose, depth?: DepthMap): void {
    this.clearCompare();
    this.finishTransition();
    this.setSlot('A', panoId, bitmap, meta);
    this.measureSlot('A', panoId, bitmap);
    if (depth) this.setDepth(panoId, depth);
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
      this.showPano(panoId, bitmap, meta, opts.depth);
      return Promise.resolve();
    }
    const now = performance.now();
    this.setSlot('B', panoId, bitmap, meta);
    if (opts.depth) this.setDepth(panoId, opts.depth);
    if (opts.matchColour && this.matchColours) this.matchSlotB(panoId, bitmap, now);
    else this.measureSlot('B', panoId, bitmap);
    const u = this.material.uniforms;
    (u.uPosA!.value as Vector3).set(0, 0, 0);
    (u.uPosB!.value as Vector3).set(...opts.offset);
    (u.uCam!.value as Vector3).set(0, 0, 0);
    const dist = Math.hypot(...opts.offset);
    // The facade cylinder must contain both pano centres.
    (u.uProxy!.value as Vector3).setY(Math.max(DEFAULT_PROXY.radius, dist + 4));
    // Decided once per step, so depth arriving mid-step doesn't switch methods.
    let mode = opts.transition.frame(0.5).warp;
    if (mode === 'depth' && !(this.slotDepth.A && this.slotDepth.B)) mode = 'proxy';
    this.lastWarp = mode;
    if (mode === 'depth') this.prepareDepthPass(opts.offset);
    const carried = this.carry && now - this.carry.at < CARRY_SPEED_MS ? this.carry.v : 0;
    this.carry = null;
    return new Promise((resolve) => {
      this.anim = {
        start: now,
        duration: opts.transition.durationMs(dist),
        opts,
        mode,
        resolve,
        walk: opts.transition.mixAt && dist > 0.3 ? { dist, s: 0, v: carried, last: now } : null,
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
    // Small images may be a different picture (a look): re-measure. Wide ones are the
    // full-resolution copy of the same photo, so its statistics still hold.
    if (bitmap.width <= DIRECT_UPLOAD_MAX_WIDTH) {
      const slot = this.slotOf(panoId)!;
      this.slotStats[slot] = null;
      this.measureSlot(slot, panoId, bitmap);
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

  /**
   * Grade the incoming pano so it starts out looking like what is on screen (pano A with
   * its own grade, which may still be relaxing from the previous step). The statistics
   * arrive a frame or two later; the match counts from the start of the step.
   */
  private matchSlotB(panoId: string, bitmap: ImageBitmap, start: number): void {
    const statsA = this.slotStats.A;
    void imageStats(bitmap).then((statsB) => {
      if (this.slotIds.B !== panoId || !statsB) return;
      this.slotStats.B = statsB;
      if (!statsA || this.slotStats.A !== statsA) return;
      const shown = applyGrade(statsA, this.gradeAt('A', performance.now()));
      this.slotGrade.B = { grade: matchGrade(statsB, shown), at: start };
      this.requestRender();
    });
  }

  /** Measure the pano now in a slot (for the next step's match). */
  private measureSlot(slot: Slot, panoId: string, bitmap: ImageBitmap): void {
    void imageStats(bitmap).then((stats) => {
      if (this.slotIds[slot] === panoId && stats) this.slotStats[slot] = stats;
    });
  }

  private gradeAt(slot: Slot, now: number): Grade {
    const g = this.slotGrade[slot];
    if (!g) return IDENTITY;
    const k = relaxWeight(now - g.at);
    if (k <= 0) {
      this.slotGrade[slot] = null;
      return IDENTITY;
    }
    return weighted(g.grade, k);
  }

  /** Push the current grades to the shaders; returns true while one is still relaxing. */
  private applyGrades(now: number): boolean {
    const u = this.material.uniforms;
    for (const slot of ['A', 'B'] as const) {
      const g = this.gradeAt(slot, now);
      (u[`uGain${slot}`]!.value as Vector3).set(...g.gain);
      (u[`uOff${slot}`]!.value as Vector3).set(...g.offset);
      const mesh = this.depthPass?.meshes[slot].material.uniforms;
      if (mesh) {
        (mesh.uGain!.value as Vector3).set(...g.gain);
        (mesh.uOff!.value as Vector3).set(...g.offset);
      }
    }
    return this.slotGrade.A !== null || this.slotGrade.B !== null;
  }

  private setSlot(slot: Slot, panoId: string, bitmap: ImageBitmap, meta: PanoPose): void {
    this.slotStats[slot] = null;
    this.slotGrade[slot] = null;
    const u = this.material.uniforms;
    this.disposeTexture(u[`uPano${slot}`]!.value as Texture);
    u[`uPano${slot}`]!.value = this.makeTexture(bitmap);
    this.slotIds[slot] = panoId;
    this.slotPoses[slot] = { ...meta };
    this.setSlotDepth(slot, null);
    this.applyRotation(slot);
  }

  // ---------- depth (Stage 4) ----------

  /** Attach a depth map to a pano on screen (ignored if it isn't). */
  setDepth(panoId: string, map: DepthMap | null): void {
    const slot = this.slotOf(panoId);
    if (!slot) return;
    const pre = this.depthPreload.get(panoId);
    this.depthPreload.delete(panoId);
    const tex = map
      ? pre && pre.image.data === map.data
        ? pre
        : this.makeDepthTexture(map)
      : null;
    if (pre && pre !== tex) pre.dispose();
    this.setSlotDepth(slot, tex);
  }

  /**
   * Upload a neighbour's depth to the GPU now (2 MB), so the step that needs it doesn't pay
   * for the upload in its first frame. Deferred while a step animates.
   */
  preloadDepth(panoId: string, map: DepthMap): void {
    if (this.slotOf(panoId) || this.depthPreload.has(panoId)) return;
    const run = (): void => {
      if (this.anim) return void setTimeout(run, 100);
      if (this.slotOf(panoId) || this.depthPreload.has(panoId)) return;
      const tex = this.makeDepthTexture(map);
      this.renderer.initTexture(tex);
      this.depthPreload.set(panoId, tex);
      while (this.depthPreload.size > 4) {
        const [oldest, t] = this.depthPreload.entries().next().value!;
        this.depthPreload.delete(oldest);
        t.dispose();
      }
    };
    run();
  }

  hasDepth(panoId: string): boolean {
    const slot = this.slotOf(panoId);
    return !!slot && !!this.slotDepth[slot];
  }

  /** Colour the current pano by depth (debug view). */
  setDebugDepth(on: boolean): void {
    this.debugDepth = on;
    this.material.uniforms.uDebugDepth!.value = on ? 1 : 0;
    this.requestRender();
  }

  private setSlotDepth(slot: Slot, tex: DataTexture | null): void {
    this.slotDepth[slot]?.dispose();
    this.slotDepth[slot] = tex;
    if (tex) this.warmDepthPass();
    const u = this.material.uniforms;
    u[`uDepth${slot}`]!.value = tex ?? this.blank;
    u[`uHasDepth${slot}`]!.value = tex ? 1 : 0;
    this.updateReprojection();
    this.requestRender();
  }

  /** Compare re-projects the other year whenever the current pano has depth. */
  private updateReprojection(): void {
    const on = this.comparing && !!this.compareOffset && !!this.slotDepth.A;
    const u = this.material.uniforms;
    u.uReproject!.value = on ? 1 : 0;
    if (on) (u.uPosB!.value as Vector3).set(...this.compareOffset!);
  }

  /** True while Compare shows the other year re-projected through depth. */
  get compareReprojected(): boolean {
    return (this.material.uniforms.uReproject!.value as number) > 0.5;
  }

  private makeDepthTexture(map: DepthMap): DataTexture {
    const tex = new DataTexture(map.data, map.width, map.height, RedFormat, FloatType);
    // Linear filtering of 32-bit floats needs OES_texture_float_linear (present on Macs).
    const linear = this.renderer.extensions.has('OES_texture_float_linear');
    tex.minFilter = tex.magFilter = linear ? LinearFilter : NearestFilter;
    tex.wrapS = RepeatWrapping; // u wraps around the pano
    tex.wrapT = ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.needsUpdate = true;
    return tex;
  }

  private ensureDepthPass(): DepthPass {
    if (this.depthPass) return this.depthPass;
    const geometry = new SphereGeometry(1, ...DEPTH_MESH_SEGMENTS);
    const makeMesh = (): Mesh<SphereGeometry, ShaderMaterial> => {
      const mesh = new Mesh(
        geometry,
        new ShaderMaterial({
          vertexShader: depthMeshVertexShader,
          fragmentShader: depthMeshFragmentShader,
          uniforms: {
            uPano: { value: this.blank },
            uDepth: { value: this.blank },
            uRot: { value: new Matrix3() },
            uPos: { value: new Vector3() },
            uTexel: { value: new Vector2(1 / 1024, 1 / 512) },
            uEdge: { value: new Vector2(...DEPTH_EDGE) },
            uGain: { value: new Vector3(1, 1, 1) },
            uOff: { value: new Vector3() },
          },
          side: DoubleSide,
        }),
      );
      // Vertices are displaced in the shader, so the geometry's 1 m bounding sphere is
      // meaningless (and lies behind the camera once it has moved a metre).
      mesh.frustumCulled = false;
      return mesh;
    };
    const makeTarget = (): WebGLRenderTarget =>
      new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: true });
    const composite = new Mesh(
      new PlaneGeometry(2, 2),
      new ShaderMaterial({
        vertexShader: compositeVertexShader,
        fragmentShader: compositeFragmentShader,
        uniforms: { uA: { value: null }, uB: { value: null }, uMix: { value: 0 } },
        depthTest: false,
        depthWrite: false,
      }),
    );
    const compositeScene = new Scene();
    compositeScene.add(composite);
    const meshes = { A: makeMesh(), B: makeMesh() };
    // No background: targets clear to alpha 0, which the composite reads as "not covered".
    const scene = new Scene();
    this.depthPass = {
      scene,
      meshes,
      targets: { A: makeTarget(), B: makeTarget() },
      composite,
      compositeScene,
      compositeCamera: new OrthographicCamera(-1, 1, 1, -1, 0, 1),
    };
    return this.depthPass;
  }

  /**
   * Compile the depth shaders ahead of the first depth-warped step (otherwise that step
   * stalls for ~350 ms). Uses parallel compilation where the browser supports it.
   */
  private warmDepthPass(): void {
    if (this.depthWarm) return;
    this.depthWarm = true;
    const pass = this.ensureDepthPass();
    pass.scene.add(pass.meshes.A);
    void this.renderer
      .compileAsync(pass.scene, this.camera)
      .then(() => this.renderer.compileAsync(pass.compositeScene, pass.compositeCamera))
      .catch(() => undefined)
      .finally(() => pass.scene.remove(pass.meshes.A));
  }

  /** Point both depth meshes at the current slots; B sits at `offset`. */
  private prepareDepthPass(offset: Vec3): void {
    const pass = this.ensureDepthPass();
    const u = this.material.uniforms;
    for (const slot of ['A', 'B'] as const) {
      const mu = pass.meshes[slot].material.uniforms;
      const depth = this.slotDepth[slot]!;
      mu.uPano!.value = u[`uPano${slot}`]!.value;
      mu.uDepth!.value = depth;
      (mu.uTexel!.value as Vector2).set(1 / depth.image.width, 1 / depth.image.height);
      (mu.uRot!.value as Matrix3).copy(u[`uRot${slot}`]!.value as Matrix3);
      (mu.uPos!.value as Vector3).set(...(slot === 'A' ? ([0, 0, 0] as Vec3) : offset));
    }
  }

  /** Render both depth meshes from the camera position into targets, then blend to screen. */
  private renderDepthPass(mix: number, cam: Vector3): void {
    const pass = this.ensureDepthPass();
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const u = this.material.uniforms;
    for (const slot of ['A', 'B'] as const) {
      const t = pass.targets[slot];
      if (t.width !== size.x || t.height !== size.y) t.setSize(size.x, size.y);
      // The full-resolution texture may have been swapped in since prepareDepthPass.
      pass.meshes[slot].material.uniforms.uPano!.value = u[`uPano${slot}`]!.value;
    }
    const { position, far } = this.camera;
    const saved = position.clone();
    position.copy(cam);
    this.camera.far = DEPTH_FAR;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    for (const slot of ['A', 'B'] as const) {
      pass.scene.add(pass.meshes[slot]);
      this.renderer.setRenderTarget(pass.targets[slot]);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear();
      this.renderer.render(pass.scene, this.camera);
      pass.scene.remove(pass.meshes[slot]);
    }
    this.renderer.setRenderTarget(null);
    position.copy(saved);
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const cu = pass.composite.material.uniforms;
    cu.uA!.value = pass.targets.A.texture;
    cu.uB!.value = pass.targets.B.texture;
    cu.uMix!.value = mix;
    this.renderer.render(pass.compositeScene, pass.compositeCamera);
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

  /**
   * Show a second pano in slot B, blended (setCompareMix) or wiped (setWipe) against A.
   * With `offset` (B's position relative to A) and depth for A, B is re-projected to A's
   * viewpoint (A's depth × `depthScale`); B's depth keeps surfaces B couldn't see from
   * smearing. Omit `offset` for a plain blend.
   */
  setCompare(
    panoId: string,
    bitmap: ImageBitmap,
    meta: PanoPose,
    opts: { offset?: Vec3; depth?: DepthMap; depthScale?: number } = {},
  ): void {
    this.finishTransition();
    this.setSlot('B', panoId, bitmap, meta);
    this.slotGrade.A = null; // years are compared in their true colours
    this.resetMotion();
    this.comparing = true;
    this.compareOffset = opts.offset ?? null;
    this.material.uniforms.uDepthScale!.value = opts.depthScale ?? 1;
    if (opts.depth) this.setDepth(panoId, opts.depth);
    this.updateReprojection();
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
    this.compareOffset = null;
    this.updateReprojection();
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
    this.slotStats[slot] = null;
    this.slotGrade[slot] = null;
    this.setSlotDepth(slot, null);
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
    if (anim.walk && this.heldWalk !== null) this.carry = { v: anim.walk.v, at: performance.now() };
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
    this.slotStats.A = this.slotStats.B;
    this.slotGrade.A = this.slotGrade.B;
    this.slotStats.B = null;
    this.slotGrade.B = null;
    const depthB = this.slotDepth.B;
    this.slotDepth.B = null; // moved to A, not disposed
    u.uDepthB!.value = this.blank;
    u.uHasDepthB!.value = 0;
    this.setSlotDepth('A', depthB);
    this.resetMotion();
    this.requestRender();
    anim.resolve();
  }

  /** Advance the running transition; returns true while it needs more frames. */
  private stepAnimation(now: number): boolean {
    const anim = this.anim;
    if (!anim) return false;
    let f;
    if (anim.walk) {
      const w = anim.walk;
      const dt = Math.min(0.05, Math.max(0, (now - w.last) / 1000));
      w.last = now;
      Object.assign(w, advanceWalk(w, w.dist, dt, this.heldWalk !== null));
      if (w.s >= w.dist - 1e-3) {
        this.finishTransition();
        return false;
      }
      const travel = w.s / w.dist;
      f = { travel, mix: anim.opts.transition.mixAt!(travel), warp: anim.mode };
    } else {
      const t = Math.min(1, (now - anim.start) / anim.duration);
      if (t >= 1) {
        this.finishTransition();
        return false;
      }
      f = anim.opts.transition.frame(t);
    }
    const u = this.material.uniforms;
    u.uMix!.value = f.mix;
    u.uWarp!.value = anim.mode === 'none' ? 0 : 1; // depth frames don't use the sphere
    const [x, y, z] = anim.opts.offset;
    (u.uCam!.value as Vector3).set(x * f.travel, y * f.travel, z * f.travel);
    anim.opts.onProgress?.(f.travel);
    return true;
  }

  /** Mark the sun's direction (viewer frame), or null to hide the marker. */
  setSunMarker(dir: Vec3 | null): void {
    this.sun.set(dir);
    this.requestRender();
  }

  setLinks(links: PanoLink[], onWalk: (link: PanoLink) => void): void {
    this.arrows.set(links, onWalk);
    this.requestRender();
  }

  /** The link most nearly ahead of (or behind) the current view, if any. */
  /** The walk key held right now: false = forwards, true = backwards, null = none. */
  get walkKeyHeld(): boolean | null {
    return this.heldWalk;
  }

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
    const now = performance.now();
    const animating = this.stepAnimation(now);
    const uploading = this.stepUpload();
    const relaxing = this.applyGrades(now);
    if (animating || uploading || relaxing) this.requestRender();
    this.camera.fov = this.view.fov;
    this.camera.rotation.set(this.view.pitch * DEG, -this.view.yaw * DEG, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const u = this.material.uniforms;
    if (this.anim?.mode === 'depth' && !this.debugDepth) {
      this.renderDepthPass(u.uMix!.value as number, u.uCam!.value as Vector3);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    const { clientWidth: w, clientHeight: h } = this.container;
    this.arrows.update(this.camera, w, h, this.view.pitch);
    this.sun.update(this.camera, w, h);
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
      if (PanoViewer.STEP_KEYS.has(e.key)) {
        this.heldWalk = null;
        this.stepRelease?.();
      }
    });
    on('blur', () => (this.heldWalk = null));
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
          this.heldWalk = e.key === 'ArrowDown' || e.key === 's';
          this.stepHandler?.(this.heldWalk, e.repeat);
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
    for (const slot of ['A', 'B'] as const) this.slotDepth[slot]?.dispose();
    for (const t of this.depthPreload.values()) t.dispose();
    if (this.depthPass) {
      const p = this.depthPass;
      p.meshes.A.geometry.dispose();
      for (const slot of ['A', 'B'] as const) {
        p.meshes[slot].material.dispose();
        p.targets[slot].dispose();
      }
      p.composite.geometry.dispose();
      p.composite.material.dispose();
    }
    this.renderer.dispose();
    this.material.dispose();
  }
}
