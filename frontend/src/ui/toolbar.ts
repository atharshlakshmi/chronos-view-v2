import type { SourceName } from '../core/types';

export interface ToolbarHandlers {
  onSourceChange: (source: SourceName) => void;
  onExport: () => void;
}

/** Top bar: source switcher, export, backend status. */
export class Toolbar {
  private readonly select: HTMLSelectElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly backend: HTMLElement;

  constructor(el: HTMLElement, handlers: ToolbarHandlers) {
    el.innerHTML = `
      <span class="toolbar__title">Chronos-View</span>
      <label class="toolbar__field">Source
        <select class="toolbar__source">
          <option value="mapillary">Mapillary</option>
          <option value="local">Local</option>
        </select>
      </label>
      <button type="button" class="toolbar__export" disabled>Export</button>
      <span class="toolbar__spacer"></span>
      <span class="toolbar__backend badge">Backend: checking…</span>`;
    this.select = el.querySelector('select')!;
    this.exportBtn = el.querySelector('.toolbar__export')!;
    this.backend = el.querySelector('.toolbar__backend')!;
    this.select.addEventListener('change', () =>
      handlers.onSourceChange(this.select.value as SourceName),
    );
    this.exportBtn.addEventListener('click', handlers.onExport);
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
      : 'ML features (from Stage 4) are disabled. Everything else works.';
  }
}
