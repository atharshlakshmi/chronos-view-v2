import type { PanoMetadata } from '../core/types';

const MAP_CREDIT = 'Map: © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap';

/** Always-visible footer: the current pano's creator and licence, plus map credits. */
export function renderAttribution(el: HTMLElement, meta: PanoMetadata | null): void {
  const imagery = meta
    ? `Imagery: ${meta.attribution}`
    : 'Imagery: © Mapillary contributors, CC-BY-SA 4.0';
  el.textContent = `${imagery} · ${MAP_CREDIT}`;
}
