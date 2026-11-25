import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
} from 'maplibre-gl';
// MapLibre 6 locates its worker relative to import.meta.url, which Vite's dep pre-bundling
// breaks; hand it an explicit, Vite-managed URL (works in dev and production builds).
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { FeatureCollection } from 'geojson';
import type { LatLng } from '../core/geo';
import type { HistoricalCapture, SourceName } from '../core/types';
import { yearCountCells, type CapturePoint } from './multiYear';
import { TILES_URL } from '../sources/mapillaryApi';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const MAPILLARY_ATTRIBUTION =
  '<a href="https://www.mapillary.com" target="_blank">© Mapillary</a> (CC-BY-SA 4.0)';

setWorkerUrl(workerUrl);

const COVERAGE_COLOR = '#3ddc84';
/** Spots with more capture years get stronger violet/pink (Stage 2 time travel). */
const YEAR_COLORS: [number, string][] = [
  [2, '#a78bfa'],
  [4, '#8b5cf6'],
  [6, '#ec4899'],
];
const YEAR_CELLS_MIN_ZOOM = 15;
const LOCAL_COLOR = '#fbbf24';
const ROUTE_COLOR = '#f4b740';

/** A tour stop on the map: pending (no look yet), working, ready, or failed. */
export interface RouteStop extends LatLng {
  status: 'pending' | 'working' | 'ready' | 'failed';
}

export interface MapViewOptions {
  start: LatLng;
  zoom?: number;
  mapillaryToken: string | null;
  onClick: (p: LatLng, zoom: number) => void;
}

/** MapLibre map: coverage layer, click-to-load, position marker with heading cone. */
export class MapView {
  readonly map: MapLibreMap;
  private readonly marker: Marker;
  private readonly cone: SVGPathElement;
  private hasPano = false;
  private source: SourceName = 'mapillary';
  private localPoints: LatLng[] = [];
  private yearCellsTimer = 0;
  private route: RouteStop[] = [];

  constructor(
    container: HTMLElement,
    private readonly opts: MapViewOptions,
  ) {
    this.map = new MapLibreMap({
      container,
      style: STYLE_URL,
      center: [opts.start.lng, opts.start.lat],
      zoom: opts.zoom ?? 17,
      // OpenFreeMap/OSM credits come from the tile source's TileJSON; Mapillary's from our source.
      // Compact: the full credits are always in the page footer.
      attributionControl: { compact: true },
    });
    this.map.addControl(new NavigationControl({ showCompass: true }), 'bottom-right');

    const el = document.createElement('div');
    el.className = 'pano-marker';
    el.innerHTML =
      '<svg viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">' +
      '<path class="pano-marker__cone"/><circle cx="60" cy="60" r="7" class="pano-marker__dot"/></svg>';
    this.cone = el.querySelector('path')!;
    this.marker = new Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' });
    this.setCone(90);

    this.map.on('load', () => this.addLayers());
    // Recount capture years once tiles for the new view have loaded.
    this.map.on('idle', () => this.scheduleYearCells());
    this.addLegend(container);
    this.map.on('click', (e) =>
      opts.onClick({ lat: e.lngLat.lat, lng: e.lngLat.lng }, this.map.getZoom()),
    );
  }

