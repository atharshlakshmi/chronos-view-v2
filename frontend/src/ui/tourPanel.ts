import type { Consistency } from '../backend/client';
import type { Place } from '../map/search';
import { MAX_STOPS, type TourState, type TourView } from '../tour/TourController';

export interface TourPanelHandlers {
  onSearch: (q: string) => Promise<Place[]>;
  onPlace: (p: Place) => void;
  onOpenRoute: (id: string | null) => void;
  onRecord: (on: boolean) => void;
  onFollow: () => void;
  onClear: () => void;
  onUseLook: (id: string | null) => void;
  onGenerate: (c: Consistency) => void;
  onCancel: () => void;
  onStep: (dir: 1 | -1) => void;
  onPlay: () => void;
}

// Hosted looks ignore the older warp-and-refine layers, so only these two are offered;
// stored tours made with them still show their names in the look list.
const LAYERS: { value: string; label: string }[] = [
  { value: 'shared', label: 'Shared street (one look for all stops)' },
  { value: '', label: 'Independent (each stop on its own)' },
];

function layerName(c: Consistency): string {
  if (c === 'shared') return 'shared street';
  return c === 'warp+colour' ? 'smooth + colour' : c === 'warp' ? 'smooth' : 'independent';
}

/**
 * The Tour card (route icon in the top bar): find a place, build or open a route, make the
 * Looks card's vibe for every stop, and play the route back. Lives in the left column.
 */
export class TourPanel implements TourView {
  readonly el: HTMLElement;
  private readonly results: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly routeSelect: HTMLSelectElement;
  private readonly routeInfo: HTMLElement;
  private readonly recordBtn: HTMLButtonElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly lookSelect: HTMLSelectElement;
  private readonly layer: HTMLSelectElement;
  private readonly genBtn: HTMLButtonElement;
  private readonly genNote: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly prev: HTMLButtonElement;
  private readonly play: HTMLButtonElement;
  private readonly next: HTMLButtonElement;
  private readonly where: HTMLElement;
  private last: TourState | null = null;

  constructor(anchor: HTMLElement, h: TourPanelHandlers) {
    this.el = document.createElement('section');
    this.el.className = 'tour glass';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'Tour');
    this.el.innerHTML = `
      <h2>Tour</h2>
      <form class="tour__search">
        <input type="search" placeholder="Find a place…" aria-label="Find a place" />
      </form>
      <ul class="tour__results" hidden></ul>
      <div class="tour__section">
        <label class="field"><span>Route</span>
          <select class="tour__route"><option value="">None</option></select>
        </label>
        <div class="tour__info"></div>
        <div class="tour__row">
          <button type="button" class="btn tour__record">Record my walk</button>
          <button type="button" class="btn tour__follow" title="Step along the street in the view direction">Follow street</button>
          <button type="button" class="btn tour__clear">Clear</button>
        </div>
      </div>
      <div class="tour__section tour__make">
        <label class="field"><span>Look</span>
          <select class="tour__look"></select>
        </label>
        <label class="field"><span>Consistency</span>
          <select class="tour__layer">${LAYERS.map((l) => `<option value="${l.value}">${l.label}</option>`).join('')}</select>
        </label>
        <div class="tour__row">
          <button type="button" class="btn btn--primary tour__gen">Make for all stops</button>
        </div>
        <div class="tour__note"></div>
        <span class="looks__bar tour__bar" hidden><i></i></span>
      </div>
      <div class="tour__play">
        <button type="button" class="btn tour__prev" aria-label="Previous stop">‹ Prev</button>
        <button type="button" class="btn tour__playbtn">Play</button>
        <button type="button" class="btn tour__next" aria-label="Next stop">Next ›</button>
        <span class="tour__where"></span>
      </div>`;
    anchor.after(this.el);
    const q = <T extends HTMLElement>(sel: string): T => this.el.querySelector<T>(sel)!;
    this.searchInput = q('.tour__search input');
    this.results = q('.tour__results');
    this.routeSelect = q('.tour__route');
    this.routeInfo = q('.tour__info');
    this.recordBtn = q('.tour__record');
    this.followBtn = q('.tour__follow');
    this.clearBtn = q('.tour__clear');
    this.lookSelect = q('.tour__look');
    this.layer = q('.tour__layer');
    this.genBtn = q('.tour__gen');
    this.genNote = q('.tour__note');
    this.bar = q('.tour__bar i');
    this.prev = q('.tour__prev');
    this.play = q('.tour__playbtn');
    this.next = q('.tour__next');
    this.where = q('.tour__where');

