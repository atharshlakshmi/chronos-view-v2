import { Vector3, type PerspectiveCamera } from 'three';
import type { Vec3 } from './viewMath';

/**
 * HTML ring at the sun's direction (Stage 3: where the sun was at capture time). Dashed when
 * the sun is below the horizon. Fixed in the world, so it follows the view like the arrows.
 */
export class SunMarker {
  private readonly el: HTMLDivElement;
  private dir: Vec3 | null = null;
  private readonly tmp = new Vector3();

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'sun-marker';
    this.el.setAttribute('aria-hidden', 'true');
    this.el.style.display = 'none';
    container.appendChild(this.el);
  }

  set(dir: Vec3 | null): void {
    this.dir = dir;
    this.el.classList.toggle('sun-marker--below', !!dir && dir[1] < 0);
  }

  /** Re-position after every render. */
  update(camera: PerspectiveCamera, width: number, height: number): void {
    const p = this.dir ? this.tmp.set(...this.dir).project(camera) : null;
    if (!p || p.z >= 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) {
      this.el.style.display = 'none';
      return;
    }
    const x = ((p.x + 1) / 2) * width;
    const y = ((1 - p.y) / 2) * height;
    this.el.style.display = '';
    this.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  }
}
