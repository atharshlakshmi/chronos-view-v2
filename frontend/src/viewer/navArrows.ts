import { Vector3, type PerspectiveCamera } from 'three';
import type { PanoLink } from '../core/types';
import { clamp, directionFor } from './viewMath';

const KIND_LABEL: Record<PanoLink['kind'], string> = {
  'sequence-next': 'next in sequence',
  'sequence-prev': 'previous in sequence',
  nearby: 'nearby capture',
};

/** HTML arrows drawn on the "ground" in each link's direction; clicking walks there. */
export class NavArrows {
  private readonly root: HTMLDivElement;
  private items: { link: PanoLink; el: HTMLButtonElement }[] = [];
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'nav-arrows';
    container.appendChild(this.root);
  }

  set(links: PanoLink[], onWalk: (link: PanoLink) => void): void {
    this.root.replaceChildren();
    this.items = links.map((link) => {
      const el = document.createElement('button');
      el.className = `nav-arrow nav-arrow--${link.kind}`;
      el.title = `Walk ${Math.round(link.distanceM)} m (${KIND_LABEL[link.kind]})`;
      el.setAttribute('aria-label', el.title);
      el.innerHTML =
        '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 6 L42 34 L24 26 L6 34 Z"/></svg>';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onWalk(link);
      });
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.root.appendChild(el);
      return { link, el };
    });
  }

  /** Re-position after every render. */
  update(camera: PerspectiveCamera, width: number, height: number, viewPitch: number): void {
    // Keep arrows in the lower part of the view regardless of zoom and pitch.
    const groundPitch = clamp(viewPitch - camera.fov * 0.32, -70, -12);
    for (const { link, el } of this.items) {
      const p = this.project(camera, link.heading, groundPitch, this.tmp);
      const q = this.project(camera, link.heading, groundPitch + 4, this.tmp2);
      if (!p || !q) {
        el.style.display = 'none';
        continue;
      }
      const x = ((p.x + 1) / 2) * width;
      const y = ((1 - p.y) / 2) * height;
      // Screen-space direction "away" from the viewer, in pixels (NDC would skew by aspect).
      const angle = Math.atan2(((q.x - p.x) * width) / 2, ((q.y - p.y) * height) / 2);
      el.style.display = '';
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${angle}rad)`;
    }
  }

  private project(
    camera: PerspectiveCamera,
    yaw: number,
    pitch: number,
    out: Vector3,
  ): Vector3 | null {
    const [x, y, z] = directionFor(yaw, pitch);
    out.set(x, y, z).project(camera);
    // Strictly on screen (with a small margin), so a "visible" arrow is always clickable.
    return out.z < 1 && Math.abs(out.x) < 0.95 && Math.abs(out.y) < 0.95 ? out : null;
  }

  /** The link most nearly in front of (or behind) the view, within ±50°. */
  pick(yaw: number, backwards = false): PanoLink | null {
    return pickLinkFrom(
      this.items.map((i) => i.link),
      yaw,
      backwards,
    );
  }
}

/**
 * Penalty (degrees) for leaving the current capture run: walking prefers the same sequence,
 * so the light and season don't flip every step, unless another one is clearly better aimed.
 */
const OTHER_RUN_PENALTY_DEG = 25;

/** The link closest to the view direction (or straight behind), within 50°. */
export function pickLinkFrom(
  links: readonly PanoLink[],
  yaw: number,
  backwards = false,
): PanoLink | null {
  const target = backwards ? yaw + 180 : yaw;
  let best: { link: PanoLink; diff: number } | null = null;
  for (const link of links) {
    const off = Math.abs(((link.heading - target + 540) % 360) - 180);
    if (off > 50) continue;
    const diff = off + (link.kind === 'nearby' ? OTHER_RUN_PENALTY_DEG : 0);
    if (!best || diff < best.diff) best = { link, diff };
  }
  return best?.link ?? null;
}
