import type { SourceName } from '../core/types';
import type { WalkOption } from '../transitions/registry';
import type { WalkSpeed } from '../transitions/walkMotion';
import { icons } from './icons';

export interface ToolbarHandlers {
  onSourceChange: (source: SourceName) => void;
  onExport: () => void;
  onWalkChange: (id: string) => void;
  onDepthView: (on: boolean) => void;
  onMatchColours: (on: boolean) => void;
  onWalkFeel: (f: Partial<WalkFeel>) => void;
  onLooks: (open: boolean) => void;
  onTour: (open: boolean) => void;
  /** The settings menu opened (other cards in the column close). */
  onMenuOpen?: () => void;
}

/** How walking feels (⚙ menu). */
export interface WalkFeel {
  speed: WalkSpeed;
  /** The view turns as the street bends. */
  turn: boolean;
  blur: boolean;
  hideRig: boolean;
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
  private readonly speed: HTMLSelectElement;
  private readonly turnBox: HTMLInputElement;
  private readonly blurBox: HTMLInputElement;
  private readonly rigBox: HTMLInputElement;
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
          <label class="field" title="Depth warp or Mapillary's original jump (J switches)"><span>Walking</span>
            <select class="toolbar__walk"></select>
          </label>
          <label class="field" title="Cruising speed while ↑ is held. Shift + ↑ glides"><span>Speed</span>
            <select class="toolbar__speed">
              <option value="walk">Walk · 1.6 m/s</option>
              <option value="brisk">Brisk · 3 m/s</option>
              <option value="glide">Glide · 6.5 m/s</option>
            </select>
          </label>
          <label class="check toolbar__depth-row">
            <input type="checkbox" class="toolbar__depth" /> Depth view <kbd>V</kbd>
          </label>
          <details class="fold">
            <summary>Walking options</summary>
            <div class="fold__body">
          <label class="check" title="The view turns as the street bends while you look along it">
            <input type="checkbox" class="toolbar__turn" /> Turn with the street
          </label>
          <label class="check" title="Blur along the motion while walking">
            <input type="checkbox" class="toolbar__blur" /> Motion blur
          </label>
          <label class="check" title="Blur the rider, bike or car under the camera, and while walking show the street from the other panorama there">
            <input type="checkbox" class="toolbar__rig" /> Hide camera rig
          </label>
          <label class="check" title="When a step crosses to another capture, start in the light on screen and ease into its own over two seconds">
            <input type="checkbox" class="toolbar__match" checked /> Smooth light between captures
          </label>
            </div>
          </details>
          <div class="menu__status">
            <span class="status-dot"></span>
            <span class="toolbar__backend">Backend: checking…</span>
          </div>
          <p class="menu__hint" hidden></p>
          <details class="fold">
            <summary>Keyboard shortcuts</summary>
          <div class="menu__keys">
            <span><kbd>↑</kbd><kbd>↓</kbd> walk</span>
            <span><kbd>⇧</kbd><kbd>↑</kbd> glide</span>
            <span><kbd>J</kbd> warp/jump</span>
            <span><kbd>←</kbd><kbd>→</kbd> turn</span>
            <span><kbd>[</kbd><kbd>]</kbd> years</span>
            <span><kbd>M</kbd> map</span>
            <span><kbd>L</kbd> looks</span>
            <span><kbd>T</kbd> tour</span>
            <span><kbd>B</kbd> photo/look</span>
            <span><kbd>V</kbd> depth view</span>
          </div>
          </details>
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
    this.speed = el.querySelector('.toolbar__speed')!;
    this.speed.addEventListener('change', () =>
      handlers.onWalkFeel({ speed: this.speed.value as WalkSpeed }),
    );
    this.turnBox = el.querySelector('.toolbar__turn')!;
    this.turnBox.addEventListener('change', () => handlers.onWalkFeel({ turn: this.turnBox.checked }));
    this.blurBox = el.querySelector('.toolbar__blur')!;
    this.blurBox.addEventListener('change', () => handlers.onWalkFeel({ blur: this.blurBox.checked }));
    this.rigBox = el.querySelector('.toolbar__rig')!;
    this.rigBox.addEventListener('change', () => handlers.onWalkFeel({ hideRig: this.rigBox.checked }));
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

  setWalkFeel(f: WalkFeel): void {
    this.speed.value = f.speed;
    this.turnBox.checked = f.turn;
    this.blurBox.checked = f.blur;
    this.rigBox.checked = f.hideRig;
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
    // Only worth a line when something is missing.
    this.backendHint.hidden = online;
    this.backendHint.textContent = online
      ? ''
      : 'Stored depth and looks still work; other panos walk with the proxy warp.';
  }
}
