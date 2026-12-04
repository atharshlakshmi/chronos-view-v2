import { BackendClient } from './backend/client';
import { loadConfig } from './core/config';
import { MissingTokenError, NoImageryError } from './core/errors';
import { haversineM, toEnu, type LatLng } from './core/geo';
import { isAbortError } from './core/http';
import { Store } from './core/state';
import type { PanoLink, PanoMetadata, SourceName } from './core/types';
import { DepthProvider, type DepthState } from './depth/DepthProvider';
import { MapView } from './map/MapView';
import { exportPano } from './sources/exportPano';
import { LocalPanoSource } from './sources/LocalPanoSource';
import { MapillaryPanoSource } from './sources/MapillaryPanoSource';
import type { PanoSource } from './sources/PanoSource';
import { renderAttribution } from './ui/attribution';
import { describeError } from './ui/errorMessages';
import { InfoPanel } from './ui/infoPanel';
import { Activity } from './ui/activity';
import { CapturePanel } from './ui/capturePanel';
import { keepColumnClear } from './ui/layout';
import { MiniMap } from './ui/miniMap';
import { showSetupBanner } from './ui/setupBanner';
import { toast } from './ui/toasts';
import { Toolbar, type WalkFeel } from './ui/toolbar';
import { isWalkSpeed } from './transitions/walkMotion';
import { crossfadeTransition } from './transitions/crossfade';
import { walkOption, WALK_OPTIONS } from './transitions/registry';
import { yearSwitchTransition } from './transitions/yearSwitch';
import { TimeTravel } from './timeTravel';
import { Timeline } from './ui/timeline';
import { WipeHandle } from './ui/wipeHandle';
import { PanoViewer } from './viewer/PanoViewer';
import { pickLinkFrom } from './viewer/navArrows';
import { correctedPanoRotation } from './viewer/viewMath';
import { browserStore, OpenMeteoClient } from './weather/openMeteo';
import { panoPixels } from './weather/panoPixels';
import { WeatherController } from './weather/WeatherController';
import { WeatherPanel } from './ui/weatherPanel';
import { LooksController } from './looks/LooksController';
import { NadirPatches } from './depth/nadirPatches';
import { effectiveDetail } from './looks/params';
import { showFrameStats } from './ui/frameStats';
import { LooksPanel } from './ui/looksPanel';
import { PlaceSearch } from './map/search';
import { TourController } from './tour/TourController';
import { TourPanel } from './ui/tourPanel';

interface AppState {
  source: SourceName;
  current: PanoMetadata | null;
}

interface HashState {
  source?: SourceName;
  pano?: string;
  yaw?: number;
  pitch?: number;
  fov?: number;
}

const HEALTH_POLL_MS = 15_000;
const WALK_PREF_KEY = 'chronos.walk';
const MATCH_PREF_KEY = 'chronos.matchColours';
const FEEL_PREF_KEY = 'chronos.walkFeel';
const DEFAULT_FEEL: WalkFeel = { speed: 'walk', turn: true, blur: true, hideRig: true };

function readFeel(): WalkFeel {
  try {
    const raw = JSON.parse(readPref(FEEL_PREF_KEY) ?? '{}') as Partial<WalkFeel>;
    return {
      speed: isWalkSpeed(raw.speed) ? raw.speed : DEFAULT_FEEL.speed,
      turn: typeof raw.turn === 'boolean' ? raw.turn : DEFAULT_FEEL.turn,
      blur: typeof raw.blur === 'boolean' ? raw.blur : DEFAULT_FEEL.blur,
      hideRig: typeof raw.hideRig === 'boolean' ? raw.hideRig : DEFAULT_FEEL.hideRig,
    };
  } catch {
    return DEFAULT_FEEL;
  }
}
/** Neighbours further apart than this are a teleport (crossfade), not a walk. */
const MAX_WALK_M = 35;
/** Pause on a pano before fetching its full-resolution image. */
const FULL_RES_DELAY_MS = 250;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function lerpLatLng(a: LatLng, b: LatLng, f: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode etc.: the choice just isn't remembered
  }
}