    q<HTMLFormElement>('.tour__search').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.search(h);
    });
    this.routeSelect.addEventListener('change', () =>
      h.onOpenRoute(this.routeSelect.value || null),
    );
    this.recordBtn.addEventListener('click', () => h.onRecord(!this.last?.recording));
    this.followBtn.addEventListener('click', () => h.onFollow());
    this.clearBtn.addEventListener('click', () => h.onClear());
    this.lookSelect.addEventListener('change', () => h.onUseLook(this.lookSelect.value || null));
    this.genBtn.addEventListener('click', () =>
      this.last?.job ? h.onCancel() : h.onGenerate((this.layer.value || null) as Consistency),
    );
    this.prev.addEventListener('click', () => h.onStep(-1));
    this.next.addEventListener('click', () => h.onStep(1));
    this.play.addEventListener('click', () => h.onPlay());
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  setOpen(open: boolean): void {
    this.el.hidden = !open;
    if (open) this.searchInput.focus();
  }

  private async search(h: TourPanelHandlers): Promise<void> {
    const text = this.searchInput.value;
    this.results.hidden = false;
    this.results.innerHTML = '<li class="tour__hint">Searching…</li>';
    try {
      const places = await h.onSearch(text);
      this.results.innerHTML = '';
      if (!places.length) {
        this.results.innerHTML = '<li class="tour__hint">No places found.</li>';
        return;
      }
      for (const p of places) {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `<span></span><small></small>`;
        b.querySelector('span')!.textContent = p.name.split(',').slice(0, 2).join(',');
        b.querySelector('small')!.textContent = [p.kind, ...p.name.split(',').slice(2, 4)]
          .filter(Boolean)
          .join(' · ');
        b.addEventListener('click', () => {
          this.results.hidden = true;
          h.onPlace(p);
        });
        li.append(b);
        this.results.append(li);
      }
      const credit = document.createElement('li');
      credit.className = 'tour__hint';
      credit.innerHTML =
        'Search: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> (Nominatim)';
      this.results.append(credit);
    } catch (err) {
      this.results.innerHTML = '';
      const li = document.createElement('li');
      li.className = 'tour__hint';
      li.textContent = err instanceof Error ? err.message : 'Search failed.';
      this.results.append(li);
    }
  }

  render(s: TourState): void {
    this.last = s;
    // Routes
    const want = s.route?.id ?? '';
    const options = [
      `<option value="">${s.route && !s.routes.some((r) => r.id === s.route!.id) ? 'Unsaved route' : 'None'}</option>`,
      ...s.routes.map((r) => `<option value="${r.id}"></option>`),
    ];
    if (this.routeSelect.dataset.sig !== JSON.stringify(s.routes)) {
      this.routeSelect.innerHTML = options.join('');
      s.routes.forEach((r, i) => {
        this.routeSelect.options[i + 1]!.textContent = `${r.name} (${r.stops})`;
      });
      this.routeSelect.dataset.sig = JSON.stringify(s.routes);
    }
    this.routeSelect.value = s.routes.some((r) => r.id === want) ? want : '';

    const n = s.route?.stops.length ?? 0;
    this.routeInfo.textContent = s.route
      ? `${n} stop${n === 1 ? '' : 's'} · ${Math.round(s.lengthM)} m${s.recording ? ` · recording (max ${MAX_STOPS})` : ''}`
      : '';
    this.recordBtn.textContent = s.recording ? 'Stop recording' : 'Record my walk';
    this.recordBtn.classList.toggle('btn--primary', s.recording);
    this.clearBtn.hidden = !s.route;
    // Looks and playback only mean something once there is a route.
    this.el.querySelector<HTMLElement>('.tour__make')!.hidden = !s.route;
    this.el.querySelector<HTMLElement>('.tour__play')!.hidden = !s.route;

    // Looks on this route
    const looks = s.route?.looks.filter((l) => l.id !== 'pending') ?? [];
    this.lookSelect.innerHTML = '<option value="">Photo</option>';
    for (const l of looks) {
      const o = document.createElement('option');
      o.value = l.id;
      const err = l.meanWarpError !== null ? ` · warp error ${l.meanWarpError}` : '';
      o.textContent = `${l.label} · ${layerName(l.consistency)}${err}`;
      this.lookSelect.append(o);
    }
    this.lookSelect.value = s.activeLook && s.activeLook.id !== 'pending' ? s.activeLook.id : '';
    this.lookSelect.disabled = looks.length === 0;

    this.genBtn.textContent = s.job ? 'Cancel' : `Make ${s.vibeLabel || 'a look'} for all stops`;
    this.genBtn.classList.toggle('btn--primary', !s.job);
    this.genBtn.disabled = !s.job && !s.canGenerate;
    this.genNote.textContent = s.job
      ? `${s.job.done}/${n} stops ready${s.job.message === 'queued' ? ' (queued)' : ''}. Walk ahead: finished stops show their look.`
      : !s.online
        ? 'Stored route looks show without the backend; start it to make new ones.'
        : !s.vibeLabel
          ? 'Pick a look in the Looks card (wand) first.'
          : '';
    this.bar.parentElement!.hidden = !s.job;
    this.bar.style.width = `${Math.round((s.job?.progress ?? 0) * 100)}%`;

    // Playback
    this.prev.disabled = !s.route || s.index <= 0;
    this.next.disabled = !s.route || s.index >= n - 1;
    this.play.disabled = !s.route || n < 2;
    this.play.textContent = s.playing ? 'Pause' : 'Play';
    this.where.textContent = s.route
      ? s.index >= 0
        ? `Stop ${s.index + 1} / ${n}`
        : 'Off the route'
      : '';
  }
}
