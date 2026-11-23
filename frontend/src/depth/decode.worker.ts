/// <reference lib="webworker" />
/** Decodes depth PNGs off the main thread (inflate + 16-bit → float takes ~10 ms each). */
import { decodeDepthPng } from '../core/depthMap';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<{ id: number; bytes: ArrayBuffer }>) => {
  const { id, bytes } = e.data;
  try {
    const map = decodeDepthPng(bytes);
    scope.postMessage({ id, map }, [map.data.buffer]);
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
