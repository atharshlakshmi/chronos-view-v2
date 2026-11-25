/**
 * Background work indicator: a small pill with a spinner while anything is running
 * (loading a pano, computing depth, fetching weather, aligning years, later stylising).
 * Any module can report work by id; quick tasks (< 250 ms) never show, to avoid flicker.
 */
const SHOW_AFTER_MS = 250;

interface Task {
  label: string;
  progress?: number;
  started: number;
}

export class Activity {
  private readonly el: HTMLElement;
  private readonly label: HTMLElement;
  private readonly count: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly tasks = new Map<string, Task>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'activity';
    this.el.setAttribute('role', 'status');
    this.el.setAttribute('aria-live', 'polite');
    this.el.hidden = true;
    this.el.innerHTML = `
      <span class="activity__spinner" aria-hidden="true"></span>
      <span class="activity__label"></span>
      <span class="activity__count"></span>
      <span class="activity__bar"><i></i></span>`;
    container.appendChild(this.el);
    this.label = this.el.querySelector('.activity__label')!;
    this.count = this.el.querySelector('.activity__count')!;
    this.bar = this.el.querySelector('.activity__bar i')!;
  }

  /** Start or update a task (progress 0..1 if known). */
  set(id: string, label: string, progress?: number): void {
    const prev = this.tasks.get(id);
    this.tasks.set(id, { label, progress, started: prev?.started ?? performance.now() });
    this.render();
  }

  end(id: string): void {
    if (this.tasks.delete(id)) this.render();
  }

  /** Report a promise as a task for as long as it runs. */
  async track<T>(id: string, label: string, work: Promise<T>): Promise<T> {
    this.set(id, label);
    try {
      return await work;
    } finally {
      this.end(id);
    }
  }

  private render(): void {
    clearTimeout(this.timer);
    const now = performance.now();
    const visible = [...this.tasks.values()].filter((t) => now - t.started >= SHOW_AFTER_MS);
    const pending = [...this.tasks.values()].filter((t) => now - t.started < SHOW_AFTER_MS);
    if (pending.length) {
      const wait = Math.min(...pending.map((t) => SHOW_AFTER_MS - (now - t.started)));
      this.timer = setTimeout(() => this.render(), wait + 5);
    }
    if (!visible.length) {
      this.el.hidden = true;
      return;
    }
    // Newest first: it's usually what the user just asked for.
    visible.sort((a, b) => b.started - a.started);
    const top = visible[0]!;
    this.el.hidden = false;
    this.label.textContent =
      top.progress === undefined ? top.label : `${top.label} ${Math.round(top.progress * 100)}%`;
    this.count.textContent = visible.length > 1 ? `+${visible.length - 1}` : '';
    this.el.title = visible.map((t) => t.label).join('\n');
    this.el.classList.toggle('has-progress', top.progress !== undefined);
    this.bar.style.width = `${Math.round((top.progress ?? 0) * 100)}%`;
  }
}
