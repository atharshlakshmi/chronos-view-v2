/**
 * Background work indicator: a small pill with a spinner while anything is running
 * (loading a pano, computing depth, fetching weather, aligning years, looks, tours).
 * Any module can report work by id; quick tasks (< 250 ms) never show, to avoid flicker.
 * Clicking the pill lists every task (e.g. queued looks), with a cancel button for tasks
 * that can be cancelled.
 */
const SHOW_AFTER_MS = 250;

interface Task {
  label: string;
  progress?: number;
  started: number;
  cancel?: () => void;
  stopping?: boolean;
}

export class Activity {
  private readonly el: HTMLElement;
  private readonly pill: HTMLButtonElement;
  private readonly list: HTMLUListElement;
  private readonly label: HTMLElement;
  private readonly count: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly tasks = new Map<string, Task>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private open = false;
  private readonly rows = new Map<string, Row>();

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'activity';
    this.el.hidden = true;
    this.el.innerHTML = `
      <ul class="activity__list glass" hidden aria-label="Running tasks"></ul>
      <button type="button" class="activity__pill" aria-expanded="false" title="Show running tasks">
        <span class="activity__spinner" aria-hidden="true"></span>
        <span class="activity__label" role="status" aria-live="polite"></span>
        <span class="activity__count"></span>
        <span class="activity__bar"><i></i></span>
      </button>`;
    container.appendChild(this.el);
    this.pill = this.el.querySelector('.activity__pill')!;
    this.list = this.el.querySelector('.activity__list')!;
    this.label = this.el.querySelector('.activity__label')!;
    this.count = this.el.querySelector('.activity__count')!;
    this.bar = this.el.querySelector('.activity__bar i')!;
    this.pill.addEventListener('click', () => this.setOpen(!this.open));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.open) this.setOpen(false);
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.open && !this.el.contains(e.target as Node)) this.setOpen(false);
    });
  }

  /** Start or update a task (progress 0..1 if known; `cancel` adds a stop button). */
  set(id: string, label: string, progress?: number, cancel?: () => void): void {
    const prev = this.tasks.get(id);
    this.tasks.set(id, {
      label,
      progress,
      started: prev?.started ?? performance.now(),
      cancel: cancel ?? prev?.cancel,
      stopping: prev?.stopping,
    });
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

  private setOpen(open: boolean): void {
    this.open = open;
    this.pill.setAttribute('aria-expanded', String(open));
    this.render();
  }

  private render(): void {
    clearTimeout(this.timer);
    const now = performance.now();
    const all = [...this.tasks.entries()];
    const visible = all.filter(([, t]) => now - t.started >= SHOW_AFTER_MS);
    const pending = all.filter(([, t]) => now - t.started < SHOW_AFTER_MS);
    if (pending.length) {
      const wait = Math.min(...pending.map(([, t]) => SHOW_AFTER_MS - (now - t.started)));
      this.timer = setTimeout(() => this.render(), wait + 5);
    }
    if (!visible.length) {
      this.el.hidden = true;
      this.list.hidden = true;
      return;
    }
    // Newest first: it's usually what the user just asked for.
    visible.sort(([, a], [, b]) => b.started - a.started);
    const top = visible[0]![1];
    this.el.hidden = false;
    this.label.textContent = withPercent(top);
    this.count.textContent = visible.length > 1 ? `+${visible.length - 1}` : '';
    this.pill.classList.toggle('has-progress', top.progress !== undefined);
    this.bar.style.width = `${Math.round((top.progress ?? 0) * 100)}%`;
    this.list.hidden = !this.open;
    if (this.open) this.renderList(visible);
  }

  /** Rows are kept per task and updated in place, so a Cancel button never moves mid-click. */
  private renderList(visible: [string, Task][]): void {
    const keep = new Set(visible.map(([id]) => id));
    for (const [id, row] of this.rows) {
      if (!keep.has(id)) {
        row.li.remove();
        this.rows.delete(id);
      }
    }
    visible.forEach(([id, t], i) => {
      let row = this.rows.get(id);
      if (!row) {
        row = this.makeRow(id);
        this.rows.set(id, row);
      }
      row.text.textContent = withPercent(t);
      row.stop.hidden = !t.cancel;
      row.stop.disabled = !!t.stopping;
      row.stop.textContent = t.stopping ? 'Stopping…' : 'Cancel';
      row.stop.setAttribute('aria-label', `Cancel: ${t.label}`);
      row.bar.hidden = t.progress === undefined;
      row.fill.style.width = `${Math.round((t.progress ?? 0) * 100)}%`;
      if (this.list.children[i] !== row.li)
        this.list.insertBefore(row.li, this.list.children[i] ?? null);
    });
  }

  private makeRow(id: string): Row {
    const li = document.createElement('li');
    li.className = 'activity__item';
    li.innerHTML = `
      <span class="activity__item-label"></span>
      <button type="button" class="activity__cancel">Cancel</button>
      <span class="activity__item-bar"><i></i></span>`;
    const row: Row = {
      li,
      text: li.querySelector('.activity__item-label')!,
      stop: li.querySelector('.activity__cancel')!,
      bar: li.querySelector('.activity__item-bar')!,
      fill: li.querySelector('.activity__item-bar i')!,
    };
    row.stop.addEventListener('click', () => {
      const task = this.tasks.get(id);
      if (!task || task.stopping) return;
      task.stopping = true;
      task.cancel?.();
      this.render();
    });
    return row;
  }
}

interface Row {
  li: HTMLLIElement;
  text: HTMLElement;
  stop: HTMLButtonElement;
  bar: HTMLElement;
  fill: HTMLElement;
}

function withPercent(t: Task): string {
  return t.progress === undefined ? t.label : `${t.label} ${Math.round(t.progress * 100)}%`;
}
