import { describe, expect, it } from 'vitest';
import type { PanoLink } from '../core/types';
import { pickLinkFrom } from './navArrows';

const link = (panoId: string, heading: number, kind: PanoLink['kind']): PanoLink => ({
  panoId,
  heading,
  distanceM: 4,
  kind,
});

describe('pickLinkFrom', () => {
  it('stays in the same capture run unless another is clearly better aimed', () => {
    const links = [link('same', 100, 'sequence-next'), link('other', 92, 'nearby')];
    expect(pickLinkFrom(links, 90)?.panoId).toBe('same'); // 10° vs 2° + penalty
    expect(
      pickLinkFrom([link('same', 135, 'sequence-next'), link('other', 92, 'nearby')], 90)?.panoId,
    ).toBe('other');
    expect(pickLinkFrom(links, 270, true)?.panoId).toBe('same');
    expect(pickLinkFrom(links, 0)).toBeNull(); // nothing within 50°
  });
});
