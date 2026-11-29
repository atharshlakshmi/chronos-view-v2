import type { SourceName } from '../core/types';
import type { WalkOption } from '../transitions/registry';
import { icons } from './icons';

export interface ToolbarHandlers {
  onSourceChange: (source: SourceName) => void;
  onExport: () => void;
  onWalkChange: (id: string) => void;
  onDepthView: (on: boolean) => void;
  onMatchColours: (on: boolean) => void;
  onLooks: (open: boolean) => void;
  onTour: (open: boolean) => void;
  /** The settings menu opened (other cards in the column close). */
  onMenuOpen?: () => void;
}

/**
 * Top bar: brand, the Looks and Tour cards, Export, and a settings menu for everything else
 * (imagery source, walking style, depth view, backend status, keys).
 */
export class Toolbar {
  private readonly select: HTMLSelectElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly backend: HTMLElement;
  private readonly backendHint: HTMLElement;
  private readonly dots: NodeListOf<HTMLElement>;
  private readonly walk: HTMLSelectElement;
  private readonly depthBox: HTMLInputElement;
  private readonly matchBox: HTMLInputElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private readonly looksBtn: HTMLButtonElement;
  private readonly tourBtn: HTMLButtonElement;

  constructor(el: HTMLElement, handlers: ToolbarHandlers, walkOptions: readonly WalkOption[]) {
    el.innerHTML = `
      <span class="topbar__brand">${icons.logo}<span>Chronos View</span></span>
      <span class="topbar__spacer"></span>
      <button type="button" class="icon-btn toolbar__looks" aria-expanded="false"
        title="Looks (L)" aria-label="Looks (L)">${icons.wand}</button>
      <button type="button" class="icon-btn toolbar__tour" aria-expanded="false"
        title="Tour: find a place, routes (T)" aria-label="Tour (T)">${icons.route}</button>
      <button type="button" class="icon-btn toolbar__export" disabled>${icons.download}</button>
      <button type="button" class="icon-btn menu__btn" aria-expanded="false" aria-haspopup="true"
        title="Settings" aria-label="Settings">${icons.sliders}</button>
      <div class="menu__panel glass" hidden>
          <label class="field"><span>Imagery</span>
            <select class="toolbar__source">
              <option value="mapillary">Mapillary</option>
              <option value="local">Local</option>
            </select>
          </label>
          <label class="field"><span>Walking</span>
            <select class="toolbar__walk"></select>
          </label>
          <label class="check" title="When a step crosses to another capture, start in the light on screen and ease into its own over two seconds">
            <input type="checkbox" class="toolbar__match" checked /> Smooth light between captures
          </label>
          <label class="check toolbar__depth-row">
            <input type="checkbox" class="toolbar__depth" /> Depth view <kbd>V</kbd>
          </label>
          <div class="menu__status">
            <span class="status-dot"></span>
            <span class="toolbar__backend">Backend: checking…</span>
          </div>
          <p class="menu__hint"></p>
          <div class="menu__keys">
            <span><kbd>↑</kbd><kbd>↓</kbd> walk</span>
            <span><kbd>←</kbd><kbd>→</kbd> turn</span>
            <span><kbd>[</kbd><kbd>]</kbd> years</span>
            <span><kbd>M</kbd> map</span>
            <span><kbd>L</kbd> looks</span>
            <span><kbd>T</kbd> tour</span>
            <span><kbd>B</kbd> photo/look</span>
          </div>
      </div>`;
    this.select = el.querySelector('.toolbar__source')!;
    this.walk = el.querySelector('.toolbar__walk')!;
    for (const o of walkOptions) {
      const opt = document.createElement('option');
      opt.value = o.id;
      opt.textContent = o.label;
      opt.title = o.title;
      this.walk.append(opt);
    }
    this.walk.addEventListener('change', () => handlers.onWalkChange(this.walk.value));
    this.depthBox = el.querySelector('.toolbar__depth')!;
    this.depthBox.addEventListener('change', () => handlers.onDepthView(this.depthBox.checked));
    this.matchBox = el.querySelector('.toolbar__match')!;
    this.matchBox.addEventListener('change', () => handlers.onMatchColours(this.matchBox.checked));
    this.looksBtn = el.querySelector('.toolbar__looks')!;
    this.looksBtn.addEventListener('click', () => {
      const open = this.looksBtn.getAttribute('aria-expanded') !== 'true';
      this.setLooksOpen(open);
      handlers.onLooks(open);
    });
    this.tourBtn = el.querySelector('.toolbar__tour')!;
    this.tourBtn.addEventListener('click', () => {
      const open = this.tourBtn.getAttribute('aria-expanded') !== 'true';
      this.setTourOpen(open);
      handlers.onTour(open);
    });
    this.exportBtn = el.querySelector('.toolbar__export')!;
    this.backend = el.querySelector('.toolbar__backend')!;
    this.backendHint = el.querySelector('.menu__hint')!;
    this.dots = el.querySelectorAll('.status-dot');
    this.select.addEventListener('change', () =>
      handlers.onSourceChange(this.select.value as SourceName),
    );
    this.exportBtn.addEventListener('click', handlers.onExport);

    this.menuBtn = el.querySelector('.menu__btn')!;
    this.menu = el.querySelector('.menu__panel')!;
    // The menu is its own card under the bar (pushing the capture card down), not a popover.
    el.after(this.menu);
    this.menuBtn.addEventListener('click', () => {
      const open = this.menu.hidden === true;
      this.setMenu(open);
      if (open) handlers.onMenuOpen?.();
    });
    document.addEventListener('pointerdown', (e) => {
      const t = e.target as Node;
      if (!this.menu.hidden && !this.menu.contains(t) && !this.menuBtn.contains(t)) {
        this.setMenu(false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.menu.hidden) this.setMenu(false);
    });
  }

  private setMenu(open: boolean): void {
    this.menu.hidden = !open;
    this.menuBtn.setAttribute('aria-expanded', String(open));
  }

  setMatchColours(on: boolean): void {
    this.matchBox.checked = on;
  }

  setLooksOpen(open: boolean): void {
    this.looksBtn.setAttribute('aria-expanded', String(open));
    if (open) this.setMenu(false);
  }

  setTourOpen(open: boolean): void {
    this.tourBtn.setAttribute('aria-expanded', String(open));
    if (open) this.setMenu(false);
  }

  setWalk(id: string): void {
    this.walk.value = id;
  }

  setDepthView(on: boolean): void {
    this.depthBox.checked = on;
  }

  setSource(source: SourceName): void {
    this.select.value = source;
  }

  setSourceOption(source: SourceName, enabled: boolean, label: string, title = ''): void {
    const opt = this.select.querySelector<HTMLOptionElement>(`option[value="${source}"]`)!;
    opt.disabled = !enabled;
    opt.textContent = label;
    opt.title = title;
  }

  setExport(state: { enabled: boolean; title: string; busy?: boolean }): void {
    this.exportBtn.disabled = !state.enabled || !!state.busy;
    const title = state.busy ? 'Exporting…' : `Export: ${state.title}`;
    this.exportBtn.title = title;
    this.exportBtn.setAttribute('aria-label', title);
  }

  setBackend(online: boolean, detail: string): void {
    for (const d of this.dots) d.dataset.state = online ? 'ok' : 'off';
    this.backend.textContent = online ? `Backend online (${detail})` : 'Backend offline';
    this.backendHint.textContent = online
      ? 'Depth is computed for panos without stored depth.'
      : 'Stored depth still works; other panos walk with the proxy warp. Everything else works.';
  }
}