function depthLabel(state: DepthState | undefined): [string, 'ok' | 'busy' | 'off'] {
  if (!state) return ['checking…', 'busy'];
  switch (state.kind) {
    case 'ready':
      return [state.from === 'disk' ? 'ready (stored)' : 'ready', 'ok'];
    case 'computing':
      return [
        state.message === 'queued'
          ? 'queued on backend'
          : `computing ${Math.round(state.progress * 100)}%`,
        'busy',
      ];
    case 'missing':
      return [`none (${state.reason}); walking uses the proxy warp`, 'off'];
  }
}

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element ${selector}`);
  return node;
}

/** Search radius for a map click: about 25 screen pixels, within sane bounds. */
function radiusForZoom(zoom: number, lat: number): number {
  const metresPerPx = (156_543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
  return Math.min(200, Math.max(15, metresPerPx * 25));
}

function readHash(): HashState {
  const p = new URLSearchParams(location.hash.slice(1));
  const num = (k: string): number | undefined => {
    const v = p.get(k);
    return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
  };
  const src = p.get('src');
  return {
    source: src === 'local' || src === 'mapillary' ? src : undefined,
    pano: p.get('pano') ?? undefined,
    yaw: num('yaw'),
    pitch: num('pitch'),
    fov: num('fov'),
  };
}

export async function startApp(): Promise<void> {
  const config = loadConfig();
  const mapPane = el<HTMLElement>('#map-pane');
  const viewerPane = el<HTMLElement>('#viewer-pane');
  const footer = el<HTMLElement>('#attribution');

  const local = new LocalPanoSource();
  const sources: Record<SourceName, PanoSource> = {
    mapillary: new MapillaryPanoSource(config.mapillaryToken),
    local,
  };
  const store = new Store<AppState>({ source: 'mapillary', current: null });

  const appRoot = el<HTMLElement>('#app');
  const viewer = new PanoViewer(viewerPane);
  if (new URLSearchParams(location.search).has('debug')) showFrameStats(viewer, appRoot);
  const card = new CapturePanel(el<HTMLElement>('#capture-slot'));
  const info = new InfoPanel(card);
  const activity = new Activity(appRoot);
  const miniMap = new MiniMap(mapPane);
  renderAttribution(footer, null);

  const map = new MapView(mapPane, {
    start: config.start,
    mapillaryToken: config.mapillaryToken,
    onClick: (p, zoom) => void loadNear(p, radiusForZoom(zoom, p.lat)),
  });
  new ResizeObserver(() => map.resize()).observe(mapPane);

  let walkChoice = walkOption(readPref(WALK_PREF_KEY));
  const toolbar = new Toolbar(
    el<HTMLElement>('#toolbar'),
    {
      onSourceChange: (s) => void switchSource(s),
      onExport: () => void exportCurrent(),
      onWalkChange: (id) => {
        walkChoice = walkOption(id);
        writePref(WALK_PREF_KEY, walkChoice.id);
      },
      onDepthView: (on) => setDepthView(on),
      onMatchColours: (on) => {
        viewer.matchColours = on;
        writePref(MATCH_PREF_KEY, on ? '1' : '0');
      },
      onWalkFeel: (f) => {
        feel = { ...feel, ...f };
        writePref(FEEL_PREF_KEY, JSON.stringify(feel));
        applyFeel();
      },
      onLooks: (open) => looksPanel.setOpen(open),
      onTour: (open) => tourPanel.setOpen(open),
      onMenuOpen: () => {
        setLooksOpen(false);
        setTourOpen(false);
      },
    },
    WALK_OPTIONS,
  );
  toolbar.setWalk(walkChoice.id);
  viewer.matchColours = readPref(MATCH_PREF_KEY) !== '0';
  toolbar.setMatchColours(viewer.matchColours);
  let feel = readFeel();
  function applyFeel(): void {
    viewer.walkSpeed = feel.speed;
    viewer.turnWithStreet = feel.turn;
    viewer.motionBlur = feel.blur;
    viewer.setHideRig(feel.hideRig);
    toolbar.setWalkFeel(feel);
  }
  applyFeel();
  let debugDepthOn = false;
  function setDepthView(on: boolean): void {
    debugDepthOn = on;
    toolbar.setDepthView(on);
    viewer.setDebugDepth(on);
  }
  viewerPane.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'v') setDepthView(!debugDepthOn);
    else if (e.key === 'l') setLooksOpen(!looksPanel.open);
    else if (e.key === 't') {
      e.preventDefault(); // don't type the "t" into the search box it focuses
      setTourOpen(!tourPanel.open);
    } else if (e.key === 'b' && looks.active) looks.setShowLook(!looks.showLook);
  });
  function setLooksOpen(open: boolean): void {
    looksPanel.setOpen(open);
    toolbar.setLooksOpen(open);
  }
  function setTourOpen(open: boolean): void {
    tourPanel.setOpen(open);
    toolbar.setTourOpen(open);
  }

  // ---------- depth (Stage 4; fails soft) ----------
  const backend = new BackendClient(config.backendUrl);
  let backendOnline = false;
  const depth = new DepthProvider(() => (backendOnline ? backend : null));
  depth.onChange((panoId, state, map) => {
    if (map) {
      viewer.setDepth(panoId, map);
      viewer.preloadDepth(panoId, map); // no-op if it's already on screen
    }
    const isCurrent = panoId === store.get().current?.panoId;
    if (isCurrent) info.setDepth(...depthLabel(state));
    if (state.kind === 'computing') {
      const label = isCurrent ? 'Computing depth' : 'Preparing depth nearby';
      activity.set(
        `depth:${panoId}`,
        state.message === 'queued' ? `${label} (queued)` : label,
        state.message === 'queued' ? undefined : state.progress,
      );
    } else activity.end(`depth:${panoId}`);
    if (map) timeTravel.onDepth();
  });

  /** Attach cached depth now, and fetch or compute it in the background. */
  function ensureDepth(source: PanoSource, panoId: string): void {
    const cached = depth.get(panoId);
    if (cached) viewer.setDepth(panoId, cached);
    void depth.ensure(panoId, {
      compute: true,
      preferStored: source.name === 'local',
      image: () => source.getEquirectBlob(panoId, { size: source.hasPreview ? 'preview' : 'full' }),
    });
  }

  /** Depth for the panos you are most likely to step to next: the one ahead first. */
  function prefetchDepth(source: PanoSource, links: PanoLink[]): void {
    const ahead = viewer.pickLink(false);
    const order = [
      ...(ahead ? [ahead] : []),
      ...links.filter((l) => l.kind !== 'nearby' && l.panoId !== ahead?.panoId),
    ];
    for (const link of order) ensureDepth(source, link.panoId);
    void depthAlongStreet(source, links);
  }

  /** Panos this many steps along the street (both ways) get depth while you stand still. */
  const DEPTH_HORIZON_STEPS = 4;

  /**
   * Depth for the panos further along the street in both directions, so the next continuous
   * walk uses real depth all the way (backend jobs still wait until you stand still).
   */
  async function depthAlongStreet(source: PanoSource, links: PanoLink[]): Promise<void> {
    const yaw = viewer.getView().yaw;
    for (const backwards of [false, true]) {
      let here = links;
      let heading = backwards ? yaw + 180 : yaw;
      const seen = new Set<string>();
      for (let i = 0; i < DEPTH_HORIZON_STEPS; i++) {
        const next = pickLinkFrom(here, heading);
        if (!next || seen.has(next.panoId)) break;
        seen.add(next.panoId);
        if (i > 0) ensureDepth(source, next.panoId);
        heading = next.heading;
        try {
          here = await source.getLinks(next.panoId);
        } catch {
          break;
        }
      }
    }
  }

  // ---------- time travel (Stage 2) ----------
  let compareMeta: PanoMetadata | null = null;
  const timeline = new Timeline(viewerPane, card.yearsSlot, {
    onSwitchYear: (c) => void timeTravel.switchYear(c),
    onCompareToggle: (on) => void timeTravel.toggleCompare(on),
    onCompareYear: (c) => void timeTravel.compareWith(c),
    onSlider: (v) => timeTravel.setSlider(v),
    onMode: (m) => timeTravel.setMode(m),
    onNudge: (d) => timeTravel.nudge(d),
  });
  const wipe = new WipeHandle(viewerPane, (split) => timeTravel.setSlider(split));
  keepColumnClear(el<HTMLElement>('.hud--left'), () => [
    document.querySelector<HTMLElement>('.timeline'),
    document.querySelector<HTMLElement>('.activity'),
    footer,
  ]);
  const timeTravel = new TimeTravel({
    viewer,
    info,
    timeline,
    wipe,
    map,
    source: () => sources[store.get().source],
    current: () => store.get().current,
    switchTo: (panoId) => loadPano(sources[store.get().source], panoId, { kind: 'year' }),
    onCompareChanged: (m) => {
      compareMeta = m;
      renderAttribution(footer, store.get().current, m);
    },
    onError: (err) => handleError(err),
    activity,
    depth: {
      get: (panoId) => depth.get(panoId),
      ensure: (panoId) => {
        const source = sources[store.get().source];
        return depth.ensure(panoId, {
          compute: true,
          preferStored: source.name === 'local',
          image: () =>
            source.getEquirectBlob(panoId, { size: source.hasPreview ? 'preview' : 'full' }),
        });
      },
    },
  });

  // ---------- weather and sun (Stage 3; no backend needed) ----------
  const weatherPanel = new WeatherPanel(card, {
    onSunMarker: (on) => weather.setSunMarker(on),
    onTimeChoice: (h) => weather.setTimeChoice(h),
  });
  const weather = new WeatherController({
    viewer,
    panel: weatherPanel,
    client: new OpenMeteoClient(),
    store: browserStore(),
    image: async (meta) => {
      const source = sources[meta.source];
      const blob = await source.getEquirectBlob(meta.panoId, {
        size: source.hasPreview ? 'preview' : 'full',
      });
      return panoPixels(blob);
    },
    rotation: (meta) =>
      correctedPanoRotation(meta.heading, meta.pose?.rotation, timeTravel.yawOffsetFor(meta)),
    busy: () => stepping || viewer.isTransitioning,
    activity,
  });

  // ---------- looks (Stage 5; stored looks work offline, new ones need the backend) ----------
  const looksPanel = new LooksPanel(el<HTMLElement>('.menu__panel'), {
    onVibe: (v, generate) => {
      looks.setVibe(v, generate);
      tour.vibeChanged();
    },
    onShowLook: (on) => looks.setShowLook(on),
    onBlend: (b) => looks.setBlend(b),
    onGenerate: () => void looks.generate(),
    onCancel: () => looks.cancel(),
  });
  /**
   * Panos near this one: its links, the pano on screen and its links, recently visited ones
   * (for looks that take after their neighbours, and the street under the rider).
   */
  async function nearbyMetas(meta: PanoMetadata): Promise<PanoMetadata[]> {
    const cur = store.get().current;
    const ids = new Set([
      ...meta.links.map((l) => l.panoId),
      ...(cur ? [cur.panoId, ...cur.links.map((l) => l.panoId)] : []),
      ...visited,
    ]);
    ids.delete(meta.panoId);
    const source = sources[meta.source];
    const metas = await Promise.all(
      [...ids].slice(0, 16).map((id) => source.getMetadata(id).catch(() => null)),
    );
    return metas.filter((m): m is PanoMetadata => m !== null);
  }

  // ---------- the street under the rider (12-01): nadir patches from the neighbours' photos ----------
  const nadir = new NadirPatches({ backend: () => (backendOnline ? backend : null) });
  const NADIR_DELAY_MS = 1200; // after arriving: keeps backend work off the walking path
  function showNadir(panoId: string): void {
    void nadir.get(panoId).then((b) => viewer.setNadir(panoId, b ?? null));
  }
  function ensureNadir(meta: PanoMetadata): void {
    if (!feel.hideRig) return;
    setTimeout(() => {
      if (store.get().current?.panoId !== meta.panoId) return;
      void (async () => {
        const near = await nearbyMetas(meta);
        if (!viewer.hasNadir(meta.panoId)) {
          const b = await nadir.ensure(meta, near);
          if (b) viewer.setNadir(meta.panoId, b);
        }
        // The next panos along the street, so walking on shows them without the rider at once.
        const ahead = near
          .filter((m) => meta.links.some((l) => l.panoId === m.panoId))
          .sort((a, b) => haversineM(meta, a) - haversineM(meta, b))
          .slice(0, 2);
        for (const m of ahead) {
          void nadir
            .ensure(m, [meta, ...near.filter((x) => x.panoId !== m.panoId)])
            .then((b) => b?.close());
        }
      })();
    }, NADIR_DELAY_MS);
  }

  const looks = new LooksController(
    {
      backend: () => (backendOnline ? backend : null),
      // Full resolution: Snow is finished on the photo itself (backend pipeline/snow.py).
      image: (meta) => sources[meta.source].getEquirectBlob(meta.panoId, { size: 'full' }),
      preferStored: (meta) => meta.source === 'local',
      rotation: (meta) =>
        correctedPanoRotation(meta.heading, meta.pose?.rotation, timeTravel.yawOffsetFor(meta)),
      captureSun: (meta) => weather.sunFor(meta),
      display: (panoId, bitmap, reveal) => viewer.setLook(panoId, bitmap, { reveal }),
      onBlend: (b, fx) => {
        viewer.setLookStyle({ amount: b.amount, detail: effectiveDetail(looks.vibe, b.detail) });
        viewer.setEffects(fx);
      },
      current: () => store.get().current,
      activity,
      onError: (err) => handleError(err),
      // 12-01: looks take after styled neighbours (borrowed looks, a neighbour as reference).
      nearby: (meta) => nearbyMetas(meta),
    },
    looksPanel,
  );
  looks.render();
  viewer.setLookStyle({
    amount: looks.blend.amount,
    detail: effectiveDetail(looks.vibe, looks.blend.detail),
  });
  viewer.setEffects(looks.effects);

  // ---------- tours (Stage 6): place search, routes, a look for every stop ----------
  const places = new PlaceSearch();
  const tourPanel = new TourPanel(looksPanel.el, {
    onSearch: (q) => places.search(q),
    onPlace: (p) => {
      map.flyTo(p, 17);
      miniMap.set(true);
      void loadNear(p, 120);
    },
    onOpenRoute: (id) => void tour.open(id),
    onRecord: (on) => (on ? tour.startRecording() : void tour.stopRecording()),
    onFollow: () => void tour.followAhead(12, viewer.getView().yaw),
    onClear: () => tour.clear(),
    onPickLook: (preset) => tour.pickLook(preset),
    onConsistency: (c) => tour.setConsistency(c),
    onGenerate: () => void tour.generate(),
    onCancel: () => tour.cancel(),
    onStep: (dir) => void tour.step(dir),
    onPlay: () => tour.togglePlay(),
  });
  const tour = new TourController(
    {
      backend: () => (backendOnline ? backend : null),
      source: () => sources[store.get().source],
      current: () => store.get().current,
      goTo: (panoId, walk) =>
        loadPano(sources[store.get().source], panoId, walk ? { kind: 'walk' } : {}),
      map,
      vibe: () => looks.vibe,
      setVibe: (v) => {
        looks.setVibe(v, false);
        tour.vibeChanged();
      },
      captureSun: (meta) => weather.sunFor(meta),
      looksChanged: () => looks.update(),
      activity,
      onError: (err) => handleError(err),
    },
    tourPanel,
  );
  looks.setResolver((meta) => tour.resolveLook(meta));
  void tour.refreshRoutes();

  // Dev-only handle for debugging and browser-driven checks (absent from production builds).
  if (import.meta.env.DEV)
    Object.assign(window, { __chronos: { viewer, timeTravel, depth, weather, looks, tour } });

  // ---------- URL hash (reload restores the pano and view) ----------
  let hashTimer = 0;
  function writeHash(): void {
    clearTimeout(hashTimer);
    hashTimer = window.setTimeout(() => {
      const cur = store.get().current;
      if (!cur) return;
      const v = viewer.getView();
      const p = new URLSearchParams({
        src: store.get().source,
        pano: cur.panoId,
        yaw: v.yaw.toFixed(1),
        pitch: v.pitch.toFixed(1),
        fov: v.fov.toFixed(0),
      });
      history.replaceState(null, '', `#${p}`);
    }, 300);
  }

  viewer.onViewChange((v) => {
    map.setView(v.yaw, v.hfov);
    writeHash();
  });

  // ---------- loading ----------
  let loadCtl: AbortController | null = null;
  /** Numbers each load, so an aborted one only clears its own activity entries. */
  let loadSeq = 0;

  function handleError(err: unknown): void {
    if (err instanceof MissingTokenError) showSetupBanner(appRoot, err.message);
    toast(describeError(err));
  }

  // ---------- walking ----------
  // A step is "busy" from its start until the new pano's arrows are shown. Step keys pressed
  // meanwhile are queued, so holding ↑ walks continuously instead of cutting steps short.
  let stepping = false;
  /** Also tells the depth provider, which holds backend jobs (same GPU) until we stop. */
  function setStepping(on: boolean): void {
    stepping = on;
    depth.setWalking(on);
  }
  let pendingStep: { backwards: boolean; fromRepeat: boolean } | null = null;

  viewer.onStep(
    (backwards, repeat) => {
      if (stepping) {
        pendingStep = { backwards, fromRepeat: repeat };
        return;
      }
      const link = viewer.pickLink(backwards);
      if (link) void walkTo(link.panoId);
    },
    // Key released: drop steps queued by auto-repeat (a single tap still goes through).
    () => {
      if (pendingStep?.fromRepeat) pendingStep = null;
    },
  );

  function walkTo(panoId: string): Promise<void> {
    return loadPano(sources[store.get().source], panoId, { kind: 'walk' });
  }

  /** Next step: a queued one, or keep going while a walk key is still held. */
  function continuePendingStep(): void {
    const step = pendingStep;
    pendingStep = null;
    const backwards = step ? step.backwards : viewer.walkKeyHeld;
    const link = backwards === null ? null : viewer.pickLink(backwards);
    if (link) void walkTo(link.panoId);
  }

  // While a walk key is held, the pano after the current step is fetched and decoded during
  // the step, so the next step starts the moment this one arrives (no pause at each pano).
  let prepared: { panoId: string; bitmap: Promise<ImageBitmap | null> } | null = null;
  /** Recently visited panos, newest first (styled ones lend their looks to neighbours). */
  let visited: string[] = [];

  function prepareNext(source: PanoSource, links: PanoLink[]): void {
    const backwards = viewer.walkKeyHeld;
    if (backwards === null) return;
    const next = pickLinkFrom(links, viewer.getView().yaw, backwards);
    if (!next || prepared?.panoId === next.panoId) return;
    dropPrepared();
    source.getMetadata(next.panoId).catch(() => undefined);
    prepared = {
      panoId: next.panoId,
      bitmap: source
        .getEquirect(next.panoId, {
          size: source.hasPreview ? 'preview' : 'full',
          maxWidth: viewer.maxTextureWidth,
        })
        .catch(() => null),
    };
  }

  function takePrepared(panoId: string): Promise<ImageBitmap | null> | null {
    if (prepared?.panoId !== panoId) return null;
    const p = prepared.bitmap;
    prepared = null;
    return p;
  }

  function dropPrepared(): void {
    if (!prepared) return;
    void prepared.bitmap.then((b) => b?.close());
    prepared = null;
  }

  async function loadPano(
    source: PanoSource,
    panoId: string,
    opts: { view?: HashState; kind?: 'walk' | 'year' } = {},
  ): Promise<void> {
    loadCtl?.abort();
    const ctl = new AbortController();
    loadCtl = ctl;
    const { signal } = ctl;
    const prev = store.get().current;
    setStepping(opts.kind === 'walk');
    const seq = ++loadSeq;
    activity.set(`pano:${seq}`, 'Loading panorama');
    if (opts.kind !== 'year') timeTravel.onLeave();
    try {
      const meta = await source.getMetadata(panoId, signal);
      const size = source.hasPreview ? 'preview' : 'full';
      // With a look chosen, a stored look for this pano replaces the photo (also mid-walk).
      const load = (): Promise<ImageBitmap> =>
        source.getEquirect(panoId, { size, signal, maxWidth: viewer.maxTextureWidth });
      const ready = takePrepared(panoId);
      const [photo, look] = await Promise.all([
        ready ? ready.then((b) => b ?? load()) : load(),
        looks.bitmapFor(meta, signal),
      ]);
      activity.end(`pano:${seq}`);
      if (signal.aborted) {
        look?.bitmap.close();
        return photo.close();
      }
      // The look is drawn over the photo (detail, strength and effects need both).
      const preview = photo;
      // Colours are only matched photo→photo or look→look; a style change is meant to show.
      const sameKind = !!prev && looks.isShowingLook(prev.panoId) === !!look;
      looks.noteShown(panoId, look?.key ?? null);

      viewer.setLinks([], () => undefined);
      info.setDepth(...depthLabel(depth.state(panoId)));
      // Year-aligned orientation (0 unless this pano's sequence was aligned in Stage 2).
      const pose = { ...meta, yawOffsetDeg: timeTravel.yawOffsetFor(meta) };
      let arrived: Promise<void>;
      if (!prev) {
        viewer.showPano(panoId, preview, pose, depth.get(panoId), look?.bitmap);
        map.setPosition(meta);
        arrived = Promise.resolve();
      } else {
        const e = toEnu(prev, meta);
        const near = Math.hypot(e.x, e.y) <= MAX_WALK_M;
        const walking = opts.kind !== undefined && near;
        // Viewer world frame: x east, z south.
        arrived = viewer.transitionTo(panoId, preview, pose, {
          transition: !walking
            ? crossfadeTransition
            : opts.kind === 'year'
              ? yearSwitchTransition
              : walkChoice.transition,
          offset: walking ? [e.x, 0, -e.y] : [0, 0, 0],
          depth: depth.get(panoId),
          look: look?.bitmap,
          matchColour: walking && opts.kind === 'walk' && sameKind,
          onProgress: walking ? (f) => map.setMarker(lerpLatLng(prev, meta, f)) : undefined,
        });
        if (!walking) map.setPosition(meta);
        void arrived.then(() => {
          if (!signal.aborted) map.setPosition(meta);
        });
        if (walking)
          console.debug('[walk]', viewer.lastWarp, `${Math.hypot(e.x, e.y).toFixed(1)} m`);
      }
      ensureDepth(source, panoId);
      showNadir(panoId);

      // Links can need a neighbourhood query: fetch them without delaying the image, and
      // show the arrows once we have arrived.
      const links = activity.track(
        `links:${seq}`,
        'Finding nearby panoramas',
        source.getLinks(panoId, signal),
      );
      if (opts.kind === 'walk') {
        // Mid-step: get the following pano's image and depth ready, so the next step can
        // start the moment this one arrives and still use the depth warp.
        void links
          .then((l) => {
            prepareNext(source, l);
            if (prepared) ensureDepth(source, prepared.panoId);
          })
          .catch(() => {});
      }
      Promise.all([links, arrived])
        .then(([links]) => {
          if (signal.aborted) return;
          viewer.setLinks(links, (link) => void walkTo(link.panoId));
          store.set({ current: { ...meta, links } });
          if (source.hasPreview) {
            // Warm the neighbours (metadata is already cached from the area query).
            for (const link of links) {
              source.getEquirectBlob(link.panoId, { size: 'preview' }).catch(() => undefined);
            }
          }
          setStepping(false);
          prefetchDepth(source, links);
          void timeTravel.onArrive({ ...meta, links }, opts.kind === 'year' ? 'year' : 'other');
          tour.onArrive(meta);
          visited = [meta.panoId, ...visited.filter((id) => id !== meta.panoId)].slice(0, 8);
          looks.onArrive({ ...meta, links });
          ensureNadir({ ...meta, links });
          continuePendingStep();
        })
        .catch((err: unknown) => {
          setStepping(false);
          if (!isAbortError(err) && !signal.aborted) handleError(err);
        });

      // First pano: look along the capture direction (or the restored view). Walking keeps world yaw.
      if (opts.view) {
        const v = opts.view;
        viewer.setView({ yaw: v.yaw ?? meta.heading, pitch: v.pitch ?? 0, fov: v.fov });
      } else if (!prev) viewer.setView({ yaw: meta.heading, pitch: 0 });
      if (store.get().current?.panoId !== meta.panoId) store.set({ current: meta });
      info.show(meta);
      weather.show(meta);
      void looks.onShow(meta);
      renderAttribution(footer, meta, compareMeta);
      updateExport();
      writeHash();

      if (source.hasPreview) {
        // Sharpen only once we stand still: uploading an 8K texture mid-step would stutter,
        // and while walking continuously the next step aborts this before it downloads.
        // With a look it sharpens too: the look takes its fine detail from the photo.
        await arrived;
        await sleep(FULL_RES_DELAY_MS, signal);
        const full = await activity.track(
          `sharpen:${seq}`,
          'Loading full resolution',
          source.getEquirect(panoId, { size: 'full', signal, maxWidth: viewer.maxTextureWidth }),
        );
        if (signal.aborted) return full.close();
        viewer.updateTexture(panoId, full);
      }
    } catch (err) {
      activity.end(`pano:${seq}`);
      if (isAbortError(err) || signal.aborted) return;
      setStepping(false);
      handleError(err);
    }
  }

  async function loadNear(p: LatLng, radiusM: number): Promise<boolean> {
    const source = sources[store.get().source];
    try {
      const ref = await source.findNearest(p.lat, p.lng, radiusM);
      if (!ref) {
        const hint =
          source.name === 'local'
            ? `No exported panos within ${Math.round(radiusM)} m (amber dots on the map).`
            : `No 360° panos within ${Math.round(radiusM)} m. Green lines show Mapillary 360° coverage.`;
        throw new NoImageryError(hint);
      }
      await loadPano(source, ref.panoId);
      return true;
    } catch (err) {
      if (!isAbortError(err)) handleError(err);
      return false;
    }
  }

  // ---------- sources ----------
  async function refreshLocal(): Promise<void> {
    try {
      const list = await local.refresh();
      map.setLocalPanos(list);
      toolbar.setSourceOption(
        'local',
        list.length > 0,
        `Local (${list.length})`,
        list.length ? '' : 'No exported panos yet: use Export on a Mapillary pano.',
      );
    } catch (err) {
      toolbar.setSourceOption('local', false, 'Local (unavailable)', describeError(err).text);
    }
  }

  async function switchSource(name: SourceName): Promise<void> {
    const source = sources[name];
    const avail = await source.availability();
    if (!avail.ok) {
      toast({ kind: 'info', text: avail.reason ?? `${source.label} is unavailable.` });
      toolbar.setSource(store.get().source);
      return;
    }
    store.set({ source: name });
    toolbar.setSource(name);
    map.showSource(name);
    updateExport();
    const here = store.get().current ?? config.start;
    if (name === 'local') {
      await refreshLocal();
      // Nearest exported pano to where we are, however far.
      const ref = await local.findNearest(here.lat, here.lng, Infinity);
      if (ref) await loadPano(local, ref.panoId);
    } else {
      await loadNear(here, 50);
    }
  }

  // ---------- export ----------
  function updateExport(): void {
    const cur = store.get().current;
    if (!cur) toolbar.setExport({ enabled: false, title: 'Load a pano first' });
    else if (cur.source === 'local')
      toolbar.setExport({ enabled: false, title: 'Already stored locally' });
    else toolbar.setExport({ enabled: true, title: `Save to data/panos/${cur.panoId}/` });
  }

  async function exportCurrent(): Promise<void> {
    const cur = store.get().current;
    if (!cur || cur.source === 'local') return;
    toolbar.setExport({ enabled: false, title: '', busy: true });
    try {
      const res = await activity.track(
        'export',
        'Exporting',
        sources[cur.source]
          .getEquirectBlob(cur.panoId, { size: 'full' })
          .then((blob) => exportPano({ ...cur, timeCorrection: weather.correctionFor(cur) }, blob)),
      );
      toast(
        res.mode === 'disk'
          ? `Saved to ${res.location}`
          : `Dev server not available: downloaded to ${res.location}`,
      );
      await refreshLocal();
    } catch (err) {
      handleError(err);
    } finally {
      updateExport();
    }
  }

  // ---------- backend status (fails soft) ----------
  async function pollBackend(): Promise<boolean> {
    try {
      const h = await backend.health();
      toolbar.setBackend(true, h.device);
      looks.setOnline(h.features?.looks === true);
      looks.setHosted(h.features?.hostedLooks !== false, h.quota);
      tour.setOnline(h.features?.tours === true);
      if (!backendOnline) {
        backendOnline = true;
        // Back online: retry depth for where we are.
        depth.resetFailures();
        const cur = store.get().current;
        if (cur) {
          ensureDepth(sources[store.get().source], cur.panoId);
          prefetchDepth(sources[store.get().source], cur.links);
        }
      }
      return true;
    } catch {
      toolbar.setBackend(false, '');
      backendOnline = false;
      looks.setOnline(false);
      tour.setOnline(false);
      return false;
    }
  }
  // Poll less often while offline (each failed probe also logs a console error).
  async function pollLoop(): Promise<void> {
    const online = await pollBackend();
    setTimeout(() => void pollLoop(), online ? HEALTH_POLL_MS : HEALTH_POLL_MS * 4);
  }
  void pollLoop();

  // ---------- startup ----------
  updateExport();
  const mly = await sources.mapillary.availability();
  toolbar.setSourceOption('mapillary', mly.ok, 'Mapillary', mly.reason);
  await refreshLocal();
  if (!mly.ok) showSetupBanner(appRoot, mly.reason ?? 'No Mapillary token.');

  const hash = readHash();
  let startSource: SourceName = hash.source ?? 'mapillary';
  if (startSource === 'mapillary' && !mly.ok) startSource = 'local';
  if (!(await sources[startSource].availability()).ok) return; // nothing to show yet; banner explains
  store.set({ source: startSource });
  toolbar.setSource(startSource);
  map.showSource(startSource);

  if (hash.pano) await loadPano(sources[startSource], hash.pano, { view: hash });
  else if (startSource === 'mapillary') await loadNear(config.start, 60);
  else {
    const ref = await local.findNearest(config.start.lat, config.start.lng, Infinity);
    if (ref) await loadPano(local, ref.panoId);
  }
}
