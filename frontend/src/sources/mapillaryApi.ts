/** Mapillary Graph API v4: field list and mapping to our PanoMetadata. */
import type { LatLng } from '../core/geo';
import type { PanoLink, PanoMetadata } from '../core/types';

export const GRAPH_URL = 'https://graph.mapillary.com';
export const TILES_URL = 'https://tiles.mapillary.com/maps/vtp/mly1_public/2/{z}/{x}/{y}';
export const LICENSE = 'CC-BY-SA 4.0';

export const IMAGE_FIELDS = [
  'id',
  'geometry',
  'computed_geometry',
  'captured_at',
  'compass_angle',
  'computed_compass_angle',
  'computed_rotation',
  'computed_altitude',
  'sequence',
  'camera_type',
  'width',
  'height',
  'creator',
  'thumb_2048_url',
  'thumb_original_url',
  'is_pano',
].join(',');

interface Point {
  type: 'Point';
  coordinates: [number, number];
}

/** Raw Graph API image. Ids are strings here (vector-tile ids are not safe; see SPIKE_RESULTS.md). */
export interface MlyImage {
  id: string;
  geometry?: Point;
  computed_geometry?: Point;
  captured_at?: number;
  compass_angle?: number;
  computed_compass_angle?: number;
  computed_rotation?: [number, number, number];
  computed_altitude?: number;
  sequence?: string;
  camera_type?: string;
  width?: number;
  height?: number;
  creator?: { username?: string; id?: string };
  thumb_2048_url?: string;
  thumb_original_url?: string;
  is_pano?: boolean;
}

/** SfM-refined position when available. */
export function positionOf(img: MlyImage): LatLng | null {
  const g = img.computed_geometry ?? img.geometry;
  return g ? { lat: g.coordinates[1], lng: g.coordinates[0] } : null;
}

export function headingOf(img: MlyImage): number {
  return img.computed_compass_angle ?? img.compass_angle ?? 0;
}

/** A 360° pano we can display: flagged pano, 2:1 equirect, has imagery and a position. */
export function isUsablePano(img: MlyImage): boolean {
  if (!img.is_pano || !img.thumb_2048_url || !positionOf(img)) return false;
  if (img.width && img.height && Math.abs(img.width / img.height - 2) > 0.04) return false;
  return true;
}

export function attributionFor(creator: string | undefined): string {
  return `© ${creator ?? 'unknown'} / Mapillary, ${LICENSE}`;
}

export function toMetadata(img: MlyImage, links: PanoLink[]): PanoMetadata {
  const pos = positionOf(img);
  if (!pos) throw new Error(`Mapillary image ${img.id} has no position`);
  const creator = img.creator?.username;
  return {
    panoId: img.id,
    source: 'mapillary',
    lat: pos.lat,
    lng: pos.lng,
    heading: headingOf(img),
    capturedAt: new Date(img.captured_at ?? 0).toISOString(),
    sequenceId: img.sequence,
    creator,
    width: img.width,
    height: img.height,
    links,
    attribution: attributionFor(creator),
    license: LICENSE,
    pose: {
      lat: pos.lat,
      lng: pos.lng,
      altitude: img.computed_altitude,
      rotation: img.computed_rotation,
    },
    sourceUrl: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(img.id)}`,
  };
}
