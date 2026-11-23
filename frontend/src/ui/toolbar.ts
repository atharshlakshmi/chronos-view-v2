import type { SourceName } from '../core/types';
import type { WalkOption } from '../transitions/registry';

export interface ToolbarHandlers {
  onSourceChange: (source: SourceName) => void;
  onExport: () => void;
  onWalkChange: (id: string) => void;
  onDepthView: (on: boolean) => void;
}

/** Top bar: source switcher, export, walking transition, depth view, backend status. */
export class Toolbar {
  private readonly select: HTMLSelectElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly backend: HTMLElement;
  private readonly walk: HTMLSelectElement;
  private readonly depthBtn: HTMLButtonElement;

  constructor(el: HTMLElement, handlers: ToolbarHandlers, walkOptions: readonly WalkOption[]) {
    el.innerHTML = `
      <span class="toolbar__title">Chronos-View</span>
      <label class="toolbar__field">Source
        <select class="toolbar__source">
          <option value="mapillary">Mapillary</option>
          <option value="local">Local</option>
        </select>
      </label>
      <button type="button" class="toolbar__export" disabled>Export</button>
      <label class="toolbar__field">Walk
        <select class="toolbar__walk"></select>
      </label>
      <button type="button" class="toolbar__depth" aria-pressed="false"
        title="Show the depth map of the current pano (V)">Depth view</button>
      <span class="toolbar__spacer"></span>
      <span class="toolbar__backend badge">Backend: checking…</span>`;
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
    this.depthBtn = el.querySelector('.toolbar__depth')!;
    this.depthBtn.addEventListener('click', () => {
      const on = this.depthBtn.getAttribute('aria-pressed') !== 'true';
      this.setDepthView(on);
      handlers.onDepthView(on);
    });
    this.exportBtn = el.querySelector('.toolbar__export')!;
    this.backend = el.querySelector('.toolbar__backend')!;
    this.select.addEventListener('change', () =>
      handlers.onSourceChange(this.select.value as SourceName),
    );
    this.exportBtn.addEventListener('click', handlers.onExport);
  }

  setWalk(id: string): void {
    this.walk.value = id;
  }

  setDepthView(on: boolean): void {
    this.depthBtn.setAttribute('aria-pressed', String(on));
    this.depthBtn.classList.toggle('is-on', on);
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
    this.exportBtn.title = state.title;
    this.exportBtn.textContent = state.busy ? 'Exporting…' : 'Export';
  }

  setBackend(online: boolean, detail: string): void {
    this.backend.className = `toolbar__backend badge ${online ? 'badge--ok' : 'badge--off'}`;
    this.backend.textContent = online ? `Backend: online (${detail})` : 'Backend: offline';
    this.backend.title = online
      ? ''
      : 'Depth (and later ML features) unavailable: walking uses stored depth or the proxy warp. Everything else works.';
  }
}
