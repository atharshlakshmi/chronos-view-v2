import { icons } from './icons';

const PREF_KEY = 'chronos.mapExpanded';

/** The map as a small inset in the corner; expands with its button or the M key. */
export class MiniMap {
  private readonly btn: HTMLButtonElement;
  private expanded = false;

  constructor(private readonly pane: HTMLElement) {
    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'minimap__toggle';
    this.btn.addEventListener('click', () => this.set(!this.expanded));
    pane.appendChild(this.btn);
    let saved = false;
    try {
      saved = localStorage.getItem(PREF_KEY) === '1';
    } catch {
      // default: collapsed
    }
    this.set(saved);
    window.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA'))
        return;
      if (e.key === 'm' && !e.metaKey && !e.ctrlKey && !e.altKey) this.set(!this.expanded);
    });
  }

  set(expanded: boolean): void {
    this.expanded = expanded;
    this.pane.classList.toggle('is-expanded', expanded);
    this.btn.innerHTML = expanded ? icons.collapse : icons.expand;
    const label = expanded ? 'Shrink map (M)' : 'Expand map (M)';
    this.btn.title = label;
    this.btn.setAttribute('aria-label', label);
    try {
      localStorage.setItem(PREF_KEY, expanded ? '1' : '0');
    } catch {
      // not remembered
    }
  }
}
