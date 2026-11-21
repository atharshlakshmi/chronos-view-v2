/** Shared types. Interfaces are filled in from Stage 1 (see PLAN.md §1.3). */

export type SourceName = 'mapillary' | 'local';

export interface PanoRef {
  panoId: string;
  source: SourceName;
  lat: number;
  lng: number;
}
