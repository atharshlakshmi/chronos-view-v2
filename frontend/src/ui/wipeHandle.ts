/** Draggable vertical split line for wipe comparisons (A left, B right). */
export class WipeHandle {
  private readonly el: HTMLElement;
  private split = 0.5;

  constructor(
    private readonly container: HTMLElement,
    onChange: (split: number) => void,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'wipe-handle';
    this.el.hidden = true;
    this.el.innerHTML = '<div class="wipe-handle__grip" aria-hidden="true">⟷</div>';
    this.el.setAttribute('role', 'slider');
    this.el.setAttribute('aria-label', 'Wipe position');
    container.appendChild(this.el);
    let dragging = false;
    this.el.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); // don't rotate the panorama
      dragging = true;
      this.el.setPointerCapture(e.pointerId);
    });
    this.el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const r = this.container.getBoundingClientRect();
      this.set((e.clientX - r.left) / r.width);
      onChange(this.split);
    });
    const end = (): void => {
      dragging = false;
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }

  set(split: number): void {
    this.split = Math.min(1, Math.max(0, split));
    this.el.style.left = `${this.split * 100}%`;
    this.el.setAttribute('aria-valuenow', String(Math.round(this.split * 100)));
  }

  show(on: boolean): void {
    this.el.hidden = !on;
  }
}
