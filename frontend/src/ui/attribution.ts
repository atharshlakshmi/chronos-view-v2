import type { PanoMetadata } from '../core/types';

const MAP_CREDIT = 'Map: © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap';

/**
 * Always-visible footer: the creator and licence of every pano on screen (two while comparing
 * years), plus map credits.
 */
export function renderAttribution(
  el: HTMLElement,
  meta: PanoMetadata | null,
  compare: PanoMetadata | null = null,
): void {
  let imagery = meta
    ? `Imagery: ${meta.attribution}`
    : 'Imagery: © Mapillary contributors, CC-BY-SA 4.0';
  if (meta && compare && compare.attribution !== meta.attribution)
    imagery += ` and ${compare.attribution}`;
  el.textContent = `${imagery} · ${MAP_CREDIT}`;
}
