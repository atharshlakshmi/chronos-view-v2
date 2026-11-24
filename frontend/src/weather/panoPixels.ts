import type { RgbaImage } from './timeCorrection';

/** Decode an equirect to a small RGBA copy (1024×512) for finding the sun. */
export async function panoPixels(blob: Blob, width = 1024): Promise<RgbaImage> {
  const height = width / 2;
  const bmp = await createImageBitmap(blob, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'medium',
  });
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    return ctx.getImageData(0, 0, width, height);
  } finally {
    bmp.close();
  }
}
