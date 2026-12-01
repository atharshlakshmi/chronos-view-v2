import type { PanoViewer } from '../viewer/PanoViewer';

/**
 * Frame-time overlay (Stage 5c, debug): open the app with `?debug` to see the smoothed frame
 * time while animating and the current pixel ratio (lowered by dynamic resolution when frames
 * are slow). For the 60 fps checks in every stage.
 */
export function showFrameStats(viewer: PanoViewer, parent: HTMLElement): void {
  const el = document.createElement('div');
  el.className = 'frame-stats glass';
  el.setAttribute('aria-hidden', 'true');
  parent.append(el);
  const tick = (): void => {
    el.textContent = `${viewer.frameMs.toFixed(1)} ms · ${viewer.pixelRatio.toFixed(2)}×`;
  };
  tick();
  window.setInterval(tick, 500);
}
