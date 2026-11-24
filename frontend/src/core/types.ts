/** Shared types (see PLAN.md §1.3). */

export type SourceName = 'mapillary' | 'local';

export interface PanoRef {
  panoId: string;
  source: SourceName;
  lat: number;
  lng: number;
}

export type LinkKind = 'sequence-prev' | 'sequence-next' | 'nearby';

export interface PanoLink {
  panoId: string;
  /** Compass bearing from this pano to the linked one, degrees. */
  heading: number;
  distanceM: number;
  kind: LinkKind;
}

export interface PanoPose {
  lat: number;
  lng: number;
  altitude?: number;
  /** Mapillary computed_rotation (axis-angle, radians), kept as-is for Stage 4. */
  rotation?: [number, number, number];
}

export interface PanoMetadata {
  panoId: string;
  source: SourceName;
  lat: number;
  lng: number;
  /** Degrees clockwise from north at the image centre column (u = 0.5). */
  heading: number;
  /** ISO 8601, as reported by the source (Mapillary: may be local time labelled UTC). */
  capturedAt: string;
  sequenceId?: string;
  creator?: string;
  width?: number;
  height?: number;
  links: PanoLink[];
  /** Always displayed, e.g. "© kino / Mapillary, CC-BY-SA 4.0". */
  attribution: string;
  license: string;
  pose?: PanoPose;
  /** Link to the original on the source's website. */
  sourceUrl?: string;
  /** Stage 3: fix for a mislabelled capturedAt, saved by Export into meta.json. */
  timeCorrection?: TimeCorrection;
}

/**
 * Hours to add to `capturedAt` to get the true UTC instant. Some cameras store local time
 * labelled as UTC, so the fix is minus the local UTC offset (e.g. −3 in a Helsinki summer).
 */
export interface TimeCorrection {
  hours: number;
  /** 'sun': chosen by matching the visible sun; 'manual': picked by the user. */
  method: 'sun' | 'manual';
}

export interface ViewState {
  /** Compass yaw of the view centre, degrees. */
  yaw: number;
  /** Degrees above the horizon. */
  pitch: number;
  /** Vertical field of view, degrees. */
  fov: number;
  /** Horizontal field of view, degrees (derived from fov and aspect). */
  hfov: number;
}

/** One capture year at the current spot (Stage 2 time travel). */
export interface HistoricalCapture {
  panoId: string;
  year: number;
  capturedAt: string;
  lat: number;
  lng: number;
  /** Distance from the spot's anchor pano, metres. */
  distanceM: number;
  sequenceId?: string;
  creator?: string;
  isCurrent: boolean;
}
