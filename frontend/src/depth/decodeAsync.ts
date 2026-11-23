import { decodeDepthPng, type DepthMap } from '../core/depthMap';

export type DepthDecoder = (bytes: ArrayBuffer) => Promise<DepthMap>;

/**
 * Decode depth PNGs in a Web Worker so walking never waits on the main thread. Falls back
 * to decoding inline where workers aren't available (tests, old browsers).
 */
export function createDepthDecoder(): DepthDecoder {
  if (typeof Worker === 'undefined') return (bytes) => Promise.resolve(decodeDepthPng(bytes));
  let worker: Worker | null = null;
  let nextId = 0;
  const pending = new Map<number, { resolve: (m: DepthMap) => void; reject: (e: Error) => void }>();
  const start = (): Worker => {
    const w = new Worker(new URL('./decode.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; map?: DepthMap; error?: string }>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (!p) return;
      if (e.data.map) p.resolve(e.data.map);
      else p.reject(new Error(e.data.error ?? 'depth decode failed'));
    };
    w.onerror = () => {
      for (const p of pending.values()) p.reject(new Error('depth decode worker crashed'));
      pending.clear();
      worker = null;
    };
    return w;
  };
  return (bytes) =>
    new Promise((resolve, reject) => {
      worker ??= start();
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, bytes }, [bytes]);
    });
}
