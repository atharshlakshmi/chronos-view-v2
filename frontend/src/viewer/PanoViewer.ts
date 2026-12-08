import {
  BackSide,
  Box2,
  ClampToEdgeWrapping,
  DataTexture,
  DoubleSide,
  FloatType,
  GLSL3,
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
  NoColorSpace,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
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
import { CARRY_FADE_MS } from './carryShader';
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
import {
  advanceWalk,
  WALK_SPEEDS,
  type WalkMotionParams,
  type WalkSpeed,
  type WalkState,
} from '../transitions/walkMotion';
import { followTurn, walkPath, yawOfDir, type WalkPath } from '../transitions/walkPath';
import { hasGrade, NO_EFFECTS, type LookEffects } from '../looks/effects';
import { agreeingDepthScales, type DepthScales } from './depthAgree';
import { WeatherParticles } from './particles';
import { blurFor, postFragmentShader, postVertexShader } from './postShader';
import {
  DEFAULT_PROXY,
  FOV_MAX,
  FOV_MIN,
  PITCH_LIMIT,
  clamp,
  correctedPanoRotation,
  horizontalFov,
  type Mat3,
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
/** A new look grows in over this long (up-facing surfaces first); hiding one fades it. */
const REVEAL_MS = 2400;
const LOOK_FADE_MS = 450;
/**
 * The view follows the path's turns with this time constant (s), like a head turning, so a
 * bend's change at each pano (the path is smooth in direction, not in curvature) isn't a jerk.
 */
const TURN_EASE_S = 0.3;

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
  /** A stored look to show over the new pano (the viewer takes ownership). */
  look?: ImageBitmap;
}

/** A look shown over a pano's photo: its texture and how visible it is. */
interface LookLayer {
  tex: Texture;
  /** Visibility fade (0..1) from `from` to `to`, starting at `at`. */
  fade: { from: number; to: number; at: number };
  /** Start of the reveal (up-facing surfaces first), or null when fully grown. */
  revealAt: number | null;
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
  /** Walks move at a walking speed (walkMotion.ts) along a curve (walkPath.ts). */
  walk: (WalkState & { dist: number; last: number; path: WalkPath }) | null;
  /** B's depth mesh shows A's look where A saw the surface (carryShader.ts). */
  carryFromA: boolean;
}

/** A pano's look carried over to the pano after it (carryShader.ts), and its weight. */
interface LookCarry {
  tex: Texture;
  depth: DataTexture;
  rot: Matrix3;
  /** The carried pano's centre relative to the current pano (metres, viewer world). */
  pos: Vector3;
  k0: number;
  k: number;
  at: number;
}

type Uniforms = Record<string, { value: unknown }>;

function carryUniforms(blank: Texture): Uniforms {
  return {
    uCarryLook: { value: blank },
    uCarryDepth: { value: blank },
    uCarryRig: { value: blank },
    uCarryHasRig: { value: 0 },
    uCarryRot: { value: new Matrix3() },
    uCarryPos: { value: new Vector3() },
    uCarryScale: { value: 1 },
    uCarryK: { value: 0 },
  };
}

function setCarry(
  u: Uniforms,
  c: { tex: Texture; depth: DataTexture; rot: Matrix3; pos: Vector3; scale?: number } | null,
  blank: Texture,
): void {
  const rig = c?.depth.userData.rig as Texture | undefined;
  u.uCarryLook!.value = c?.tex ?? blank;
  u.uCarryDepth!.value = c?.depth ?? blank;
  u.uCarryRig!.value = rig ?? blank;
  u.uCarryHasRig!.value = rig ? 1 : 0;
  if (c) {
    (u.uCarryRot!.value as Matrix3).copy(c.rot);
    (u.uCarryPos!.value as Vector3).copy(c.pos);
  }
  u.uCarryScale!.value = c?.scale ?? 1;
  u.uCarryK!.value = 0;
}

/** A walk that arrived at speed hands it to the next step if that starts this soon. */
const CARRY_SPEED_MS = 300;

/** GPU resources for depth-warped steps, created on first use. */
interface DepthPass {
  scene: Scene;
  meshes: Record<Slot, Mesh<SphereGeometry, ShaderMaterial>>;
  /** Two attachments each: colour + weight, and (distance from camera, angle weight). */
  targets: Record<Slot, WebGLRenderTarget>;
  composite: Mesh<PlaneGeometry, ShaderMaterial>;
  compositeScene: Scene;
  compositeCamera: OrthographicCamera;
}

/** Full-screen pass for motion blur, created on first use. */
interface PostPass {
  target: WebGLRenderTarget;
  quad: Mesh<PlaneGeometry, ShaderMaterial>;
  scene: Scene;
  camera: OrthographicCamera;
}

/** three.js 360° viewer: equirect on an inverted sphere, drag to look, scroll to zoom. */
export class PanoViewer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV_MAX, 1, 0.1, 1000);
  private readonly material: ShaderMaterial;
  private readonly arrows: NavArrows;
  private readonly sun: SunMarker;
  private readonly listeners = new Set<(v: ViewState) => void>();
  // Starts fully zoomed out (owner 12-07: the 75° default magnified the 2048 px photos into blur).
  private view = { yaw: 0, pitch: 0, fov: FOV_MAX };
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
  /** Photos uploaded ahead of a likely step (Stage 4b D), keyed by pano; at most two. */
  private readonly photoWarm = new Map<string, Texture>();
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
  /** Off: a walking step swaps one pano's look for the next (no carry; for A/B checks). */
  carryLooks = true;
  /** The previous pano's look still settling into the current one after a step. */
  private lookCarry: LookCarry | null = null;
  /** The street under the rider per slot (nadir patch, depth/nadirPatches.ts). */
  private readonly slotClean: Record<Slot, Texture | null> = { A: null, B: null };
  private hideRig = true;
  /** Speed and direction at the end of the last walk step, for a seamless next step. */
  private carry: { v: number; at: number; dir: Vec3 } | null = null;
  private readonly cleanup: (() => void)[] = [];

  // ---- walking feel (11-29) ----
  /** Cruising speed preset; Shift held while walking glides. */
  walkSpeed: WalkSpeed = 'walk';
  /** The view turns as the street bends (when looking roughly along it). */
  turnWithStreet = true;
  /** Blur along the motion while walking. */
  motionBlur = true;
  private boost = false;
  /** A demo's own walking speed while it holds the walk (holdWalk). */
  private holdSpeed: WalkMotionParams | null = null;
  /** Walking direction of the last frame (for turning with the path). */
  private moveDir: Vec3 = [0, 0, -1];
  private pathYaw: number | null = null;
  /** Path turn (degrees) the view hasn't followed yet (TURN_EASE_S), and when it last did. */
  private turnLag = 0;
  private turnAt = 0;
  private speedNow = 0;
  /** Debug switches for the 11-29 depth blending (compare against the old blend). */
  depthTuning = { softZ: true, agree: true };
  /** Depth scales chosen for the running step (debugging and status). */
  lastDepthScales: DepthScales | null = null;
  /** World position of pano A (sums the walk offsets; keeps puddles in place). */
  private readonly origin = new Vector3();
  private post: PostPass | null = null;
  private readonly particles = new WeatherParticles();

  // ---- looks over the photo (11-29) ----
  private readonly slotLook: Record<Slot, LookLayer | null> = { A: null, B: null };
  /** Photo statistics, kept for when a look is hidden again. */
  private readonly slotPhotoStats: Record<Slot, ColourStats | null> = { A: null, B: null };
  private lookAmount = 1;
  private effects: LookEffects = NO_EFFECTS;
  effectsOn = true;
  /** Uniforms shared by the sphere and depth-mesh shaders (lookShader.ts). */
  private readonly shared = {
    uDetail: { value: 0.55 },
    uFx: { value: new Vector4() },
    uFogTint: { value: new Vector3(1, 1, 1) },
    uNadir: { value: 1 },
    uOrigin: { value: new Vector3() },
    uGlow: { value: 0 },
    uAtmo: { value: new Vector4(0, 0, 1, 1) },
    uAtmoTint: { value: new Vector3(1, 1, 1) },
    uAtmoSky: { value: new Vector4(0.5, 0.5, 0.5, 0) },
  };

  constructor(private readonly container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: false });
    this.renderer.setPixelRatio(this.ratio);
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
        uLookA: { value: blank },
        uLookB: { value: blank },
        uHasLookA: { value: 0 },
        uHasLookB: { value: 0 },
        uLookKA: { value: 0 },
        uLookKB: { value: 0 },
        uRevealA: { value: 1 },
        uCleanA: { value: blank },
        uCleanB: { value: blank },
        uHasCleanA: { value: 0 },
        uHasCleanB: { value: 0 },
        ...carryUniforms(blank),
        ...this.shared,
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

  /**
   * Show a pano immediately (first load), with a stored look over it if given. The viewer
   * takes ownership of the bitmaps.
   */
  showPano(
    panoId: string,
    bitmap: ImageBitmap,
    meta: PanoPose,
    depth?: DepthMap,
    look?: ImageBitmap,
  ): void {
    this.clearCompare();
    this.finishTransition();
    this.clearLookCarry();
    this.setSlot('A', panoId, bitmap, meta);
    this.measureSlot('A', panoId, bitmap, look);
    if (look) this.putLook('A', look, performance.now(), false, false);
    if (depth) this.setDepth(panoId, depth);
    this.clearSlot('B');
    this.resetMotion();
    this.origin.set(0, 0, 0);
    this.shared.uOrigin.value.set(0, 0, 0);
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
      this.showPano(panoId, bitmap, meta, opts.depth, opts.look);
      return Promise.resolve();
    }
    const now = performance.now();
    this.setSlot('B', panoId, bitmap, meta);
    if (opts.look) this.putLook('B', opts.look, now, false, false);
    if (opts.depth) this.setDepth(panoId, opts.depth);
    if (opts.matchColour && this.matchColours) this.matchSlotB(panoId, bitmap, now, opts.look);
    else this.measureSlot('B', panoId, bitmap, opts.look);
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
    const carry = this.carry && now - this.carry.at < CARRY_SPEED_MS ? this.carry : null;
    this.carry = null;
    const walking = !!opts.transition.mixAt && dist > 0.3;
    if (!walking) this.clearLookCarry();
    const carryFromA = mode === 'depth' && this.setupStepCarry(walking);
    // A continued walk curves out of the previous step's direction (no corner at the pano).
    const path = walking ? walkPath(opts.offset, carry?.dir ?? null) : null;
    return new Promise((resolve) => {
      this.anim = {
        start: now,
        duration: opts.transition.durationMs(dist),
        opts,
        mode,
        resolve,
        walk: path ? { dist: path.length, s: 0, v: carry?.v ?? 0, last: now, path } : null,
        carryFromA,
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
    // Small images may be another copy of the photo (re-measure it); wide ones are the
    // full-resolution copy of the same photo, so its statistics still hold.
    if (bitmap.width <= DIRECT_UPLOAD_MAX_WIDTH) {
      const slot = this.slotOf(panoId)!;
      this.measurePhoto(slot, panoId, bitmap);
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
    // u wraps around the pano: the blurred levels the look effects read (fog colour, glow,
    // detail) then join across the seam instead of jumping there.
    tex.wrapS = RepeatWrapping;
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
  private matchSlotB(panoId: string, bitmap: ImageBitmap, start: number, look?: ImageBitmap): void {
    const statsA = this.slotStats.A;
    void Promise.all([imageStats(bitmap), look ? imageStats(look) : null]).then(([photo, lk]) => {
      if (this.slotIds.B !== panoId || !photo) return;
      this.slotPhotoStats.B = photo;
      const statsB = lk ?? photo;
      this.slotStats.B = statsB;
      if (!statsA || this.slotStats.A !== statsA) return;
      const shown = applyGrade(statsA, this.gradeAt('A', performance.now()));
      this.slotGrade.B = { grade: matchGrade(statsB, shown), at: start };
      this.requestRender();
    });
  }

  /** Measure the pano now in a slot, and its look if any (for the next step's match). */
  private measureSlot(slot: Slot, panoId: string, bitmap: ImageBitmap, look?: ImageBitmap): void {
    void Promise.all([imageStats(bitmap), look ? imageStats(look) : null]).then(([photo, lk]) => {
      if (this.slotIds[slot] !== panoId || !photo) return;
      this.slotPhotoStats[slot] = photo;
      this.slotStats[slot] = lk ?? photo;
    });
  }

  private measurePhoto(slot: Slot, panoId: string, bitmap: ImageBitmap): void {
    void imageStats(bitmap).then((photo) => {
      if (this.slotIds[slot] !== panoId || !photo) return;
      this.slotPhotoStats[slot] = photo;
      if (!this.slotLook[slot]) this.slotStats[slot] = photo;
    });
  }

  // ---------- looks over the photo (11-29) ----------

  /**
   * Show a look over a pano on screen (null: fade back to the photo). `reveal` grows it in
   * from the up-facing surfaces (a newly made or newly chosen look); otherwise it fades in.
   * The viewer takes ownership of the bitmap; ignored if the pano isn't on screen.
   */
  setLook(panoId: string, bitmap: ImageBitmap | null, opts: { reveal?: boolean } = {}): void {
    const slot = this.slotOf(panoId);
    if (!slot) {
      bitmap?.close();
      return;
    }
    const now = performance.now();
    if (slot === 'A') this.clearLookCarry(); // a new or no look here: nothing to settle into
    if (bitmap) {
      this.putLook(slot, bitmap, now, true, !!opts.reveal);
      void imageStats(bitmap).then((st) => {
        if (st && this.slotIds[slot] === panoId && this.slotLook[slot]) this.slotStats[slot] = st;
      });
    } else {
      const layer = this.slotLook[slot];
      if (layer) layer.fade = { from: this.fadeOf(layer, now), to: 0, at: now };
      this.slotStats[slot] = this.slotPhotoStats[slot];
    }
    this.requestRender();
  }

  /** True when a look is (becoming) visible over this pano. */
  hasLook(panoId: string): boolean {
    const slot = this.slotOf(panoId);
    return !!slot && !!this.slotLook[slot] && this.slotLook[slot].fade.to > 0;
  }

  /** How strongly looks show (0 = photo, 1 = the look) and how much photo detail they keep. */
  setLookStyle(o: { amount?: number; detail?: number }): void {
    if (o.amount !== undefined) this.lookAmount = clamp(o.amount, 0, 1);
    if (o.detail !== undefined) this.shared.uDetail.value = clamp(o.detail, 0, 1);
    this.requestRender();
  }

  /** The current look's depth effects (fog, wet ground, snow or rain). */
  setEffects(fx: LookEffects): void {
    this.effects = fx;
    this.applyEffects();
  }

  setEffectsOn(on: boolean): void {
    this.effectsOn = on;
    this.applyEffects();
  }

  /** Blur the camera rig (car, cyclist) in the nadir, and let the other pano cover it mid-step. */
  setHideRig(on: boolean): void {
    this.hideRig = on;
    this.shared.uNadir.value = on ? 1 : 0;
    this.applyClean('A');
    this.applyClean('B');
    this.requestRender();
  }

  /**
   * The street under the rider for a pano on screen or in transit (nadir.png); null drops
   * it. The bitmap is owned (closed) by the viewer.
   */
  setNadir(panoId: string, bitmap: ImageBitmap | null): void {
    const slot = this.slotOf(panoId);
    if (!slot) {
      bitmap?.close();
      return;
    }
    this.dropClean(slot);
    if (bitmap) {
      const tex = this.makeTexture(bitmap);
      tex.wrapT = ClampToEdgeWrapping;
      this.slotClean[slot] = tex;
    }
    this.applyClean(slot);
    this.requestRender();
  }

  /** True once a pano on screen shows the street under its rider. */
  hasNadir(panoId: string): boolean {
    const slot = this.slotOf(panoId);
    return !!slot && !!this.slotClean[slot];
  }

  private applyClean(slot: Slot): void {
    const tex = this.slotClean[slot];
    const on = !!tex && this.hideRig ? 1 : 0;
    const u = this.material.uniforms;
    u[`uClean${slot}`]!.value = tex ?? this.blank;
    u[`uHasClean${slot}`]!.value = on;
    const mu = this.depthPass?.meshes[slot].material.uniforms;
    if (mu) {
      mu.uClean!.value = tex ?? this.blank;
      mu.uHasClean!.value = on;
    }
  }

  private dropClean(slot: Slot): void {
    const tex = this.slotClean[slot];
    if (!tex) return;
    this.slotClean[slot] = null;
    this.disposeTexture(tex);
    this.applyClean(slot);
  }

  private applyEffects(): void {
    const fx = this.effectsOn ? this.effects : NO_EFFECTS;
    const v = this.shared.uFx.value;
    v.x = fx.fog;
    v.y = fx.wet;
    v.w = fx.particles === 'rain' ? 1 : 0;
    this.shared.uFogTint.value.set(...fx.fogTint);
    this.shared.uGlow.value = fx.glow;
    const a = this.shared.uAtmo.value;
    a.y = hasGrade(fx) ? 1 : 0; // target; x eases towards it (stepAtmosphere)
    a.z = fx.sat;
    a.w = fx.bright;
    this.shared.uAtmoTint.value.set(...fx.tint);
    this.shared.uAtmoSky.value.set(...fx.skyColour, fx.sky);
    this.particles.set(fx.particles);
    this.requestRender();
  }

  private putLook(
    slot: Slot,
    bitmap: ImageBitmap,
    now: number,
    fadeIn: boolean,
    reveal: boolean,
  ): void {
    const old = this.slotLook[slot];
    const shownBefore = old ? this.fadeOf(old, now) : 0;
    if (old) this.disposeTexture(old.tex);
    this.slotLook[slot] = {
      tex: this.makeTexture(bitmap),
      // Swapping one look for another doesn't flash the photo; a reveal starts from it.
      fade: { from: reveal || !fadeIn ? 1 : shownBefore, to: 1, at: now },
      revealAt: reveal ? now : null,
    };
    const u = this.material.uniforms;
    u[`uLook${slot}`]!.value = this.slotLook[slot].tex;
    u[`uHasLook${slot}`]!.value = 1;
  }

  private fadeOf(layer: LookLayer, now: number): number {
    const t = clamp((now - layer.fade.at) / LOOK_FADE_MS, 0, 1);
    const e = t * t * (3 - 2 * t);
    return layer.fade.from + (layer.fade.to - layer.fade.from) * e;
  }

  private dropLook(slot: Slot): void {
    const layer = this.slotLook[slot];
    if (!layer) return;
    this.slotLook[slot] = null;
    this.disposeTexture(layer.tex);
    const u = this.material.uniforms;
    u[`uLook${slot}`]!.value = this.blank;
    u[`uHasLook${slot}`]!.value = 0;
    u[`uLookK${slot}`]!.value = 0;
    if (slot === 'A') u.uRevealA!.value = 1;
  }

  /** Push look weights to the shaders; returns true while a fade or reveal is running. */
  private applyLooks(now: number): boolean {
    const u = this.material.uniforms;
    let busy = false;
    for (const slot of ['A', 'B'] as const) {
      const layer = this.slotLook[slot];
      let k = 0;
      let reveal = 1;
      if (layer) {
        const f = this.fadeOf(layer, now);
        if (now - layer.fade.at < LOOK_FADE_MS) busy = true;
        else if (layer.fade.to === 0) {
          this.dropLook(slot);
          continue;
        }
        if (layer.revealAt !== null) {
          reveal = clamp((now - layer.revealAt) / REVEAL_MS, 0, 1);
          if (reveal >= 1) layer.revealAt = null;
          else busy = true;
        }
        k = f * this.lookAmount;
      }
      u[`uLookK${slot}`]!.value = k;
      if (slot === 'A') u.uRevealA!.value = reveal;
      const mesh = this.depthPass?.meshes[slot].material.uniforms;
      if (mesh) {
        mesh.uLook!.value = layer?.tex ?? this.blank;
        mesh.uHasLook!.value = layer ? 1 : 0;
        // Mid-step a reveal still running is shown as a plain fade.
        mesh.uLookK!.value = k * reveal;
      }
    }
    return busy;
  }

  /** The look weight on screen (for particles): the visible pano's, blended through a step. */
  private lookWeightShown(): number {
    const u = this.material.uniforms;
    const mix = this.anim ? (u.uMix!.value as number) : 0;
    const ka = (u.uHasLookA!.value as number) > 0 ? (u.uLookKA!.value as number) : 0;
    const kb = (u.uHasLookB!.value as number) > 0 ? (u.uLookKB!.value as number) : 0;
    const reveal = u.uRevealA!.value as number;
    // Without a look the instant grade (with its particles) is what shows.
    return Math.max(ka * reveal * (1 - mix) + kb * mix, this.shared.uAtmo.value.x);
  }

  /** Ease the instant grade in and out; true while it moves. */
  private stepAtmosphere(): boolean {
    const a = this.shared.uAtmo.value;
    if (Math.abs(a.x - a.y) < 0.002) {
      a.x = a.y;
      return false;
    }
    a.x += (a.y - a.x) * 0.08;
    return true;
  }

  // ---- dynamic resolution (Stage 5c) ----
  private readonly maxRatio = Math.min(window.devicePixelRatio, 2);
  private ratio = this.maxRatio;
  private lastFrameAt = 0;
  private frameEma = 16;
  private fastRun = 0;

  /** Smoothed frame time (ms) while animating; for the frame-time overlay. */
  get frameMs(): number {
    return this.frameEma;
  }

  /** The current render pixel ratio (lowered while frames are slow). */
  get pixelRatio(): number {
    return this.ratio;
  }

  /** Textures on the GPU (debug overlay: stays bounded while walking). */
  get gpuTextures(): number {
    return this.renderer.info.memory.textures;
  }

  /** While animating, slow frames (> 24 ms) lower the pixel ratio in 0.25 steps (floor 0.75);
   * 90 fast frames (< 15 ms) in a row raise it back. */
  private adaptResolution(now: number, animating: boolean): void {
    const dt = now - this.lastFrameAt;
    this.lastFrameAt = now;
    if (!animating || dt > 250 || dt <= 0) {
      this.fastRun = 0;
      return;
    }
    this.frameEma += (dt - this.frameEma) * 0.15;
    let next = this.ratio;
    if (this.frameEma > 24 && this.ratio > 0.75) {
      next = Math.max(0.75, this.ratio - 0.25);
      this.frameEma = 16;
    } else if (this.frameEma < 15) {
      if (++this.fastRun > 90 && this.ratio < this.maxRatio) {
        next = Math.min(this.maxRatio, this.ratio + 0.25);
        this.fastRun = 0;
      }
    } else this.fastRun = 0;
    if (next !== this.ratio) {
      this.ratio = next;
      this.renderer.setPixelRatio(next);
      this.resize();
    }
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
    this.slotPhotoStats[slot] = null;
    this.slotGrade[slot] = null;
    this.dropLook(slot);
    this.dropClean(slot);
    const u = this.material.uniforms;
    this.disposeTexture(u[`uPano${slot}`]!.value as Texture);
    u[`uPano${slot}`]!.value = this.takeWarm(panoId, bitmap) ?? this.makeTexture(bitmap);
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
    // Already showing this depth (it is announced again when it finishes loading): a new
    // texture here leaked, since the depth pass still drew the old one (re-uploaded, 12-05).
    if (map && this.slotDepth[slot]?.image.data === map.data) return;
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

  /**
   * Upload a likely next pano's photo now, while standing still (8 MB at 2048 px), so the
   * step's first frame doesn't. The bitmap stays the caller's; the texture is used only if
   * the step brings the same bitmap. Deferred while a step animates.
   */
  warmPhoto(panoId: string, bitmap: ImageBitmap): void {
    const run = (): void => {
      if (this.anim) return void setTimeout(run, 150);
      if (this.slotOf(panoId) || this.photoWarm.get(panoId)?.image === bitmap) return;
      this.dropWarm(panoId);
      const tex = new Texture(bitmap);
      this.configureTexture(tex);
      tex.needsUpdate = true;
      this.renderer.initTexture(tex);
      this.photoWarm.set(panoId, tex);
      while (this.photoWarm.size > 2) this.dropWarm(this.photoWarm.keys().next().value!);
    };
    run();
  }

  /** Free a warmed photo (its bitmap belongs to the caller, which closes it). */
  dropWarm(panoId: string): void {
    this.photoWarm.get(panoId)?.dispose();
    this.photoWarm.delete(panoId);
  }

  private takeWarm(panoId: string, bitmap: ImageBitmap): Texture | null {
    const tex = this.photoWarm.get(panoId);
    if (!tex) return null;
    this.photoWarm.delete(panoId);
    if (tex.image === bitmap) return tex;
    tex.dispose();
    return null;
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
    // A disposed texture still bound to the depth pass would be uploaded again and leak.
    const mu = this.depthPass?.meshes[slot].material.uniforms;
    if (mu && tex) {
      mu.uDepth!.value = tex;
      const rig = tex.userData.rig as Texture | undefined;
      mu.uRig!.value = rig ?? this.blank;
      mu.uHasRig!.value = rig ? 1 : 0;
    } else if (mu) {
      mu.uDepth!.value = this.blank;
      mu.uRig!.value = this.blank;
      mu.uHasRig!.value = 0;
    }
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
    if (map.rig) {
      const rig = new Texture(map.rig);
      rig.minFilter = rig.magFilter = LinearFilter;
      rig.wrapS = RepeatWrapping;
      rig.wrapT = ClampToEdgeWrapping;
      rig.generateMipmaps = false;
      rig.flipY = false;
      rig.colorSpace = NoColorSpace;
      rig.needsUpdate = true;
      tex.userData.rig = rig;
      tex.addEventListener('dispose', () => rig.dispose());
    }
    return tex;
  }

  private ensureDepthPass(): DepthPass {
    if (this.depthPass) return this.depthPass;
    const geometry = new SphereGeometry(1, ...DEPTH_MESH_SEGMENTS);
    const makeMesh = (): Mesh<SphereGeometry, ShaderMaterial> => {
      const mesh = new Mesh(
        geometry,
        new ShaderMaterial({
          glslVersion: GLSL3, // two outputs (colour, geometry)
          vertexShader: depthMeshVertexShader,
          fragmentShader: depthMeshFragmentShader,
          uniforms: {
            uPano: { value: this.blank },
            uLook: { value: this.blank },
            uHasLook: { value: 0 },
            uLookK: { value: 0 },
            uDepth: { value: this.blank },
            uRot: { value: new Matrix3() },
            uPos: { value: new Vector3() },
            uCamPos: { value: new Vector3() },
            uHasGeo: { value: 1 },
            uScale: { value: 1 },
            uTexel: { value: new Vector2(1 / 1024, 1 / 512) },
            uEdge: { value: new Vector2(...DEPTH_EDGE) },
            uGain: { value: new Vector3(1, 1, 1) },
            uOff: { value: new Vector3() },
            uRig: { value: this.blank },
            uHasRig: { value: 0 },
            uClean: { value: this.blank },
            uHasClean: { value: 0 },
            ...carryUniforms(this.blank),
            ...this.shared,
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
      new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: true, count: 2 });
    const composite = new Mesh(
      new PlaneGeometry(2, 2),
      new ShaderMaterial({
        vertexShader: compositeVertexShader,
        fragmentShader: compositeFragmentShader,
        uniforms: {
          uA: { value: null },
          uB: { value: null },
          uGeoA: { value: null },
          uGeoB: { value: null },
          uMix: { value: 0 },
          uSoftZ: { value: 1 },
        },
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

  /**
   * Point both depth meshes at the current slots; B sits at `offset`. Each mesh gets the
   * depth scale that makes the two panos agree (depthAgree.ts; ~1 ms, once per step).
   */
  private prepareDepthPass(offset: Vec3): void {
    const pass = this.ensureDepthPass();
    const u = this.material.uniforms;
    const scales = this.depthTuning.agree ? this.depthScalesFor(offset) : null;
    this.lastDepthScales = scales;
    for (const slot of ['A', 'B'] as const) {
      const mu = pass.meshes[slot].material.uniforms;
      const depth = this.slotDepth[slot]!;
      mu.uPano!.value = u[`uPano${slot}`]!.value;
      mu.uDepth!.value = depth;
      const rig = depth.userData.rig as Texture | undefined;
      mu.uRig!.value = rig ?? this.blank;
      mu.uHasRig!.value = rig ? 1 : 0;
      (mu.uTexel!.value as Vector2).set(1 / depth.image.width, 1 / depth.image.height);
      (mu.uRot!.value as Matrix3).copy(u[`uRot${slot}`]!.value as Matrix3);
      (mu.uPos!.value as Vector3).set(...(slot === 'A' ? ([0, 0, 0] as Vec3) : offset));
      mu.uScale!.value = scales ? (slot === 'A' ? scales.a : scales.b) : 1;
      this.applyClean(slot);
    }
  }

  private depthScalesFor(offset: Vec3): DepthScales | null {
    const grid = (slot: Slot): { data: Float32Array; width: number; height: number } | null => {
      const img = this.slotDepth[slot]?.image as
        { data: Float32Array; width: number; height: number } | undefined;
      return img?.data instanceof Float32Array ? img : null;
    };
    const a = grid('A');
    const b = grid('B');
    const rot = (slot: Slot): Mat3 | null => {
      const p = this.slotPoses[slot];
      return p ? correctedPanoRotation(p.heading, p.pose?.rotation, p.yawOffsetDeg) : null;
    };
    const ra = rot('A');
    const rb = rot('B');
    if (!a || !b || !ra || !rb) return null;
    try {
      return agreeingDepthScales(a, ra, b, rb, offset);
    } catch {
      return null;
    }
  }

  /** Render both depth meshes from the camera position into targets, then blend into `out`. */
  private renderDepthPass(mix: number, cam: Vector3, out: WebGLRenderTarget | null): void {
    const pass = this.ensureDepthPass();
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const u = this.material.uniforms;
    for (const slot of ['A', 'B'] as const) {
      const t = pass.targets[slot];
      if (t.width !== size.x || t.height !== size.y) t.setSize(size.x, size.y);
      // The full-resolution texture may have been swapped in since prepareDepthPass.
      const mu = pass.meshes[slot].material.uniforms;
      mu.uPano!.value = u[`uPano${slot}`]!.value;
      (mu.uCamPos!.value as Vector3).copy(cam);
      // Carried looks: A keeps fading the one before it; B shows A's at A's own weight.
      mu.uCarryK!.value =
        slot === 'A' ? (this.lookCarry?.k ?? 0) : this.anim?.carryFromA ? u.uLookKA!.value : 0;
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
    this.renderer.setRenderTarget(out);
    position.copy(saved);
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const cu = pass.composite.material.uniforms;
    cu.uA!.value = pass.targets.A.textures[0];
    cu.uB!.value = pass.targets.B.textures[0];
    cu.uGeoA!.value = pass.targets.A.textures[1];
    cu.uGeoB!.value = pass.targets.B.textures[1];
    cu.uMix!.value = mix;
    cu.uSoftZ!.value = this.depthTuning.softZ ? 1 : 0;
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
    this.dropClean(slot);
    const u = this.material.uniforms[`uPano${slot}`]!;
    this.disposeTexture(u.value as Texture);
    u.value = this.blank;
    this.slotIds[slot] = null;
    this.slotPoses[slot] = null;
    this.slotStats[slot] = null;
    this.slotPhotoStats[slot] = null;
    this.slotGrade[slot] = null;
    this.dropLook(slot);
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

  /**
   * Point the depth meshes at their carried looks for a walking step: A keeps fading the
   * look carried from the pano before it; B shows A's look where A saw the surface. Returns
   * whether B carries A's look.
   */
  private setupStepCarry(walking: boolean): boolean {
    const pass = this.depthPass;
    if (!pass) return false;
    const u = this.material.uniforms;
    const ma = pass.meshes.A.material.uniforms as Uniforms;
    const mb = pass.meshes.B.material.uniforms as Uniforms;
    setCarry(ma, this.lookCarry, this.blank);
    const layer = this.slotLook.A;
    const depth = this.slotDepth.A;
    // Look to look only: onto a plain photo the carry left hard-edged photo patches wherever
    // A saw nothing (checked 12-01), where a plain crossfade stays soft.
    const on =
      walking && this.carryLooks && !!layer && !!depth && layer.fade.to > 0 && !!this.slotLook.B;
    setCarry(
      mb,
      on
        ? {
            tex: layer!.tex,
            depth: depth!,
            rot: u.uRotA!.value as Matrix3,
            pos: new Vector3(0, 0, 0),
            scale: ma.uScale!.value as number,
          }
        : null,
      this.blank,
    );
    return on;
  }

  /** Fade the carried look out after arrival; true while it runs. */
  private stepLookCarry(now: number): boolean {
    const c = this.lookCarry;
    if (!c) return false;
    const t = clamp((now - c.at) / CARRY_FADE_MS, 0, 1);
    c.k = c.k0 * (1 - t * t * (3 - 2 * t));
    if (t >= 1) {
      this.clearLookCarry();
      return false;
    }
    this.material.uniforms.uCarryK!.value = c.k;
    return true;
  }

  private clearLookCarry(): void {
    const c = this.lookCarry;
    if (!c) return;
    this.lookCarry = null;
    this.disposeTexture(c.tex);
    c.depth.dispose();
    setCarry(this.material.uniforms as Uniforms, null, this.blank);
    if (this.depthPass)
      setCarry(this.depthPass.meshes.A.material.uniforms as Uniforms, null, this.blank);
  }

  /** End the running transition: B becomes the current pano, with the camera at its centre. */
  private finishTransition(): void {
    const anim = this.anim;
    if (!anim) return;
    this.anim = null;
    if (anim.walk && this.heldWalk !== null) {
      this.carry = { v: anim.walk.v, at: performance.now(), dir: anim.walk.path.endDir };
    }
    if (!anim.walk) this.speedNow = 0;
    this.pathYaw = null;
    anim.opts.onProgress?.(anim.opts.transition.frame(1).travel);
    const u = this.material.uniforms;
    if (anim.opts.offset.some((x) => x !== 0)) {
      this.origin.add(new Vector3(...anim.opts.offset));
      this.shared.uOrigin.value.copy(this.origin);
    }
    // A's look settles into B's after arrival: keep A's look and depth for the fade.
    let next: LookCarry | null = null;
    const layerA = this.slotLook.A;
    const depthA = this.slotDepth.A;
    if (anim.carryFromA && layerA && depthA && this.slotDepth.B) {
      const k0 = u.uLookKA!.value as number;
      next = {
        tex: layerA.tex,
        depth: depthA,
        rot: (u.uRotA!.value as Matrix3).clone(),
        pos: new Vector3(...anim.opts.offset).negate(),
        k0,
        k: k0,
        at: performance.now(),
      };
      this.slotLook.A = null; // now owned by the carry
      this.slotDepth.A = null;
      u.uLookA!.value = this.blank;
      u.uHasLookA!.value = 0;
      u.uLookKA!.value = 0;
    }
    this.clearLookCarry();
    this.dropClean('A');
    this.slotClean.A = this.slotClean.B;
    this.slotClean.B = null;
    this.applyClean('A');
    this.applyClean('B');
    this.disposeTexture(u.uPanoA!.value as Texture);
    u.uPanoA!.value = u.uPanoB!.value;
    (u.uRotA!.value as Matrix3).copy(u.uRotB!.value as Matrix3);
    u.uPanoB!.value = this.blank;
    this.slotIds.A = this.slotIds.B;
    this.slotIds.B = null;
    this.slotPoses.A = this.slotPoses.B;
    this.slotPoses.B = null;
    this.slotStats.A = this.slotStats.B;
    this.slotPhotoStats.A = this.slotPhotoStats.B;
    this.slotGrade.A = this.slotGrade.B;
    this.slotStats.B = null;
    this.slotPhotoStats.B = null;
    this.slotGrade.B = null;
    this.dropLook('A');
    const lookB = this.slotLook.B;
    this.slotLook.B = null;
    u.uLookB!.value = this.blank;
    u.uHasLookB!.value = 0;
    if (lookB) {
      this.slotLook.A = lookB;
      u.uLookA!.value = lookB.tex;
      u.uHasLookA!.value = 1;
    }
    const depthB = this.slotDepth.B;
    this.slotDepth.B = null; // moved to A, not disposed
    u.uDepthB!.value = this.blank;
    u.uHasDepthB!.value = 0;
    this.setSlotDepth('A', depthB);
    if (next) {
      this.lookCarry = next;
      setCarry(u, next, this.blank);
      u.uCarryK!.value = next.k;
    }
    this.resetMotion();
    this.requestRender();
    anim.resolve();
  }

  /** Advance the running transition; returns true while it needs more frames. */
  private stepAnimation(now: number): boolean {
    const anim = this.anim;
    if (!anim) return false;
    let f;
    let cam: Vec3 | null = null;
    if (anim.walk) {
      const w = anim.walk;
      const dt = Math.min(0.05, Math.max(0, (now - w.last) / 1000));
      w.last = now;
      const speed = this.holdSpeed ?? WALK_SPEEDS[this.boost ? 'glide' : this.walkSpeed];
      Object.assign(w, advanceWalk(w, w.dist, dt, this.heldWalk !== null, speed));
      this.speedNow = w.v;
      if (w.s >= w.dist - 1e-3) {
        this.finishTransition();
        return false;
      }
      const travel = w.s / w.dist;
      f = { travel, mix: anim.opts.transition.mixAt!(travel), warp: anim.mode };
      cam = w.path.at(w.s);
      this.moveDir = w.path.dirAt(w.s);
      this.turnWithPath(this.moveDir, now);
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
    const c = cam ?? [x * f.travel, y * f.travel, z * f.travel];
    (u.uCam!.value as Vector3).set(c[0], c[1], c[2]);
    anim.opts.onProgress?.(f.travel);
    return true;
  }

  /**
   * The view turns as the path bends (a walker's head follows the street), but only if it
   * looks roughly along the way: looking sideways or back, it stays put.
   */
  private turnWithPath(dir: Vec3, now: number): void {
    const yaw = yawOfDir(dir);
    const prev = this.pathYaw;
    this.pathYaw = yaw;
    if (this.turnWithStreet && prev !== null) {
      this.turnLag += followTurn(prev, yaw, this.view.yaw, this.turnLag, this.heldWalk === true);
    }
    this.easeTurn(now);
  }

  /** Turn the view by part of the lag; true while some is left (keeps frames coming). */
  private easeTurn(now: number): boolean {
    const dt = Math.min(0.05, Math.max(0, (now - this.turnAt) / 1000));
    this.turnAt = now;
    if (Math.abs(this.turnLag) < 0.01) {
      this.turnLag = 0;
      return false;
    }
    const step = this.turnLag * (1 - Math.exp(-dt / TURN_EASE_S));
    this.turnLag -= step;
    this.setView({ yaw: this.view.yaw + step });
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

  /**
   * Walk as if a walk key were held (Stage 4c demos): steps keep cruising through panos at
   * `speed` (else ⚙ → Speed). null lets go, as releasing the key does.
   */
  holdWalk(backwards: boolean | null, speed: WalkMotionParams | null = null): void {
    this.heldWalk = backwards;
    this.holdSpeed = backwards === null ? null : speed;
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
    if (!this.anim) this.speedNow = 0;
    const animating = this.stepAnimation(now);
    // After the walk stops, the view finishes the turn it was still following.
    const turning = !this.anim && this.easeTurn(now);
    const uploading = this.stepUpload();
    const relaxing = this.applyGrades(now);
    const looking = this.applyLooks(now);
    const atmosphering = this.stepAtmosphere();
    const settling = this.stepLookCarry(now);
    const weight = this.lookWeightShown();
    // Falling particles and rain ripples move by themselves.
    const fxMoving = weight > 0.01 && (this.particles.active || this.shared.uFx.value.w > 0);
    this.shared.uFx.value.z = (now / 1000) % 3600;
    this.adaptResolution(now, animating || fxMoving);
    if (animating || turning || uploading || relaxing || looking || fxMoving || atmosphering || settling)
      this.requestRender();
    this.camera.fov = this.view.fov;
    this.camera.rotation.set(this.view.pitch * DEG, -this.view.yaw * DEG, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const u = this.material.uniforms;
    const cam = u.uCam!.value as Vector3;
    const blur = this.motionBlur && !!this.anim?.walk && this.speedNow > 0.05 && !this.debugDepth;
    const out = blur ? this.ensurePost().target : null;
    if (this.anim?.mode === 'depth' && !this.debugDepth) {
      this.renderDepthPass(u.uMix!.value as number, cam, out);
    } else {
      this.renderer.setRenderTarget(out);
      this.renderer.render(this.scene, this.camera);
    }
    if (this.particles.active && weight > 0.01 && !this.debugDepth) {
      this.particles.update({
        camPos: cam,
        origin: this.origin,
        screenHeight: this.renderer.getDrawingBufferSize(new Vector2()).y,
        depth: this.slotDepth.A,
        rot: u.uRotA!.value as Matrix3,
        weight,
      });
      this.withCameraAt(cam, DEPTH_FAR, () => {
        this.renderer.autoClear = false;
        this.renderer.render(this.particles.scene, this.camera);
        this.renderer.autoClear = true;
      });
    }
    if (blur) this.renderPost(cam);
    this.renderer.setRenderTarget(null);
    const { clientWidth: w, clientHeight: h } = this.container;
    this.arrows.update(this.camera, w, h, this.view.pitch);
    this.sun.update(this.camera, w, h);
  }

  /** Run `fn` with the camera moved to `pos` (and a far plane), then put it back. */
  private withCameraAt(pos: Vector3, far: number, fn: () => void): void {
    const saved = this.camera.position.clone();
    const savedFar = this.camera.far;
    this.camera.position.copy(pos);
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    fn();
    this.camera.position.copy(saved);
    this.camera.far = savedFar;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private ensurePost(): PostPass {
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    if (!this.post) {
      const quad = new Mesh(
        new PlaneGeometry(2, 2),
        new ShaderMaterial({
          vertexShader: postVertexShader,
          fragmentShader: postFragmentShader,
          uniforms: {
            uScene: { value: null },
            uRes: { value: new Vector2(1, 1) },
            uFoe: { value: new Vector2() },
            uAmount: { value: 0 },
            uMaxLen: { value: 0 },
          },
          depthTest: false,
          depthWrite: false,
        }),
      );
      const scene = new Scene();
      scene.add(quad);
      this.post = {
        target: new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType, depthBuffer: false }),
        quad,
        scene,
        camera: new OrthographicCamera(-1, 1, 1, -1, 0, 1),
      };
    }
    const t = this.post.target;
    if (t.width !== size.x || t.height !== size.y) t.setSize(size.x, size.y);
    return this.post;
  }

  /** Blur the frame in the post target onto the screen, away from where the camera heads. */
  private renderPost(cam: Vector3): void {
    const post = this.post!;
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const forward = new Vector3();
    this.camera.getWorldDirection(forward);
    const dir = new Vector3(...this.moveDir);
    // Moving away from the view: the blur centres on the point we move away from.
    if (dir.dot(forward) < 0) dir.negate();
    let foe = new Vector2(size.x / 2, size.y / 2);
    this.withCameraAt(cam, DEPTH_FAR, () => {
      const p = cam.clone().addScaledVector(dir, 100).project(this.camera);
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
        foe = new Vector2(
          clamp(((p.x + 1) / 2) * size.x, -1e5, 1e5),
          clamp(((p.y + 1) / 2) * size.y, -1e5, 1e5),
        );
      }
    });
    const [amount, maxCss] = blurFor(this.speedNow);
    const pu = post.quad.material.uniforms;
    pu.uScene!.value = post.target.texture;
    (pu.uRes!.value as Vector2).copy(size);
    (pu.uFoe!.value as Vector2).copy(foe);
    pu.uAmount!.value = amount;
    pu.uMaxLen!.value = maxCss * this.renderer.getPixelRatio();
    this.renderer.setRenderTarget(null);
    this.renderer.render(post.scene, post.camera);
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
      this.turnLag = 0; // the hand takes over from the path's turn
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
      if (e.key === 'Shift') this.boost = false;
      if (PanoViewer.STEP_KEYS.has(e.key)) {
        this.heldWalk = null;
        this.boost = false;
        this.stepRelease?.();
      }
    });
    on('blur', () => {
      this.heldWalk = null;
      this.boost = false;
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
          this.heldWalk = e.key === 'ArrowDown' || e.key === 's';
          this.boost = e.shiftKey; // Shift + ↑ glides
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
    for (const slot of ['A', 'B'] as const) {
      this.slotDepth[slot]?.dispose();
      this.dropLook(slot);
    }
    this.clearLookCarry();
    this.dropClean('A');
    this.dropClean('B');
    for (const t of this.depthPreload.values()) t.dispose();
    for (const t of this.photoWarm.values()) t.dispose();
    this.particles.dispose();
    if (this.post) {
      this.post.target.dispose();
      this.post.quad.geometry.dispose();
      this.post.quad.material.dispose();
    }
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
