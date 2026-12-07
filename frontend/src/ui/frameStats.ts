import type { PanoViewer } from '../viewer/PanoViewer';

/**
 * Frame-time overlay (Stage 5c, debug): open the app with `?debug` to see the smoothed frame
 * time while animating and the current pixel ratio (lowered by dynamic resolution when frames
 * are slow). For the 60 fps checks in every stage. `extra` adds a line (Stage 4b: how walk
 * steps were drawn, so a depth-warp step that fell back to the proxy is never missed).
 */
export function showFrameStats(
  viewer: PanoViewer,
  parent: HTMLElement,
  extra?: () => string,
): void {
  const el = document.createElement('div');
  el.className = 'frame-stats glass';
  el.setAttribute('aria-hidden', 'true');
  parent.append(el);
  const tick = (): void => {
    const stats = `${viewer.frameMs.toFixed(1)} ms · ${viewer.pixelRatio.toFixed(2)}×`;
    el.textContent = extra ? `${stats} · ${extra()}` : stats;
  };
  tick();
  window.setInterval(tick, 500);
}
