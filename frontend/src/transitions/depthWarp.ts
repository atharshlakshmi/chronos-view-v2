import { easeInOutSine, smoothstep, type Transition } from './Transition';
import { proxyWalkTransition } from './walk';

/**
 * Walk with real depth (Stage 4): the camera moves the SfM offset through both panos'
 * depth meshes. Geometry is right at every point of the step, so the blend simply follows
 * the distance travelled (closer pano dominates). Without depth the viewer falls back to
 * the proxy warp for that step.
 */
export const depthWarpTransition: Transition = {
  name: 'depth-warp',
  durationMs: proxyWalkTransition.durationMs,
  frame: (t) => {
    const travel = easeInOutSine(t);
    return { travel, mix: smoothstep(0.2, 0.8, travel), warp: 'depth' };
  },
  mixAt: (travel) => smoothstep(0.2, 0.8, travel),
};
