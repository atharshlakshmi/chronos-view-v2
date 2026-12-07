import { describe, expect, it, vi } from 'vitest';
import { PanoPreloader, type Decode } from './preloader';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Decodes that finish when the test says so. */
function fakeDecoder() {
  const pending = new Map<
    string,
    { resolve: (b: ImageBitmap) => void; reject: (e: unknown) => void }
  >();
  const bitmaps = new Map<string, { close: ReturnType<typeof vi.fn> }>();
  const started: string[] = [];
  const decode: Decode = (id, signal) =>
    new Promise<ImageBitmap>((resolve, reject) => {
      started.push(id);
      pending.set(id, { resolve, reject });
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  const finish = (id: string): void => {
    const b = { close: vi.fn() };
    bitmaps.set(id, b);
    pending.get(id)!.resolve(b as unknown as ImageBitmap);
  };
  return { decode, finish, started, bitmaps };
}

describe('PanoPreloader', () => {
  it('decodes the most likely panos first, a few at a time', async () => {
    const d = fakeDecoder();
    const p = new PanoPreloader({ capacity: 4, concurrency: 2 });
    p.want(['a', 'b', 'c'], d.decode);
    expect(d.started).toEqual(['a', 'b']);
    d.finish('a');
    await tick();
    expect(d.started).toEqual(['a', 'b', 'c']);
    expect(p.ready('a')).not.toBeNull();
  });

  it('hands a decoded pano over; the preloader no longer owns it', async () => {
    const d = fakeDecoder();
    const p = new PanoPreloader({ capacity: 4, concurrency: 2 });
    p.want(['a'], d.decode);
    d.finish('a');
    await tick();
    const b = await p.take('a');
    expect(b).toBe(d.bitmaps.get('a'));
    expect(p.has('a')).toBe(false);
    p.clear();
    expect(d.bitmaps.get('a')!.close).not.toHaveBeenCalled();
  });

  it('a pano still in flight can be taken; one only queued cannot', async () => {
    const d = fakeDecoder();
    const p = new PanoPreloader({ capacity: 4, concurrency: 1 });
    p.want(['a', 'b'], d.decode);
    expect(p.take('b')).toBeNull(); // queued: the step loads it itself
    const inFlight = p.take('a')!;
    d.finish('a');
    expect(await inFlight).toBe(d.bitmaps.get('a'));
  });

  it('drops what is no longer wanted: aborts work in flight, closes beyond capacity', async () => {
    const onDrop = vi.fn();
    const d = fakeDecoder();
    const p = new PanoPreloader({ capacity: 2, concurrency: 2, onDrop });
    p.want(['a', 'b'], d.decode);
    d.finish('a');
    await tick();
    // 'b' is still decoding and no longer wanted: aborted. 'a' is decoded and kept while
    // there is room, until two new panos need it.
    p.want(['c'], d.decode);
    await tick();
    expect(p.has('b')).toBe(false);
    expect(p.has('a')).toBe(true);
    p.want(['c', 'd'], d.decode);
    expect(p.has('a')).toBe(false);
    expect(d.bitmaps.get('a')!.close).toHaveBeenCalled();
    expect(onDrop).toHaveBeenCalledWith('a');
    expect(p.size).toBe(2);
  });

  it('a failed decode is forgotten (asked again next time)', async () => {
    const d = fakeDecoder();
    const p = new PanoPreloader({ capacity: 4, concurrency: 1 });
    p.want(['a'], d.decode);
    p.want([], d.decode); // aborts 'a'
    await tick();
    expect(p.has('a')).toBe(false);
    p.want(['a'], d.decode);
    expect(d.started).toEqual(['a', 'a']);
  });
});
