import { encode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import { decodeDepthPng, depthAt, SKY_M } from './depthMap';

function png16(width: number, height: number, cm: number[]): Uint8Array {
  return encode({ width, height, data: new Uint16Array(cm), depth: 16, channels: 1 });
}

describe('depth maps', () => {
  it('decodes 16-bit centimetres to metres', () => {
    const map = decodeDepthPng(png16(4, 2, [100, 250, 1234, 65000, 1, 2, 3, 4]));
    expect(map.width).toBe(4);
    expect(map.height).toBe(2);
    expect(map.data[1]).toBeCloseTo(2.5);
    expect(map.data[2]).toBeCloseTo(12.34);
    expect(map.data[3]).toBe(SKY_M);
  });

  it('rejects 8-bit images', () => {
    const eight = encode({ width: 1, height: 1, data: new Uint8Array([5]), depth: 8, channels: 1 });
    expect(() => decodeDepthPng(eight)).toThrow(/16-bit/);
  });

  it('samples by equirect uv with u wrapping', () => {
    const map = decodeDepthPng(png16(4, 2, [100, 200, 300, 400, 500, 600, 700, 800]));
    expect(depthAt(map, 0.6, 0.2)).toBe(3);
    expect(depthAt(map, 1.1, 0.9)).toBe(5); // u wraps to 0.1
  });
});
