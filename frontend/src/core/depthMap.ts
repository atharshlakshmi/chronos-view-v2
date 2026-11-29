import { decode } from 'fast-png';

/**
 * Panoramic depth in the same layout as the pano's equirect (row 0 = top, column u = image
 * u): distance from the camera centre in metres. Written by the backend as data/panos/<id>/
 * depth.png (16-bit, centimetres; SKY_CM = sky / out of range). See backend/pipeline/depth.py.
 */
export interface DepthMap {
  width: number;
  height: number;
  data: Float32Array;
  /**
   * Camera rig mask (rig.png: the rider, bike or car under the camera; 255 = rig), same
   * layout, lower resolution. Missing for depth made before the mask existed.
   */
  rig?: ImageBitmap;
}

export const SKY_CM = 65000;
export const SKY_M = SKY_CM / 100;

/** Browsers decode PNGs to 8 bits, so 16-bit depth is decoded in JS. */
export function decodeDepthPng(bytes: ArrayBuffer | Uint8Array): DepthMap {
  const img = decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  if (img.depth !== 16 || img.channels !== 1) {
    throw new Error(
      `Expected a 16-bit greyscale depth PNG, got ${img.depth}-bit × ${img.channels}`,
    );
  }
  const src = img.data as Uint16Array;
  const data = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) data[i] = src[i]! / 100;
  return { width: img.width, height: img.height, data };
}

/** Nearest-sample depth at equirect (u, v) ∈ [0,1)² (tests and debugging). */
export function depthAt(map: DepthMap, u: number, v: number): number {
  const x = Math.min(map.width - 1, Math.max(0, Math.floor((u - Math.floor(u)) * map.width)));
  const y = Math.min(map.height - 1, Math.max(0, Math.floor(v * map.height)));
  return map.data[y * map.width + x]!;
}
