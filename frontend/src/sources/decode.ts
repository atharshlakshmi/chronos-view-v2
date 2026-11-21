/** Decode an equirect blob, downscaling if it is wider than maxWidth (keeps 2:1). */
export async function decodeEquirect(blob: Blob, maxWidth = Infinity): Promise<ImageBitmap> {
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width <= maxWidth) return bitmap;
  const scale = maxWidth / bitmap.width;
  const resized = await createImageBitmap(bitmap, {
    resizeWidth: Math.round(bitmap.width * scale),
    resizeHeight: Math.round(bitmap.height * scale),
    resizeQuality: 'high',
  });
  bitmap.close();
  return resized;
}
