import { depthWarpTransition } from './depthWarp';
import { jumpTransition } from './jump';
import type { Transition } from './Transition';

export interface WalkOption {
  id: string;
  label: string;
  title: string;
  transition: Transition;
  /** Ease the light across captures after a step (⚙ "Smooth light between captures"). */
  matchColour: boolean;
}

/**
 * The two ways of walking we compare (Stage 4b; toolbar dropdown, J toggles). First =
 * default. The proxy warp stays as the depth warp's fallback for panos without depth, and
 * the crossfade for map clicks and long jumps; neither is offered here.
 */
export const WALK_OPTIONS: readonly WalkOption[] = [
  {
    id: 'depth',
    label: 'Depth warp',
    title: 'Real parallax from backend depth; proxy warp for panos without depth yet',
    transition: depthWarpTransition,
    matchColour: true,
  },
  {
    id: 'jump',
    label: 'Original (jump)',
    title: "Mapillary's own cut: jump to the next panorama with a quick dissolve, no motion",
    transition: jumpTransition,
    matchColour: false,
  },
];

/** Unknown or retired ids (`proxy`, `crossfade`) fall back to the depth warp. */
export function walkOption(id: string | null | undefined): WalkOption {
  return WALK_OPTIONS.find((o) => o.id === id) ?? WALK_OPTIONS[0]!;
}

/** The other walk mode (J key). */
export function otherWalkOption(o: WalkOption): WalkOption {
  return WALK_OPTIONS.find((x) => x.id !== o.id) ?? o;
}