  private addLayers(): void {
    if (this.opts.mapillaryToken) {
      this.map.addSource('mapillary', {
        type: 'vector',
        tiles: [`${TILES_URL}?access_token=${encodeURIComponent(this.opts.mapillaryToken)}`],
        minzoom: 6,
        maxzoom: 14,
        attribution: MAPILLARY_ATTRIBUTION,
      });
      // Only 360° captures (is_pano) are shown: they are the only ones we can display.
      this.map.addLayer({
        id: 'mly-sequences',
        type: 'line',
        source: 'mapillary',
        'source-layer': 'sequence',
        minzoom: 10,
        filter: ['==', ['get', 'is_pano'], true],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': COVERAGE_COLOR,
          'line-opacity': 0.7,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 14, 1.5, 18, 4],
        },
      });
      this.map.addLayer({
        id: 'mly-images',
        type: 'circle',
        source: 'mapillary',
        'source-layer': 'image',
        minzoom: 16.5,
        filter: ['==', ['get', 'is_pano'], true],
        paint: {
          'circle-radius': 3,
          'circle-color': COVERAGE_COLOR,
          'circle-stroke-color': '#0f1115',
          'circle-stroke-width': 1,
        },
      });
    }
    this.map.addSource('year-cells', { type: 'geojson', data: toGeoJson([]) });
    this.map.addLayer({
      id: 'year-cells',
      type: 'circle',
      source: 'year-cells',
      minzoom: YEAR_CELLS_MIN_ZOOM,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 2.5, 17, 4.5, 19, 8],
        'circle-color': [
          'step',
          ['get', 'years'],
          YEAR_COLORS[0]![1],
          YEAR_COLORS[1]![0],
          YEAR_COLORS[1]![1],
          YEAR_COLORS[2]![0],
          YEAR_COLORS[2]![1],
        ],
        'circle-opacity': 0.9,
        'circle-stroke-color': '#0f1115',
        'circle-stroke-width': 0.8,
      },
    });
    this.map.addSource('spot-captures', { type: 'geojson', data: toGeoJson([]) });
    this.map.addLayer({
      id: 'spot-captures',
      type: 'circle',
      source: 'spot-captures',
      paint: {
        'circle-radius': ['case', ['get', 'current'], 6, 4.5],
        'circle-color': ['case', ['get', 'current'], COVERAGE_COLOR, '#ffffff'],
        'circle-stroke-color': '#0f1115',
        'circle-stroke-width': 1.5,
      },
    });
    this.map.addLayer({
      id: 'spot-captures-label',
      type: 'symbol',
      source: 'spot-captures',
      layout: {
        'text-field': ['to-string', ['get', 'year']],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-offset': [0, -1.2],
        'text-allow-overlap': false,
      },
      paint: { 'text-color': '#e6e8ec', 'text-halo-color': '#0f1115', 'text-halo-width': 1.5 },
    });
    this.map.addSource('local-panos', { type: 'geojson', data: toGeoJson(this.localPoints) });
    this.map.addLayer({
      id: 'local-panos',
      type: 'circle',
      source: 'local-panos',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3, 18, 7],
        'circle-color': LOCAL_COLOR,
        'circle-stroke-color': '#0f1115',
        'circle-stroke-width': 1.5,
      },
    });
    this.map.addSource('route', { type: 'geojson', data: routeGeoJson(this.route) });
    this.map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route',
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ROUTE_COLOR, 'line-width': 3, 'line-opacity': 0.75 },
    });
    this.map.addLayer({
      id: 'route-stops',
      type: 'circle',
      source: 'route',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 19, 7],
        'circle-color': [
          'match',
          ['get', 'status'],
          'ready',
          ROUTE_COLOR,
          'working',
          '#ffffff',
          'failed',
          '#f87171',
          '#3a3f4b',
        ],
        'circle-stroke-color': ROUTE_COLOR,
        'circle-stroke-width': ['match', ['get', 'status'], 'working', 3, 1.5],
      },
    });
    this.applyVisibility();
  }

  /** The tour route (line + stops coloured by look status); [] hides it. */
  setRoute(stops: RouteStop[]): void {
    this.route = stops;
    (this.map.getSource('route') as GeoJSONSource | undefined)?.setData(routeGeoJson(stops));
  }

  /** Centre the map on a place (search result). */
  flyTo(p: LatLng, zoom = 16): void {
    this.map.flyTo({ center: [p.lng, p.lat], zoom, duration: 1200 });
  }

  /** Show the coverage that matches the active source. */
  showSource(source: SourceName): void {
    this.source = source;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    if (!this.map.isStyleLoaded()) return;
    const mly = this.source === 'mapillary' ? 'visible' : 'none';
    for (const id of ['mly-sequences', 'mly-images', 'year-cells']) {
      if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', mly);
    }
    if (this.map.getLayer('local-panos')) {
      this.map.setLayoutProperty(
        'local-panos',
        'visibility',
        this.source === 'local' ? 'visible' : 'none',
      );
    }
  }

  setLocalPanos(points: LatLng[]): void {
    this.localPoints = points;
    (this.map.getSource('local-panos') as GeoJSONSource | undefined)?.setData(toGeoJson(points));
  }

  /** Year-labelled dots for each capture year at the current spot. */
  setSpotCaptures(captures: HistoricalCapture[], currentId: string): void {
    const fc: FeatureCollection = {
      type: 'FeatureCollection',
      features: captures.map((c) => ({
        type: 'Feature',
        properties: { year: c.year, current: c.panoId === currentId },
        geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
      })),
    };
    (this.map.getSource('spot-captures') as GeoJSONSource | undefined)?.setData(fc);
  }

  private scheduleYearCells(): void {
    clearTimeout(this.yearCellsTimer);
    this.yearCellsTimer = window.setTimeout(() => this.updateYearCells(), 120);
  }

  /** Count capture years per ~10 m cell from the Mapillary tiles already loaded for this view. */
  private updateYearCells(): void {
    const src = this.map.getSource('year-cells') as GeoJSONSource | undefined;
    if (!src || !this.map.getSource('mapillary')) return;
    if (this.map.getZoom() < YEAR_CELLS_MIN_ZOOM) return;
    const bounds = this.map.getBounds();
    const points: CapturePoint[] = [];
    // Vector-tile ids are unsafe (> 2^53); we only use positions and capture times here.
    for (const f of this.map.querySourceFeatures('mapillary', {
      sourceLayer: 'image',
      filter: ['==', ['get', 'is_pano'], true],
    })) {
      if (f.geometry.type !== 'Point') continue;
      const [lng, lat] = f.geometry.coordinates as [number, number];
      if (!bounds.contains([lng, lat])) continue;
      const t = Number(f.properties.captured_at);
      if (Number.isFinite(t)) points.push({ lat, lng, year: new Date(t).getUTCFullYear() });
    }
    const center = this.map.getCenter();
    const cells = yearCountCells(points, { lat: center.lat, lng: center.lng }).filter(
      (c) => c.yearCount >= 2,
    );
    src.setData({
      type: 'FeatureCollection',
      features: cells.map((c) => ({
        type: 'Feature',
        properties: { years: c.yearCount },
        geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
      })),
    });
  }

  private addLegend(container: HTMLElement): void {
    const el = document.createElement('div');
    el.className = 'map-legend';
    el.innerHTML =
      '<span>Years at a spot</span>' +
      YEAR_COLORS.map(
        ([n, color], i) =>
          `<span class="map-legend__item"><i style="background:${color}"></i>${
            i < YEAR_COLORS.length - 1 ? `${n}–${YEAR_COLORS[i + 1]![0] - 1}` : `${n}+`
          }</span>`,
      ).join('');
    container.appendChild(el);
  }

  /** Move the marker only (cheap; called every frame while walking). */
  setMarker(p: LatLng): void {
    this.marker.setLngLat([p.lng, p.lat]);
    if (!this.hasPano) {
      this.marker.addTo(this.map);
      this.hasPano = true;
    }
  }

  /** Move the marker; recentre only if the pano left the visible area. */
  setPosition(p: LatLng): void {
    this.setMarker(p);
    if (!this.map.getBounds().contains([p.lng, p.lat])) {
      this.map.easeTo({ center: [p.lng, p.lat], duration: 600 });
    }
  }

  /** Heading cone follows the viewer: yaw and horizontal FOV in degrees. */
  setView(yaw: number, hfov: number): void {
    this.marker.setRotation(yaw);
    this.setCone(hfov);
  }

  private setCone(hfov: number): void {
    const r = 56;
    const half = (Math.min(hfov, 170) / 2) * (Math.PI / 180);
    const x1 = 60 - r * Math.sin(half);
    const x2 = 60 + r * Math.sin(half);
    const y = 60 - r * Math.cos(half);
    this.cone.setAttribute(
      'd',
      `M60 60 L${x1.toFixed(1)} ${y.toFixed(1)} A${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y.toFixed(1)} Z`,
    );
  }

  resize(): void {
    this.map.resize();
  }
}

function toGeoJson(points: LatLng[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: points.map((p) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    })),
  };
}

function routeGeoJson(stops: RouteStop[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [
      ...(stops.length > 1
        ? [
            {
              type: 'Feature' as const,
              properties: {},
              geometry: {
                type: 'LineString' as const,
                coordinates: stops.map((s) => [s.lng, s.lat]),
              },
            },
          ]
        : []),
      ...stops.map((s, i) => ({
        type: 'Feature' as const,
        properties: { status: s.status, n: i + 1 },
        geometry: { type: 'Point' as const, coordinates: [s.lng, s.lat] },
      })),
    ],
  };
}
