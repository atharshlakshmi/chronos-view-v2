import { describe, expect, it, vi } from 'vitest';
import { Lru } from './lru';

describe('Lru', () => {
  it('evicts the least recently used entry', () => {
    const evicted = vi.fn();
    const lru = new Lru<string, number>(2, evicted);
    lru.set('a', 1);
    lru.set('b', 2);
    lru.get('a'); // a is now most recent
    lru.set('c', 3);
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('a')).toBe(1);
    expect(evicted).toHaveBeenCalledWith('b', 2);
  });
});
