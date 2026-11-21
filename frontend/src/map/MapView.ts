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
import type { SourceName } from '../core/types';
import { TILES_URL } from '../sources/mapillaryApi';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const MAPILLARY_ATTRIBUTION =
  '<a href="https://www.mapillary.com" target="_blank">© Mapillary</a> (CC-BY-SA 4.0)';

setWorkerUrl(workerUrl);

const COVERAGE_COLOR = '#3ddc84';
const LOCAL_COLOR = '#fbbf24';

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
      attributionControl: { compact: false },
    });
    this.map.addControl(new NavigationControl({ showCompass: true }), 'top-right');

    const el = document.createElement('div');
    el.className = 'pano-marker';
    el.innerHTML =
      '<svg viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">' +
      '<path class="pano-marker__cone"/><circle cx="60" cy="60" r="7" class="pano-marker__dot"/></svg>';
    this.cone = el.querySelector('path')!;
    this.marker = new Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' });
    this.setCone(90);

    this.map.on('load', () => this.addLayers());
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
    this.applyVisibility();
  }

  /** Show the coverage that matches the active source. */
  showSource(source: SourceName): void {
    this.source = source;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    if (!this.map.isStyleLoaded()) return;
    const mly = this.source === 'mapillary' ? 'visible' : 'none';
    for (const id of ['mly-sequences', 'mly-images']) {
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
