import { crossfadeTransition } from './crossfade';
import { depthWarpTransition } from './depthWarp';
import type { Transition } from './Transition';
import { proxyWalkTransition } from './walk';

export interface WalkOption {
  id: string;
  label: string;
  title: string;
  transition: Transition;
}

/** Choices for walking between neighbours (toolbar dropdown). First = default. */
export const WALK_OPTIONS: readonly WalkOption[] = [
  {
    id: 'depth',
    label: 'Depth warp',
    title: 'Real parallax from backend depth; proxy warp for panos without depth yet',
    transition: depthWarpTransition,
  },
  {
    id: 'proxy',
    label: 'Proxy warp',
    title: 'Flat ground + facade cylinder, no depth needed',
    transition: proxyWalkTransition,
  },
  {
    id: 'crossfade',
    label: 'Crossfade',
    title: 'Dissolve without moving',
    transition: crossfadeTransition,
  },
];

export function walkOption(id: string | null | undefined): WalkOption {
  return WALK_OPTIONS.find((o) => o.id === id) ?? WALK_OPTIONS[0]!;
}
