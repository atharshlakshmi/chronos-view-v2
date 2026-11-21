import { fetchHealth } from './backend/client';
import { loadConfig } from './core/config';
import { MissingTokenError, NoImageryError } from './core/errors';
import type { LatLng } from './core/geo';
import { isAbortError } from './core/http';
import { Store } from './core/state';
import type { PanoMetadata, SourceName } from './core/types';
import { MapView } from './map/MapView';
import { exportPano } from './sources/exportPano';
import { LocalPanoSource } from './sources/LocalPanoSource';
import { MapillaryPanoSource } from './sources/MapillaryPanoSource';
import type { PanoSource } from './sources/PanoSource';
import { renderAttribution } from './ui/attribution';
import { describeError } from './ui/errorMessages';
import { InfoPanel } from './ui/infoPanel';
import { showSetupBanner } from './ui/setupBanner';
import { toast } from './ui/toasts';
import { Toolbar } from './ui/toolbar';
import { PanoViewer } from './viewer/PanoViewer';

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

  const viewer = new PanoViewer(viewerPane);
  const info = new InfoPanel(viewerPane);
  renderAttribution(footer, null);

  const map = new MapView(mapPane, {
    start: config.start,
    mapillaryToken: config.mapillaryToken,
    onClick: (p, zoom) => void loadNear(p, radiusForZoom(zoom, p.lat)),
  });
  new ResizeObserver(() => map.resize()).observe(mapPane);

  const toolbar = new Toolbar(el<HTMLElement>('#toolbar'), {
    onSourceChange: (s) => void switchSource(s),
    onExport: () => void exportCurrent(),
  });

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

  function handleError(err: unknown): void {
    if (err instanceof MissingTokenError) showSetupBanner(mapPane, err.message);
    toast(describeError(err));
  }

  async function loadPano(source: PanoSource, panoId: string, view?: HashState): Promise<void> {
    loadCtl?.abort();
    const ctl = new AbortController();
    loadCtl = ctl;
    const { signal } = ctl;
    const first = !store.get().current;
    if (!first) info.setStage('loading');
    try {
      const meta = await source.getMetadata(panoId, signal);
      const size = source.hasPreview ? 'preview' : 'full';
      const preview = await source.getEquirect(panoId, {
        size,
        signal,
        maxWidth: viewer.maxTextureWidth,
      });
      if (signal.aborted) return preview.close();

      viewer.setPano(preview, meta);
      viewer.setLinks([], () => undefined);
      // Links can need a neighbourhood query: fetch them without delaying the image.
      source
        .getLinks(panoId, signal)
        .then((links) => {
          if (signal.aborted) return;
          viewer.setLinks(links, (link) => void loadPano(source, link.panoId));
          store.set({ current: { ...meta, links } });
          // Warm the neighbours (metadata is already cached from the area query).
          if (source.hasPreview) {
            for (const link of links) {
              source.getEquirectBlob(link.panoId, { size: 'preview' }).catch(() => undefined);
            }
          }
        })
        .catch((err: unknown) => {
          if (!isAbortError(err) && !signal.aborted) handleError(err);
        });
      // First pano: look along the capture direction (or the restored view). Walking keeps world yaw.
      if (view)
        viewer.setView({ yaw: view.yaw ?? meta.heading, pitch: view.pitch ?? 0, fov: view.fov });
      else if (first) viewer.setView({ yaw: meta.heading, pitch: 0 });
      map.setPosition(meta);
      if (store.get().current?.panoId !== meta.panoId) store.set({ current: meta });
      info.show(meta, source.hasPreview ? 'preview' : 'full');
      renderAttribution(footer, meta);
      updateExport();
      writeHash();

      if (source.hasPreview) {
        const full = await source.getEquirect(panoId, {
          size: 'full',
          signal,
          maxWidth: viewer.maxTextureWidth,
        });
        if (signal.aborted) return full.close();
        viewer.setPano(full, meta);
        info.setStage('full');
      }
    } catch (err) {
      if (isAbortError(err) || signal.aborted) return;
      info.setStage('error');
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
      const blob = await sources[cur.source].getEquirectBlob(cur.panoId, { size: 'full' });
      const res = await exportPano(cur, blob);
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
      const h = await fetchHealth(config.backendUrl);
      toolbar.setBackend(true, h.device);
      return true;
    } catch {
      toolbar.setBackend(false, '');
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
  if (!mly.ok) showSetupBanner(mapPane, mly.reason ?? 'No Mapillary token.');

  const hash = readHash();
  let startSource: SourceName = hash.source ?? 'mapillary';
  if (startSource === 'mapillary' && !mly.ok) startSource = 'local';
  if (!(await sources[startSource].availability()).ok) return; // nothing to show yet; banner explains
  store.set({ source: startSource });
  toolbar.setSource(startSource);
  map.showSource(startSource);

  if (hash.pano) await loadPano(sources[startSource], hash.pano, hash);
  else if (startSource === 'mapillary') await loadNear(config.start, 60);
  else {
    const ref = await local.findNearest(config.start.lat, config.start.lng, Infinity);
    if (ref) await loadPano(local, ref.panoId);
  }
}
